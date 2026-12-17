import * as NodeCrypto from "node:crypto";
import { processingFetch, throwIfCheckStopped } from "./processing.ts";

import { calendarDates } from "./calendar.ts";

import {
  type DetectedEntity,
  findFixedFormats,
  isShortDial,
  numberContexts,
  readableNumber,
  toLatinDigits,
} from "./fixedFormats.ts";
import { findLabelledValues } from "./labelDetector.ts";
import { resolveOverlaps } from "./overlaps.ts";
import { isEntityKind, isProfileKind } from "./placeholders.ts";
import { splitIntoChunks, splitsCharacter } from "./providers/offsets.ts";
import { ProxyError } from "./upstream.ts";

export type { DetectedEntity };
export { resolveOverlaps };

export interface Detector {
  /** One result list per input text, in order. Rejects when the text could not be checked. */
  readonly detect: (
    texts: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<ReadonlyArray<DetectedEntity>>>;
}

/** Why a detection service gave no answer, for an app that words the failure itself. */
export interface DetectorProblem {
  readonly kind:
    | "unreachable"
    | "timeout"
    | "busy"
    | "allowance"
    | "failing"
    | "signIn"
    | "refused"
    | "unreadable";
  readonly host: string;
  readonly status?: number;
}

export class DetectorUnavailableError extends Error {
  override readonly name = "DetectorUnavailableError";
  readonly problem: DetectorProblem | undefined;
  constructor(message: string, options?: ErrorOptions & { readonly problem?: DetectorProblem }) {
    super(message, options);
    this.problem = options?.problem;
  }
}

/**
 * Structured identifiers that follow a fixed format, and the values a form's labels point at.
 * Runs on the machine, with no network. Payment card numbers have no rule here, with a right
 * check digit or a wrong one: they are left to the detection service, as thirteen to nineteen
 * digits alone are as often a timestamp or a key.
 */
export const patternDetector: Detector = {
  detect: (texts) =>
    Promise.resolve(texts.map((text) => [...findFixedFormats(text), ...findLabelledValues(text)])),
};

export interface RemoteDetectorOptions {
  /** Base URL of a DoeDesk Cloud or self-hosted detection service. */
  readonly endpoint: string;
  readonly cloudAdmission?: boolean;
  readonly token?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
  /** Waits between tries. Tests pass one that does not wait. */
  readonly sleep?: ((milliseconds: number) => Promise<void>) | undefined;
  /** The person runs this service themselves: the advice says to check it, not the connection. */
  readonly ownService?: boolean | undefined;
  /** False for a connection test, which should say at once that the service is not there. */
  readonly retry?: boolean | undefined;
}

/**
 * How long to wait before each further try when the service could not be reached or answered
 * that it is overloaded: six seconds in all, which covers a dropped connection, a laptop waking
 * up and a service restarting. The request is refused after the last one; nothing is sent unmasked.
 */
const RETRY_WAITS_MS = [500, 1500, 4000];
/** A try that ran into the time limit already cost half a minute: one more, not three. */
const MAX_TRIES_AFTER_TIMEOUT = 2;
/** Answers that say "not now": a wait can change them. Any other refusal stands. */
const TRANSIENT_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
/**
 * DoeDesk Cloud's codes for an allowance that is used up. It answers them with 429, but no wait
 * of seconds changes them, so they are not tried again.
 */
export const ALLOWANCE_ENDED_CODES: ReadonlySet<string> = new Set([
  "quota_exceeded",
  "org_allowance_ended",
]);

/** One failed call: what happened, what the person can do, and whether trying again could help. */
interface FailedAttempt {
  readonly kind: DetectorProblem["kind"];
  readonly status?: number;
  readonly happened: string;
  readonly advice: string;
  readonly transient: boolean;
  readonly timedOut?: boolean;
  readonly cause?: unknown;
}

const wait = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const MAX_CHUNKS_PER_REQUEST = 25;
/** Calls open at once for one long text. More would only queue at the service. */
const MAX_CALLS_AT_ONCE = 4;

/**
 * Name and free-text detection by a service: DoeDesk Cloud, or one the user hosts.
 *
 * Contract: `POST {endpoint}/v1/detect` with `{ "texts": string[] }` answers
 * `{ "results": [{ "entities": [{ "start", "end", "kind" }] }] }`, one result per text.
 */
export const makeRemoteDetector = (options: RemoteDetectorOptions): Detector => {
  const fetchImpl = options.fetch ?? fetch;
  const url = `${options.endpoint.replace(/\/+$/, "")}/v1/detect`;

  const sleep = options.sleep ?? wait;
  const host = new URL(url).host;

  const sendAgain = "then send your message again";
  const attempt = async (chunks: ReadonlyArray<string>): Promise<Response | FailedAttempt> => {
    let response: Response;
    try {
      response = await processingFetch(
        fetchImpl,
        url,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          },
          body: JSON.stringify({ texts: chunks }),
        },
        options.timeoutMs ?? 30_000,
        options.cloudAdmission
          ? {
              lane: "detection",
              characters: chunks.reduce((n, text) => n + text.length, 0),
            }
          : undefined,
      );
    } catch (cause) {
      throwIfCheckStopped();
      // The person's proxy turned the call away: its own words say what to do, and a wait will not.
      if (cause instanceof ProxyError) {
        return {
          kind: "unreachable",
          happened: `The detection service at ${host} could not be asked. ${cause.message.replace(/\.$/, "")}`,
          advice: `Then send your message again.`,
          transient: false,
          cause,
        };
      }
      if (cause instanceof Error && cause.name === "TimeoutError") {
        return {
          kind: "timeout",
          happened: `The detection service at ${host} did not answer in time`,
          advice: `Wait a minute, ${sendAgain}.`,
          transient: true,
          timedOut: true,
          cause,
        };
      }
      return {
        kind: "unreachable",
        happened: `The detection service at ${host} could not be reached`,
        advice:
          options.ownService === true
            ? `Check that your detection service is running, ${sendAgain}.`
            : `Check your internet connection, ${sendAgain}.`,
        transient: true,
        cause,
      };
    }
    if (response.ok) return response;
    const { status } = response;
    if (status === 429) {
      const error = (
        (await response.json().catch(() => undefined)) as
          | { readonly error?: Record<string, unknown> }
          | undefined
      )?.error;
      if (typeof error?.code === "string" && ALLOWANCE_ENDED_CODES.has(error.code)) {
        const said =
          typeof error.message === "string" && error.message.trim() !== ""
            ? error.message.trim().slice(0, 300).replace(/\.$/, "")
            : undefined;
        const organization = error.code === "org_allowance_ended";
        return {
          kind: "allowance",
          status,
          happened:
            said ??
            (organization
              ? `Your organization's allowance at ${host} is used up`
              : `This account's allowance at ${host} is used up`),
          // The organization's own sentence already says who can add more.
          advice:
            organization && said !== undefined
              ? ""
              : organization
                ? "Your DoeDesk administrator can add more."
                : "Text can be checked again when the allowance renews next month.",
          transient: false,
        };
      }
    }
    if (TRANSIENT_STATUSES.has(status)) {
      return {
        kind: status === 429 ? "busy" : "failing",
        status,
        happened:
          status === 429
            ? `The detection service at ${host} is receiving too many requests (it answered 429)`
            : `The detection service at ${host} has a problem of its own (it answered ${status})`,
        advice: `Wait a minute, ${sendAgain}.`,
        transient: true,
      };
    }
    if (status === 401) {
      return {
        kind: "signIn",
        status,
        happened: `The detection service at ${host} no longer accepts this sign-in`,
        advice: "Open Settings, then Privacy, and sign in again.",
        transient: false,
      };
    }
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    return {
      kind: "refused",
      status,
      happened: `The detection service at ${host} refused the request (it answered ${status}${detail ? `: ${detail}` : ""})`,
      advice: "Check the service in Settings, under Privacy.",
      transient: false,
    };
  };

  /** Tries again after a failure that a short wait can cure, then gives up for good. */
  const reach = async (chunks: ReadonlyArray<string>): Promise<Response> => {
    for (let tries = 1; ; tries += 1) {
      const result = await attempt(chunks);
      if (result instanceof Response) return result;
      const delay = RETRY_WAITS_MS[tries - 1];
      const again =
        options.retry !== false &&
        result.transient &&
        delay !== undefined &&
        (result.timedOut !== true || tries < MAX_TRIES_AFTER_TIMEOUT);
      if (!again) {
        const counted = tries === 1 ? "" : ` after ${tries} tries`;
        const advice = result.advice === "" ? "" : ` ${result.advice}`;
        throw new DetectorUnavailableError(`${result.happened}${counted}.${advice}`, {
          cause: result.cause,
          problem: {
            kind: result.kind,
            host,
            ...(result.status === undefined ? {} : { status: result.status }),
          },
        });
      }
      await sleep(delay);
    }
  };

  const detectChunks = async (chunks: ReadonlyArray<string>) => {
    const response = await reach(chunks);
    const body = (await response.json().catch(() => ({}))) as {
      readonly results?: ReadonlyArray<{
        readonly entities?: ReadonlyArray<Record<string, unknown>>;
      }>;
    };
    const unreadable = () =>
      new DetectorUnavailableError(
        `The detection service at ${host} returned an answer DoeDesk could not read. If it is your own service, check that it follows the detection contract.`,
        { problem: { kind: "unreadable", host } },
      );
    if (!Array.isArray(body?.results) || body.results.length !== chunks.length) throw unreadable();
    return body.results.map((result, index) => {
      const length = chunks[index]?.length ?? 0;
      const entities: Array<DetectedEntity> = [];
      if (!Array.isArray(result?.entities)) throw unreadable();
      for (const entity of result.entities) {
        const { start, end, kind } = entity ?? {};
        if (
          typeof start !== "number" ||
          typeof end !== "number" ||
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          end > length ||
          start >= end ||
          splitsCharacter(chunks[index] ?? "", start) ||
          splitsCharacter(chunks[index] ?? "", end)
        )
          throw unreadable();
        entities.push({
          start,
          end,
          kind: isEntityKind(kind) && !isProfileKind(kind) ? kind : "OTHER",
        });
      }
      return entities;
    });
  };

  return {
    detect: async (texts) => {
      const pieces = texts.flatMap((text, textIndex) =>
        splitIntoChunks(text).map((chunk) => ({ ...chunk, textIndex })),
      );
      const batches: Array<typeof pieces> = [];
      for (let start = 0; start < pieces.length; start += MAX_CHUNKS_PER_REQUEST) {
        batches.push(pieces.slice(start, start + MAX_CHUNKS_PER_REQUEST));
      }
      // Each worker takes the next batch until none is left. One failure rejects the whole text.
      const detected: Array<Awaited<ReturnType<typeof detectChunks>>> = [];
      let next = 0;
      const worker = async () => {
        while (next < batches.length) {
          const index = next;
          next += 1;
          detected[index] = await detectChunks((batches[index] ?? []).map((piece) => piece.text));
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(MAX_CALLS_AT_ONCE, batches.length) }, () => worker()),
      );
      // Written out in the order of the text, whatever order the answers came in.
      const results: Array<Array<DetectedEntity>> = texts.map(() => []);
      batches.forEach((batch, batchIndex) => {
        batch.forEach((piece, index) => {
          for (const entity of detected[batchIndex]?.[index] ?? []) {
            results[piece.textIndex]?.push({
              start: entity.start + piece.offset,
              end: entity.end + piece.offset,
              kind: entity.kind,
            });
          }
        });
      });
      return results;
    },
  };
};

