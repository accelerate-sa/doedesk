import { describeMaskingFailure } from "./core.ts";
import { mayHoldPlaceholder, placeholderPattern } from "./placeholders.ts";
import { type Pseudonymizer, REDACTED_LABEL } from "./pseudonymizer.ts";
import type { ImageRedactor } from "./redaction/redactImage.ts";

/**
 * De-identification for DoeDesk's own browser tools, done where the result is made. Nothing here
 * touches a request on the network: a tool returns what this module hands it, and the model only
 * ever receives that.
 */

/** A chat whose browser results are de-identified. An unmasked chat never reaches this module. */
export type BrowserChatMode = "masked" | "redacted";

export const BROWSER_NOTES = {
  masked:
    "Personal values on this page are replaced with stand-ins such as DOE_PERSON_FBJD2. To type or select one, write its stand-in: DoeDesk puts the real value into the page. Element refs work as usual.",
  redacted:
    "Personal values on this page are removed and shown as [REDACTED]. They cannot be typed, selected or reported, and DoeDesk cannot put them back. Act on elements by ref (locator='aria-ref=<ref>'). If the task needs a removed value, say that it is redacted instead of guessing.",
  redactedInput:
    "Nothing was done. This is a Redacted chat: [REDACTED] stands for a value DoeDesk removed and cannot put back, so it cannot be typed, selected, matched or opened. Target the element by ref (locator='aria-ref=<ref>') from a fresh preview_snapshot, or tell the user the value is redacted and that they can type it in the Browser panel.",
  recording:
    "Recording is not available in a Masked or Redacted chat: a video of the page cannot be checked for personal data. The user can record from the Browser panel's toolbar.",
} as const;

/** The result could not be checked, so the agent gets this in its place. Written for the model. */
export class BrowserUncheckedError extends Error {
  override readonly name = "BrowserUncheckedError";
}

/**
 * Keys whose strings name a kind or an identifier DoeDesk made, never page content. Every other
 * string in a result is checked. A key missing from this list costs a wasted check; a key wrongly
 * on it would leak, so it holds only what the contracts define as an enum, an id or a time.
 */
const STRUCTURAL_KEYS: ReadonlySet<string> = new Set([
  "tabId",
  "openerTabId",
  "profileId",
  "defaultProfileId",
  "id",
  "owner",
  "level",
  "method",
  "timestamp",
  "startedAt",
  "completedAt",
  "createdAt",
  "mimeType",
  "status",
  "action",
  "colorScheme",
  "mode",
  "preset",
  "orientation",
  "privacy",
  "_tag",
]);

/** Base64 pixels: handled by `image`, never as text. */
const PIXEL_KEYS: ReadonlySet<string> = new Set(["data"]);

/**
 * The bracketed attributes Playwright writes on a line of its accessibility tree. Each form is
 * spelled out, so page text that imitates one is still text: only these exact shapes are skipped.
 */
const TREE_ATTRIBUTE =
  /\[(?:ref=[\w-]+|box=-?[\d.]+(?:,-?[\d.]+){3}|level=\d+|cursor=[a-z-]+|(?:checked|pressed|expanded|selected|disabled|active)(?:=(?:true|false|mixed))?)\]/g;

const HAS_CONTENT = /[\p{L}\p{N}]/u;

/** Longest run of joined pieces sent to the detector as one text. Its own limit is 4,000. */
const MAX_REGION_CHARACTERS = 3500;
/** Characters of page pieces remembered with their de-identified form. */
const MAX_REMEMBERED_CHARACTERS = 8_000_000;

/**
 * `decoded`: the piece as an address is read, where that differs from how it is written.
 * `packed`: runs of the piece that are base64 for readable text, with that text.
 */
type Part =
  | string
  | {
      readonly piece: string;
      readonly decoded?: string;
      readonly packed?: ReadonlyArray<{ readonly run: string; readonly text: string }>;
    };

const BASE64_RUN = /[A-Za-z0-9+/_-]{16,}={0,2}/g;

/** The text a run is base64 for, when it is readable text. */
const unpacked = (run: string): string | undefined => {
  // A word or a path is letters only; base64 of text mixes cases and digits.
  if (run.length < 16 || !/[a-z]/.test(run) || !/[A-Z]/.test(run) || !/[0-9]/.test(run)) {
    return undefined;
  }
  const text = Buffer.from(run.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  if (text.length < 8 || text.includes("\uFFFD")) return undefined;
  const readable = text.match(/[\p{L}\p{N}\p{P}\p{Zs}=&+$]/gu)?.length ?? 0;
  return readable / text.length < 0.95 ? undefined : (decodedOf(text) ?? text);
};

/**
 * A site can carry a value in its address as base64 (Magento: `filter/<base64 of "email=…">`).
 * A run that decodes to readable text is checked as that text and covered whole when it holds a
 * value. `/` is a base64 character and a path separator: the longest readable stretch is taken.
 */
const packedIn = (
  piece: string,
): ReadonlyArray<{ readonly run: string; readonly text: string }> => {
  if (piece.length < 16) return [];
  const found: Array<{ run: string; text: string }> = [];
  for (const [stretch] of piece.matchAll(BASE64_RUN)) {
    const segments = stretch.split("/");
    for (let first = 0; first < segments.length; first += 1) {
      for (let last = Math.min(segments.length, first + 8) - 1; last >= first; last -= 1) {
        const run = segments.slice(first, last + 1).join("/");
        const text = unpacked(run);
        if (text === undefined) continue;
        found.push({ run, text });
        first = last;
        break;
      }
    }
  }
  return found;
};

const ENCODED = /%[0-9A-Fa-f]{2}|[?&=][^\s]*\+/;

/**
 * An address writes a space as `+` or `%20` and `@` as `%40`, and no detector knows a name or an
 * email in that spelling. The piece is checked as written and as read; where only the reading
 * holds a value, the reading is what the agent gets.
 */
const decodedOf = (piece: string): string | undefined => {
  if (!ENCODED.test(piece)) return undefined;
  const spaced = piece.replace(/\+/g, " ");
  try {
    const decoded = decodeURIComponent(spaced);
    return decoded === piece ? undefined : decoded;
  } catch {
    // Not all of it is an encoding: the escapes that are valid are still read.
    const decoded = spaced.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
    return decoded === piece ? undefined : decoded;
  }
};

/** A text as literal parts and the pieces between them that may hold a value. */
const partsOfLine = (line: string, parts: Array<Part>): void => {
  const core = line.trim();
  if (core.length < 2 || !HAS_CONTENT.test(core)) {
    parts.push(line);
    return;
  }
  const start = line.indexOf(core);
  if (start > 0) parts.push(line.slice(0, start));
  const decoded = decodedOf(core);
  const packed = packedIn(core);
  parts.push({
    piece: core,
    ...(decoded === undefined ? {} : { decoded }),
    ...(packed.length === 0 ? {} : { packed }),
  });
  if (start + core.length < line.length) parts.push(line.slice(start + core.length));
};

const partsOfText = (text: string): ReadonlyArray<Part> => {
  const parts: Array<Part> = [];
  text.split("\n").forEach((line, index) => {
    if (index > 0) parts.push("\n");
    partsOfLine(line, parts);
  });
  return parts;
};

/**
 * The accessibility tree, cut so that a ref, a box and the other attributes are never part of a
 * piece: a ref survives whatever happens to the name beside it, and a box that moves when the page
 * scrolls does not make its line new.
 */
const partsOfTree = (tree: string): ReadonlyArray<Part> => {
  const parts: Array<Part> = [];
  tree.split("\n").forEach((line, index) => {
    if (index > 0) parts.push("\n");
    let cursor = 0;
    for (const match of line.matchAll(TREE_ATTRIBUTE)) {
      partsOfLine(line.slice(cursor, match.index), parts);
      parts.push(match[0]);
      cursor = match.index + match[0].length;
    }
    partsOfLine(line.slice(cursor), parts);
  });
  return parts;
};

/** Hosts that are the person's own computer or network: what is typed there goes nowhere else. */
export const isOwnAddress = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "" || host === "localhost" || host === "::1") return true;
  if (/\.(?:localhost|local|internal|lan|home\.arpa|ts\.net)$/.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) {
    const [first, second] = [Number(v4[1]), Number(v4[2])];
    return (
      first === 127 ||
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 169 && second === 254) ||
      // Carrier-grade NAT space, which Tailscale gives the person's own devices.
      (first === 100 && second >= 64 && second <= 127)
    );
  }
  if (host.includes(":")) return /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host);
  // A single label resolves only inside a network.
  return !host.includes(".");
};