const EDGE_NOISE = /^[\s()[\]{}<>.,;:،؛"'`|]+|[\s()[\]{}<>.,;:،؛"'`|]+$/g;
const PHONE_FRAGMENT_DIGITS = 7;

/** A short tag needs corroboration before the noise filters. A short phone
 * next to the other half, or a signed letter of a serial, isn't noise. */
const fragmentKind = (text: string, left: DetectedEntity, right: DetectedEntity) => {
  if (left.end > right.start || right.start - left.end > 8) return;
  const gap = text.slice(left.end, right.start);
  const a = left.end - left.start,
    b = right.end - right.start;
  const large = a > b ? left : right;
  if (
    (a === 1 || b === 1) &&
    /^[\p{M}\u200c-\u200f\u061c]*$/u.test(gap) &&
    /^(?:[\p{L}\p{N}][\p{L}\p{N}/-]|[/-][\p{L}\p{N}])$/u.test(
      (text[left.end - 1] ?? "") + (text[right.start] ?? ""),
    )
  )
    return large.kind;
  if (!/^[ \u00a0\u200e\u200f\r\n./-]{0,3}$/u.test(gap)) return;
  if (
    (a === 1 || b === 1) &&
    /[\p{L}\p{N}]/u.test(text[a === 1 ? left.start : right.start] ?? "")
  ) {
    if (left.kind === right.kind && !["PHONE", "DATE", "OTHER"].includes(left.kind))
      return left.kind;
    // Plates and other short codes may switch classes between groups.
    if (
      /[\p{N}]/u.test(text.slice(large.start, large.end)) ||
      /^(?:\p{L} ){1,3}\p{L}$/u.test(text.slice(left.start, right.end))
    ) {
      if (["ID", "ACCOUNT", "CASE", "DEED", "PARCEL"].includes(large.kind)) return large.kind;
    }
  }
  const shortPhone = (s: DetectedEntity) =>
    s.kind === "PHONE" &&
    s.end - s.start <= 16 &&
    (text.slice(s.start, s.end).match(/\p{Nd}/gu)?.length ?? 0) < PHONE_FRAGMENT_DIGITS;
  if (!(shortPhone(left) || shortPhone(right))) return;
  // Optical readers exchange 0 with O or ه, and 1 with I, l or ا.
  if (
    left.kind === right.kind &&
    right.end - left.start <= 32 &&
    /^[+()\p{Nd}OoIlهاأ .\r\n\-\u00a0\u200e\u200f]+$/u.test(text.slice(left.start, right.end))
  )
    return "PHONE";
  if (
    !/\p{Nd}$/u.test(text.slice(left.start, left.end)) ||
    !/^\p{Nd}/u.test(text.slice(right.start, right.end))
  )
    return;

  const other = left.kind === "PHONE" ? right : left;
  if (
    ["ACCOUNT", "CASE", "DEED", "ID", "IBAN", "PARCEL"].includes(other.kind) ||
    (other.kind === "ADDRESS" && !/\s/u.test(gap))
  )
    return other.kind;
};

const joinFragments = (text: string, entities: ReadonlyArray<DetectedEntity>) => {
  const result: Array<DetectedEntity> = [];
  for (const span of entities.toSorted((a, b) => a.start - b.start || b.end - a.end)) {
    const prev = result.at(-1);
    const kind = prev && fragmentKind(text, prev, span);
    if (prev && kind) result[result.length - 1] = { start: prev.start, end: span.end, kind };
    else result.push(span);
  }
  return result;
};

/**
 * Keep the detector's logical unit until rendering. OCR often wraps the last digit
 * onto a line of its own; a fragment is neither a new field nor a short phone.
 */
export const normalizeSpans = (
  text: string,
  entities: ReadonlyArray<DetectedEntity>,
): ReadonlyArray<DetectedEntity> => {
  const normalized: Array<DetectedEntity> = [];
  for (const entity of joinFragments(text, entities)) {
    const surface = text.slice(entity.start, entity.end);
    let trimmed = surface.replace(EDGE_NOISE, "");
    if (trimmed.length < 2) continue;
    const start = entity.start + surface.indexOf(trimmed);
    if (
      entity.kind === "ORG" &&
      /(?:\bCo|\bInc|\bLtd|\bCorp|\bLLP|\bB\.V|\bS\.A|ذ\.م\.م)$/iu.test(trimmed) &&
      text[start + trimmed.length] === "." &&
      start + trimmed.length < entity.end
    )
      trimmed += ".";
    if (
      entity.kind === "PARCEL" &&
      /^(?:plot|parcel|lot|(?:رقم )?(?:ال)?قطعة(?: رقم)?)$/iu.test(trimmed)
    )
      continue;
    // A caller may spell the number out in words.
    if (entity.kind === "PHONE" && !/[\p{L}\p{Nd}]/u.test(trimmed)) continue;
    normalized.push({ start, end: start + trimmed.length, kind: entity.kind });
  }
  return normalized;
};

const BARE_NUMBER = /^[1-9١-٩۱-۹][0-9٠-٩۰-۹]*(?:[,.٫٬][0-9٠-٩۰-۹]+)*$/u;
/** Letters joined to the number, as in `POL-857713407`: a record's own number, never an amount. */
const LETTERS_BEFORE = /[A-Za-z]-?$/u;

/** Only a positive reading of the same span can set aside a model guess. No generic
 * "probably a number" exemption: an ambiguous number stays protected. */
const reconcile = (
  text: string,
  entities: ReadonlyArray<DetectedEntity>,
): ReadonlyArray<DetectedEntity> => {
  if (!entities.length) return [];
  const contextOfNumber = numberContexts(text);
  const dates = calendarDates(text, contextOfNumber);
  let cursor = 0;
  return entities
    .toSorted((a, b) => a.start - b.start)
    .map((entity): DetectedEntity => {
      // A mistyped employee identifier can look exactly like a local mobile.
      // Its own field decides the label; either way the digits remain hidden.
      if (
        entity.kind === "PHONE" &&
        /^[0٠۰][5٥۵][0-9٠-٩۰-۹]{8}$/u.test(text.slice(entity.start, entity.end)) &&
        contextOfNumber(entity.start, entity.end) === "identifier"
      )
        return { ...entity, kind: "ID" };
      return entity;
    })
    .filter((entity) => {
      const surface = text.slice(entity.start, entity.end);
      if (
        ["ID", "CASE", "PARCEL", "DEED", "ACCOUNT", "PHONE", "DATE", "OTHER"].includes(entity.kind)
      ) {
        while (cursor < dates.length && (dates[cursor]?.through ?? 0) <= entity.start) cursor++;
        const date = dates[cursor];
        if (
          entity.kind !== "DATE" &&
          /^[A-Za-z0-9٠-٩۰-۹][A-Za-z0-9٠-٩۰-۹./-]*$/u.test(surface) &&
          !/^3[0-9]{13}3$/.test(toLatinDigits(surface)) &&
          contextOfNumber(entity.start, entity.end) === "product"
        )
          return false;
        if (
          date &&
          date.start <= entity.start &&
          date.through >= entity.end &&
          !date.birth &&
          (entity.kind === "DATE"
            ? date.definiteEvent
            : date.event || entity.kind === "ID" || entity.kind === "OTHER")
        )
          return false;
      }
      if (isShortDial(entity.kind, surface)) {
        const cue = contextOfNumber(entity.start, entity.end);
        return cue !== undefined && !readableNumber(cue);
      }
      if (!BARE_NUMBER.test(surface) || /^3[0-9]{13}3$/.test(toLatinDigits(surface))) return true;
      if (LETTERS_BEFORE.test(text.slice(Math.max(0, entity.start - 2), entity.start))) return true;
      const context = contextOfNumber(entity.start, entity.end);
      return (
        !readableNumber(context) ||
        !["ID", "CASE", "OTHER", "PHONE", "ACCOUNT", "DEED", "PARCEL"].includes(entity.kind)
      );
    });
};

export const checked = async (detector: Detector, texts: ReadonlyArray<string>) => {
  const results = await detector.detect(texts);
  if (
    results.length !== texts.length ||
    texts.some((text, i) => {
      const spans = results[i];
      return (
        !Array.isArray(spans) ||
        spans.some(
          ({ start, end }: DetectedEntity) =>
            !Number.isInteger(start) ||
            !Number.isInteger(end) ||
            start < 0 ||
            start >= end ||
            end > text.length ||
            splitsCharacter(text, start) ||
            splitsCharacter(text, end),
        )
      );
    })
  ) {
    throw new DetectorUnavailableError("The detection service did not check every text.");
  }
  return results;
};

/** Merge evidence before applying the sharing policy. */
export const combineDetectors = (detectors: ReadonlyArray<Detector>): Detector => ({
  detect: async (texts) => {
    const all = await Promise.all(detectors.map((detector) => checked(detector, texts)));
    return texts.map((text, textIndex) =>
      resolveOverlaps(
        reconcile(
          text,
          normalizeSpans(
            text,
            all.flatMap((perDetector) => perDetector[textIndex] ?? []),
          ),
        ),
      ),
    );
  },
});

/**
 * Adds what a second detector finds to what the first found. The second runs only while
 * `second()` returns one, and its explicit extra protections are not filtered
 * as if they were model guesses.
 */
export const withSecondPass = (first: Detector, second: () => Detector | undefined): Detector => ({
  detect: async (texts) => {
    const extra = second();
    if (extra === undefined) return checked(first, texts);
    const [found, more] = await Promise.all([
      checked(first, texts),
      checked(ignoreAppAuthoredBlocks(extra), texts),
    ]);
    return texts.map((text, index) =>
      resolveOverlaps([...(found[index] ?? []), ...normalizeSpans(text, more[index] ?? [])]),
    );
  },
});

const APP_AUTHORED_BLOCK =
  /<(system-reminder|environment_context|permissions instructions)>[\s\S]*?<\/\1>/g;

/**
 * Blanks, in place, the instruction blocks agent programs write (`<system-reminder>` and the
 * like), whose tool names a name detector mistakes for people. Offsets stay valid, and the
 * pattern detector still reads the original text.
 */
export const ignoreAppAuthoredBlocks = (inner: Detector): Detector => ({
  detect: (texts) =>
    inner.detect(
      texts.map((text) => text.replace(APP_AUTHORED_BLOCK, (block) => " ".repeat(block.length))),
    ),
});

/**
 * Remembers what was found in a text. A conversation resends its whole history on every turn,
 * so without this each turn would pay to re-check everything already checked.
 */
export const cacheDetector = (inner: Detector, maxEntries = 5000): Detector => {
  const cache = new Map<string, ReadonlyArray<DetectedEntity>>();
  const keyOf = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("base64");
  return {
    detect: async (texts) => {
      const keys = texts.map(keyOf);
      // A long batch, or another request while we await the detector, can evict entries
      // needed for this result. Pin them for this call only.
      const pinned = new Map<string, ReadonlyArray<DetectedEntity>>();
      const missing = new Map<string, string>();
      keys.forEach((key, index) => {
        const hit = cache.get(key);
        if (hit !== undefined) pinned.set(key, hit);
        else missing.set(key, texts[index] ?? "");
      });
      if (missing.size > 0) {
        const detected = await checked(inner, [...missing.values()]);
        [...missing.keys()].forEach((key, index) => {
          const result = detected[index] ?? [];
          pinned.set(key, result);
          cache.set(key, result);
        });
        while (cache.size > maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
      return keys.map((key) => pinned.get(key) ?? []);
    },
  };
};