/** The host a page's requests go to, or undefined for a page that sends nowhere (`about:`, `file:`). */
export const siteOf = (url: string | null | undefined): string | undefined => {
  if (url == null || !/^https?:\/\//i.test(url.trim())) return undefined;
  try {
    return new URL(url.trim()).hostname.toLowerCase();
  } catch {
    return undefined;
  }
};

const sameSite = (left: string, right: string): boolean =>
  left === right || left.endsWith(`.${right}`) || right.endsWith(`.${left}`);

/** How each tool input is used. `local` only finds something in the page; `sent` goes into it. */
const INPUT_FIELDS: Readonly<
  Record<string, { readonly local: ReadonlyArray<string>; readonly sent: ReadonlyArray<string> }>
> = {
  click: { local: ["locator", "selector"], sent: [] },
  hover: { local: ["locator", "selector"], sent: [] },
  scroll: { local: ["locator", "selector"], sent: [] },
  drag: { local: ["source", "target"], sent: [] },
  // The file is the person's own and is sent whole either way; the path only says which one.
  upload: { local: ["locator", "selector", "paths"], sent: [] },
  waitFor: { local: ["locator", "selector", "text", "urlIncludes"], sent: [] },
  type: { local: ["locator", "selector"], sent: ["text"] },
  select: { local: ["locator", "selector"], sent: ["values"] },
  dialog: { local: [], sent: ["promptText"] },
  evaluate: { local: [], sent: ["expression"] },
  navigate: { local: [], sent: ["url", "target"] },
  open: { local: [], sent: ["url", "target"] },
};

export type BrowserInputOutcome =
  | { readonly kind: "ok"; readonly input: unknown; readonly restored: number }
  | { readonly kind: "refused"; readonly message: string };

export type BrowserImageOutcome =
  | {
      readonly kind: "redacted";
      readonly png: Buffer;
      readonly width: number;
      readonly height: number;
      /** What the numbers and labels on the boxes stand for. Holds stand-ins, never values. */
      readonly legend: string;
    }
  | { readonly kind: "withheld"; readonly note: string };

export interface BrowserTimings {
  /** Results de-identified. */
  readonly results: number;
  readonly milliseconds: number;
  /** Pieces of page text looked at, and how many of them had not been met before. */
  readonly pieces: number;
  readonly newPieces: number;
  /** Texts handed to the detector for those new pieces. */
  readonly regions: number;
}

export interface BrowserDeidentifierOptions {
  readonly pseudonymizer: Pseudonymizer;
  /** Looked up per call: the reader behind it changes when the person signs in or out. */
  readonly redactor?: (() => ImageRedactor | undefined) | undefined;
  /** Told what each result took, for the activity log and for measurement. */
  readonly onResult?:
    | ((entry: {
        readonly what: string;
        readonly mode: BrowserChatMode;
        readonly outcome: "checked" | "refused";
        readonly replaced: number;
        readonly milliseconds: number;
        readonly pieces: number;
        readonly newPieces: number;
        readonly regions: number;
      }) => void)
    | undefined;
}

export interface BrowserDeidentifier {
  /**
   * A tool's result with every string in it de-identified. `site` is the host of the page the
   * result came from: the values found are remembered as seen there. Rejects with
   * `BrowserUncheckedError`, having produced nothing, when the result could not be checked.
   */
  readonly result: <T>(
    value: T,
    options: {
      readonly mode: BrowserChatMode;
      readonly what: string;
      readonly site?: string | undefined;
      /**
       * True for a value the page itself shaped, such as what a script returned: no key in it
       * is taken for an identifier, and the keys are checked like any other text.
       */
      readonly free?: boolean | undefined;
    },
  ) => Promise<{ readonly value: T; readonly replaced: number }>;
  /**
   * A tool's input, with stand-ins turned back into values where that is safe. `destination`
   * is the host the input is sent into, asked for only when the input holds a stand-in.
   */
  readonly input: (
    operation: string,
    input: unknown,
    options: {
      readonly mode: BrowserChatMode;
      readonly destination: () => Promise<string | undefined>;
    },
  ) => Promise<BrowserInputOutcome>;
  /** A screenshot with a box over each value, or the reason there is none. Never the raw pixels. */
  readonly image: (png: Buffer, mode: BrowserChatMode) => Promise<BrowserImageOutcome>;
  readonly timings: () => BrowserTimings;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const makeBrowserDeidentifier = (
  options: BrowserDeidentifierOptions,
): BrowserDeidentifier => {
  const { pseudonymizer } = options;
  const { vault } = pseudonymizer;

  /** A piece of page text with its stand-ins written, current as of `spellings`. */
  const remembered = new Map<string, { text: string; spellings: number }>();
  let rememberedCharacters = 0;
  let rememberedEpoch = vault.epoch;
  /** Stand-in to the hosts whose pages showed its value. Kept for this run of the server. */
  const seenOn = new Map<string, Set<string>>();
  const totals = { results: 0, milliseconds: 0, pieces: 0, newPieces: 0, regions: 0 };

  const remember = (piece: string, text: string): void => {
    remembered.set(piece, { text, spellings: vault.spellingCount });
    rememberedCharacters += piece.length + text.length;
    while (rememberedCharacters > MAX_REMEMBERED_CHARACTERS) {
      const oldest = remembered.entries().next().value;
      if (oldest === undefined) break;
      remembered.delete(oldest[0]);
      rememberedCharacters -= oldest[0].length + oldest[1].text.length;
    }
  };

  /**
   * The pieces not met before, checked. They are joined into a few long texts, one piece a line:
   * a page of three hundred new cells is a handful of texts in one call to the detector, and a
   * name gets the lines around it for context. A piece met before is not sent again.
   */
  const check = async (pieces: ReadonlyArray<string>): Promise<number> => {
    const regions: Array<Array<string>> = [];
    let current: Array<string> = [];
    let length = 0;
    for (const piece of pieces) {
      if (current.length > 0 && length + piece.length + 1 > MAX_REGION_CHARACTERS) {
        regions.push(current);
        current = [];
        length = 0;
      }
      current.push(piece);
      length += piece.length + 1;
    }
    if (current.length > 0) regions.push(current);
    if (regions.length === 0) return 0;
    const { texts } = await pseudonymizer.mask(
      regions.map((region) => ({ text: region.join("\n"), mode: "detect" as const })),
    );
    const alone: Array<string> = [];
    regions.forEach((region, index) => {
      const lines = (texts[index] ?? "").split("\n");
      // A value that ran across a line break took the break with it: those pieces go one by one.
      if (lines.length !== region.length) alone.push(...region);
      else region.forEach((piece, line) => remember(piece, lines[line] ?? ""));
    });
    if (alone.length > 0) {
      const single = await pseudonymizer.mask(
        alone.map((piece) => ({ text: piece, mode: "detect" as const })),
      );
      alone.forEach((piece, index) => remember(piece, single.texts[index] ?? ""));
    }
    return regions.length + alone.length;
  };

  /** What a piece reads as now. A value the vault learned since is replaced in it too. */
  const current = (piece: string): string => {
    const entry = remembered.get(piece);
    if (entry === undefined)
      throw new BrowserUncheckedError("A piece of the page was not checked.");
    if (entry.spellings !== vault.spellingCount) {
      entry.text = vault.maskKnown(entry.text);
      entry.spellings = vault.spellingCount;
    }
    return entry.text;
  };

  const redactStandIns = (text: string): string =>
    mayHoldPlaceholder(text)
      ? text.replace(placeholderPattern(), (token) =>
          vault.resolve(token) === undefined || vault.isSealed(token) ? token : REDACTED_LABEL,
        )
      : text;

  /** The stand-ins in `text` that the vault can turn back into a value. */
  const standInsIn = (text: string): ReadonlyArray<string> =>
    mayHoldPlaceholder(text)
      ? [...new Set(text.match(placeholderPattern()) ?? [])].filter(
          (token) => vault.resolve(token) !== undefined && !vault.isSealed(token),
        )
      : [];

  const result: BrowserDeidentifier["result"] = async (value, { mode, what, site, free }) => {
    const started = performance.now();
    type Slot = { readonly parts: ReadonlyArray<Part>; readonly write: (text: string) => void };
    const slots: Array<Slot> = [];
    const rebuilt: Array<() => void> = [];
    const structural = (key: string): boolean => free !== true && STRUCTURAL_KEYS.has(key);
    const copy = (node: unknown, key: string | undefined): unknown => {
      if (Array.isArray(node)) {
        const list: Array<unknown> = [];
        node.forEach((child, index) => {
          if (typeof child === "string" && !(key !== undefined && structural(key))) {
            list[index] = child;
            slots.push({ parts: partsOfText(child), write: (text) => (list[index] = text) });
          } else list[index] = copy(child, key);
        });
        return list;
      }
      if (isRecord(node)) {
        if (free === true) {
          // Rebuilt after the pieces are checked: a key is page text too, and may change.
          const entries: Array<[string, unknown]> = [];
          Object.entries(node).forEach(([name, child], index) => {
            entries.push([name, typeof child === "string" ? child : copy(child, undefined)]);
            const entry = entries[index] as [string, unknown];
            slots.push({ parts: partsOfText(name), write: (text) => (entry[0] = text) });
            if (typeof child === "string") {
              slots.push({ parts: partsOfText(child), write: (text) => (entry[1] = text) });
            }
          });
          rebuilt.push(() => {
            for (const key of Object.keys(record)) delete record[key];
            for (const [name, child] of entries) record[name] = child;
          });
          const record: Record<string, unknown> = {};
          return record;
        }
        const record: Record<string, unknown> = {};
        for (const [name, child] of Object.entries(node)) {
          if (typeof child !== "string") record[name] = copy(child, name);
          else if (structural(name) || PIXEL_KEYS.has(name)) record[name] = child;
          else {
            record[name] = child;
            slots.push({
              parts: name === "accessibilityTree" ? partsOfTree(child) : partsOfText(child),
              write: (text) => (record[name] = text),
            });
          }
        }
        return record;
      }
      return node;
    };
    const box = copy({ value }, undefined) as { value: typeof value };
    let pieces = 0;
    let newPieces = 0;
    let regions = 0;
    try {
      if (rememberedEpoch !== vault.epoch) {
        // A value was released or masked again: what was remembered may say the wrong thing.
        remembered.clear();
        rememberedCharacters = 0;
        rememberedEpoch = vault.epoch;
      }
      const unmet = new Set<string>();
      for (const slot of slots) {
        for (const part of slot.parts) {
          if (typeof part === "string") continue;
          pieces += 1;
          if (!remembered.has(part.piece)) unmet.add(part.piece);
          if (part.decoded !== undefined && !remembered.has(part.decoded)) unmet.add(part.decoded);
          for (const { text } of part.packed ?? []) if (!remembered.has(text)) unmet.add(text);
        }
      }
      newPieces = unmet.size;
      regions = await check([...unmet]);
      let replaced = 0;
      let covered = 0;
      for (const slot of slots) {
        let text = "";
        for (const part of slot.parts) {
          if (typeof part === "string") text += part;
          else {
            const read = part.decoded === undefined ? undefined : current(part.decoded);
            let written = read !== undefined && read !== part.decoded ? read : current(part.piece);
            for (const packed of part.packed ?? []) {
              if (current(packed.text) !== packed.text) {
                written = written.replaceAll(packed.run, REDACTED_LABEL);
                covered += 1;
              }
            }
            text += written;
          }
        }
        const tokens = standInsIn(text);
        replaced += tokens.length;
        if (site !== undefined) {
          for (const token of tokens) {
            const hosts = seenOn.get(token) ?? new Set<string>();
            hosts.add(site);
            seenOn.set(token, hosts);
          }
        }
        slot.write(mode === "redacted" ? redactStandIns(text) : text);
      }
      for (const rebuild of rebuilt) rebuild();
      replaced += covered;
      const milliseconds = performance.now() - started;
      totals.results += 1;
      totals.milliseconds += milliseconds;
      totals.pieces += pieces;
      totals.newPieces += newPieces;
      totals.regions += regions;
      options.onResult?.({
        what,
        mode,
        outcome: "checked",
        replaced,
        milliseconds,
        pieces,
        newPieces,
        regions,
      });
      return { value: box.value, replaced };
    } catch (cause) {
      options.onResult?.({
        what,
        mode,
        outcome: "refused",
        replaced: 0,
        milliseconds: performance.now() - started,
        pieces,
        newPieces,
        regions,
      });
      if (cause instanceof BrowserUncheckedError) throw cause;
      throw new BrowserUncheckedError(
        `DoeDesk withheld this browser result. ${describeMaskingFailure(cause)}`,
      );
    }
  };

  const input: BrowserDeidentifier["input"] = async (operation, raw, { mode, destination }) => {
    const fields = INPUT_FIELDS[operation];
    if (fields === undefined || !isRecord(raw)) return { kind: "ok", input: raw, restored: 0 };
    const stringsOf = (value: unknown): ReadonlyArray<string> =>
      typeof value === "string"
        ? [value]
        : Array.isArray(value)
          ? value.flatMap(stringsOf)
          : isRecord(value)
            ? Object.values(value).flatMap(stringsOf)
            : [];
    const named = [...fields.local, ...fields.sent].flatMap((name) => stringsOf(raw[name]));
    if (mode === "redacted") {
      // Nothing is put back in a redacted chat, and a stand-in typed as text helps nobody.
      return named.some((text) => text.includes(REDACTED_LABEL) || standInsIn(text).length > 0)
        ? { kind: "refused", message: BROWSER_NOTES.redactedInput }
        : { kind: "ok", input: raw, restored: 0 };
    }
    const sent = fields.sent.flatMap((name) => stringsOf(raw[name]));
    const tokens = [...new Set(sent.flatMap(standInsIn))];
    let restored = 0;
    const restore = (value: unknown): unknown => {
      if (typeof value === "string") {
        const before = standInsIn(value).length;
        restored += before;
        return before === 0 ? value : vault.unmask(value);
      }
      if (Array.isArray(value)) return value.map(restore);
      if (isRecord(value)) {
        return Object.fromEntries(
          Object.entries(value).map(([key, child]) => [key, restore(child)]),
        );
      }
      return value;
    };
    if (tokens.length > 0) {
      const target = isRecord(raw.target) ? raw.target : undefined;
      const address = raw.url ?? (target?.kind === "url" ? target.url : undefined);
      const url = typeof address === "string" ? address.trim() : undefined;
      const navigating = operation === "navigate" || operation === "open";
      // An address a page showed, opened as it was shown, is a link followed: nothing is added to it.
      const followsLink =
        navigating && url !== undefined && tokens.length === 1 && url === tokens[0];
      if (!followsLink) {
        const host = navigating
          ? url === undefined
            ? // A dev-server target is this computer.
              "localhost"
            : siteOf(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`)
          : await destination();
        const blocked =
          host === undefined || isOwnAddress(host)
            ? []
            : tokens.filter(
                (token) => ![...(seenOn.get(token) ?? [])].some((seen) => sameSite(seen, host)),
              );
        if (blocked.length > 0) {
          return {
            kind: "refused",
            message: `Nothing was done. ${blocked.join(", ")} ${blocked.length === 1 ? "stands" : "stand"} for a personal value that ${host} has not shown, and DoeDesk does not send a person's details to a site that does not already hold them. Real values are put back only on the site they were read from, and on addresses of the user's own computer or network. If the user wants this value entered here, ask them to type it in the Browser panel.`,
          };
        }
      }
    }
    const next: Record<string, unknown> = { ...raw };
    for (const name of [...fields.local, ...fields.sent]) {
      if (raw[name] !== undefined) next[name] = restore(raw[name]);
    }
    return { kind: "ok", input: next, restored };
  };

  const image: BrowserDeidentifier["image"] = async (png, mode) => {
    const redactor = options.redactor?.();
    if (redactor === undefined) {
      return {
        kind: "withheld",
        note: "The screenshot was withheld: no reading service that can place words is connected, so its pixels could not be checked for personal data. The page's text and elements are in this result.",
      };
    }
    try {
      const redacted = await redactor.redact(png, [], mode === "redacted" ? "redact" : "mask");
      if (redacted.kind !== "redacted" || redacted.image.mediaType !== "image/png") {
        return {
          kind: "withheld",
          note: `The screenshot was withheld: it could not be redacted safely${redacted.kind === "withheld" ? ` (${redacted.reason})` : ""}. The page's text and elements are in this result.`,
        };
      }
      return {
        kind: "redacted",
        png: redacted.image.bytes,
        width: redacted.width,
        height: redacted.height,
        legend: redacted.legend,
      };
    } catch {
      return {
        kind: "withheld",
        note: "The screenshot was withheld: it could not be checked for personal data. The page's text and elements are in this result.",
      };
    }
  };

  return { result, input, image, timings: () => ({ ...totals }) };
};
