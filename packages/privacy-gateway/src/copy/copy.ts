import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { applyLayer, deidentifyFile, formatOf } from "../deidentify/index.ts";
import { type DeidentifyContext, extensionOf } from "../deidentify/formats/shared.ts";
import { textHandler } from "../deidentify/formats/text.ts";
import { hashOfFile } from "../deidentify/layer.ts";
import { DetectorUnavailableError } from "../detect.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";
import { type Segment, segmentsBetween } from "./merge.ts";

/**
 * The de-identified copy of a folder: a mirror, at a path that names nobody, in which every file
 * has been through de-identification. An agent works there with its own tools, so nothing is
 * rewritten on the way to the AI company. A file that could not be de-identified is not in it.
 */

export type CopyMode = "masked" | "redacted";

export interface CopyLimits {
  /** Files and folders looked at. Past it the rest of the folder is left out, and said to be. */
  readonly maxEntries: number;
  readonly maxDepth: number;
  /** A text file larger than this is left out: it would be one detection call. */
  readonly maxTextBytes: number;
  readonly maxDocumentBytes: number;
  /** Files de-identified at once. Each may ask the detection and the reading service. */
  readonly concurrency: number;
}

export const DEFAULT_COPY_LIMITS: CopyLimits = {
  maxEntries: 20_000,
  maxDepth: 12,
  maxTextBytes: 1024 * 1024,
  maxDocumentBytes: 50 * 1024 * 1024,
  concurrency: 4,
};

/**
 * Never mirrored. `.git` holds the folder's whole history with the real values in it: version
 * control stays with the real folder. Dependency folders are other people's code in numbers no
 * detection service is asked about.
 */
export const NEVER_MIRRORED: ReadonlySet<string> = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".venv",
  ".DS_Store",
]);

/** The file in the copy that tells the agent what exists and cannot be opened. */
export const NOTICE_FILE = "NOT-IN-THIS-COPY.md";
const NOTICE_LINES = 400;

export type WithheldReason =
  | "unsupported"
  | "tooLarge"
  | "unchecked"
  | "unavailable"
  | "unreadable"
  | "linkOutside"
  | "neverMirrored"
  | "beyondLimits";

const REASONS: Readonly<Record<WithheldReason, string>> = {
  unsupported: "this kind of file cannot be de-identified",
  tooLarge: "the file is too large to de-identify",
  unchecked: "a part of the file could not be checked for personal data",
  unavailable: "checking for personal data was not available",
  unreadable: "the file could not be opened",
  linkOutside: "it is a link to a place outside this folder",
  neverMirrored: "version-control data and dependency folders are not copied",
  beyondLimits: "the folder is larger than what is copied",
};

export interface CopyEntry {
  /** Path in the real folder, `/` between folders. */
  readonly real: string;
  /** Path in the copy. */
  readonly copy: string;
  readonly kind: "file" | "folder" | "link";
  readonly withheld?: WithheldReason;
  readonly realHash?: string;
  readonly realSize?: number;
  readonly realMtimeMs?: number;
  /** The copy file as it was written here: differing bytes are the agent's edit. */
  readonly copyHash?: string;
  /** For a text file, what the copy replaced. Without it an edit cannot be carried back. */
  readonly segments?: ReadonlyArray<Segment>;
  /** For a link, the path in the copy it leads to. */
  readonly target?: string;
}

export interface CopyManifest {
  readonly version: 1;
  readonly mode: CopyMode;
  readonly realRoot: string;
  readonly copyRoot: string;
  /** A folder's or file's own name, and the name it has in every copy path. */
  readonly names: Readonly<Record<string, string>>;
  readonly entries: ReadonlyArray<CopyEntry>;
  /** Files changed on both sides since the last sync, by real path. Held for the person. */
  readonly conflicts: ReadonlyArray<string>;
}

export interface CopyOptions {
  /** The person's folder. Read, never written to, by a sync. */
  readonly realRoot: string;
  /** Where the copy is. See `neutralCopyRoot`. */
  readonly copyRoot: string;
  /** Where the manifest is kept: outside the copy, on this computer, beside the vault. */
  readonly stateDir: string;
  readonly mode: CopyMode;
  readonly context: DeidentifyContext;
  /** True for a sealed file, by its path in the real folder: it is absent, and not named. */
  readonly isSealed?: ((realPath: string) => boolean) | undefined;
  readonly limits?: Partial<CopyLimits> | undefined;
}

export interface SyncReport {
  readonly mirrored: number;
  /** Of the mirrored files, how many were de-identified in this run and not taken as they were. */
  readonly deidentified: number;
  readonly withheld: ReadonlyArray<{ readonly copy: string; readonly reason: WithheldReason }>;
  readonly sealed: number;
  readonly conflicts: ReadonlyArray<string>;
  readonly bytesRead: number;
}

/** The names could not be de-identified, so no copy was made. Written for the person. */
export class CopyUnavailableError extends Error {
  override readonly name = "CopyUnavailableError";
}

/**
 * A place for copies whose path names no account, client or project. A home folder's path names
 * the account, so it is never under one. The folder is this user's alone.
 */
export const neutralCopyRoot = (
  platform: string,
  environment: Readonly<Record<string, string | undefined>>,
): string => {
  if (platform === "darwin") return "/Users/Shared/DoeDesk";
  if (platform === "win32") {
    return NodePath.win32.join(environment.ProgramData ?? "C:\\ProgramData", "DoeDesk");
  }
  return `/var/tmp/doedesk-${NodeOS.userInfo().uid}`;
};

/**
 * A new copy's folders under `root`: the working folder, and a temp folder beside it. The names
 * are short on purpose: Claude Code gives sandboxed commands the shared temp folder, which the
 * session may not use, when the path of its own is long (44 characters worked, 58 did not).
 */
export const newCopyPlace = (root: string): { readonly work: string; readonly temp: string } => {
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (;;) {
    const place = NodePath.join(root, NodeCrypto.randomBytes(4).toString("hex"));
    try {
      NodeFS.mkdirSync(place, { mode: 0o700 });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw cause;
    }
    const work = NodePath.join(place, "work");
    const temp = NodePath.join(place, "t");
    NodeFS.mkdirSync(work, { mode: 0o700 });
    NodeFS.mkdirSync(temp, { mode: 0o700 });
    return { work, temp };
  }
};

const MANIFEST_FILE = "manifest.json";

export const readManifest = (stateDir: string): CopyManifest | undefined => {
  try {
    const parsed = JSON.parse(
      NodeFS.readFileSync(NodePath.join(stateDir, MANIFEST_FILE), "utf8"),
    ) as CopyManifest;
    return parsed.version === 1 ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export const writeManifest = (stateDir: string, manifest: CopyManifest): void => {
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const path = NodePath.join(stateDir, MANIFEST_FILE);
  const pending = `${path}.${process.pid}.tmp`;
  NodeFS.writeFileSync(pending, JSON.stringify(manifest), { mode: 0o600 });
  NodeFS.renameSync(pending, path);
};

/** A path of the manifest as a path on this computer. */
export const onDisk = (root: string, path: string): string =>
  NodePath.join(root, ...path.split("/"));

const joined = (folder: string, name: string): string =>
  folder === "" ? name : `${folder}/${name}`;

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** The text of a file that is text, whatever its name says. Undefined for anything else. */
export const textOf = (bytes: Buffer): string | undefined => {
  if (bytes.subarray(0, 8192).includes(0)) return undefined;
  try {
    return UTF8.decode(bytes);
  } catch {
    return undefined;
  }
};

const NAMES_AT_ONCE = 100;
const UNSAFE_IN_NAME = /[/\\\0]/gu;

/**
 * Each name as it is written in the copy. A name is de-identified once and written the same
 * wherever it stands. Masked: the values in it get their stand-ins, so a name the model writes
 * back is restored like any text. Redacted: the label stands there.
 */
const deidentifyNames = async (
  names: ReadonlyArray<string>,
  mode: CopyMode,
  context: DeidentifyContext,
): Promise<ReadonlyArray<string>> => {
  const { pseudonymizer } = context;
  const written: Array<string> = [];
  for (let from = 0; from < names.length; from += NAMES_AT_ONCE) {
    const batch = names.slice(from, from + NAMES_AT_ONCE);
    if (mode === "masked") {
      const { texts } = await pseudonymizer.mask(
        batch.map((text) => ({ text, mode: "detect" as const })),
        context.neverMask ?? [],
      );
      written.push(...batch.map((name, index) => texts[index] ?? name));
      continue;
    }
    // A name joins its words; read with the joins opened, the places stay the same.
    const opened = batch.map((name) => name.replace(/[_\-.]/gu, " "));
    const found = await pseudonymizer.find([...batch, ...opened], context.neverMask ?? []);
    batch.forEach((name, index) => {
      const spans = [...(found[index] ?? []), ...(found[batch.length + index] ?? [])].toSorted(
        (left, right) => left.start - right.start,
      );
      let text = "";
      let cursor = 0;
      for (const span of spans) {
        if (span.start < cursor) continue;
        text += name.slice(cursor, span.start) + REDACTED_LABEL;
        cursor = span.end;
      }
      written.push(text + name.slice(cursor));
    });
  }
  return names.map((name, index) => {
    const copy = (written[index] ?? name).replace(UNSAFE_IN_NAME, "_");
    const extension = extensionOf(name);
    // A detector that took the whole name for one value would hide what kind of file it is.
    return copy.toLowerCase().endsWith(extension) ? copy : `${copy}${extension}`;
  });
};

interface Found {
  readonly real: string;
  readonly name: string;
  readonly folder: string;
  readonly kind: "file" | "folder" | "link";
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
  readonly skipped?: WithheldReason;
}

/** The folder's entries, level by level and bounded, so a huge tree costs its listing at most. */
const walk = async (root: string, limits: CopyLimits): Promise<ReadonlyArray<Found>> => {
  const found: Array<Found> = [];
  let level = [""];
  for (let depth = 0; level.length > 0; depth += 1) {
    const next: Array<string> = [];
    for (const folder of level) {
      const entries = await NodeFSP.readdir(onDisk(root, folder), { withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of entries.toSorted((left, right) => (left.name < right.name ? -1 : 1))) {
        const real = joined(folder, entry.name);
        const kind: Found["kind"] | undefined = entry.isSymbolicLink()
          ? "link"
          : entry.isDirectory()
            ? "folder"
            : entry.isFile()
              ? "file"
              : undefined;
        if (kind === undefined) continue;
        const base = { real, name: entry.name, folder, kind, size: 0, mtimeMs: 0, mode: 0 };
        if (NEVER_MIRRORED.has(entry.name)) {
          found.push({ ...base, skipped: "neverMirrored" });
          continue;
        }
        if (found.length >= limits.maxEntries || (kind === "folder" && depth >= limits.maxDepth)) {
          found.push({ ...base, skipped: "beyondLimits" });
          continue;
        }
        if (kind === "folder") {
          found.push(base);
          next.push(real);
          continue;
        }
        const stats = await NodeFSP.lstat(onDisk(root, real)).catch(() => undefined);
        if (stats === undefined) continue;
        found.push({ ...base, size: stats.size, mtimeMs: stats.mtimeMs, mode: stats.mode });
      }
    }
    level = next;
  }
  return found;
};

/** A name no other entry of the folder has, on a file system that takes `A` and `a` for one. */
const freeName = (wanted: string, taken: Set<string>): string => {
  const extension = extensionOf(wanted);
  const stem = extension === "" ? wanted : wanted.slice(0, wanted.length - extension.length);
  let name = wanted;
  for (let count = 2; taken.has(name.toLowerCase()) || name === NOTICE_FILE; count += 1) {
    name = `${stem} (${count})${extension}`;
  }
  taken.add(name.toLowerCase());
  return name;
};

const hashOnDisk = (path: string): string | undefined => {
  try {
    return hashOfFile(NodeFS.readFileSync(path));
  } catch {
    return undefined;
  }
};

interface Made {
  readonly bytes?: Buffer;
  readonly segments?: ReadonlyArray<Segment>;
  readonly withheld?: WithheldReason;
}

/** One file de-identified: its copy, or why there is none. Never throws: a failure withholds. */
const deidentify = async (
  path: string,
  bytes: Buffer,
  options: CopyOptions,
  limits: CopyLimits,
): Promise<Made> => {
  const defaultMode = options.mode === "masked" ? "mask" : "redact";
  const file = { path, bytes };
  try {
    if (formatOf(path) !== undefined && formatOf(path) !== textHandler) {
      if (bytes.length > limits.maxDocumentBytes) return { withheld: "tooLarge" };
      const layer = await deidentifyFile(file, options.context, {
        projectId: "copy",
        defaultMode,
      });
      // Nobody reviews a copy: a part that was not checked may hold anything.
      if (layer.warnings.length > 0) return { withheld: "unchecked" };
      const applied = await applyLayer(file, layer, options.context);
      const real = textOf(bytes);
      const copy = textOf(applied.bytes);
      const segments =
        real === undefined || copy === undefined ? undefined : segmentsBetween(real, copy);
      return { bytes: applied.bytes, ...(segments === undefined ? {} : { segments }) };
    }
    const text = textOf(bytes);
    if (text === undefined) return { withheld: "unsupported" };
    if (bytes.length > limits.maxTextBytes) return { withheld: "tooLarge" };
    const detection = await textHandler.detect(file, options.context, defaultMode);
    const applied = await textHandler.apply(file, detection.items, options.context);
    const segments = segmentsBetween(text, applied.bytes.toString("utf8"));
    return { bytes: applied.bytes, ...(segments === undefined ? {} : { segments }) };
  } catch (cause) {
    return { withheld: cause instanceof DetectorUnavailableError ? "unavailable" : "unreadable" };
  }
};

const inParallel = async <Item>(
  items: ReadonlyArray<Item>,
  concurrency: number,
  run: (item: Item) => Promise<void>,
): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await run(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
};

const noticeText = (
  withheld: ReadonlyArray<{ readonly copy: string; readonly reason: WithheldReason }>,
): string => {
  const lines = withheld
    .slice(0, NOTICE_LINES)
    .map((entry) => `- \`${entry.copy}\`: ${REASONS[entry.reason]}`);
  const more = withheld.length - lines.length;
  return [
    "# Not in this copy",
    "",
    "This folder is a de-identified copy of the person's folder. The files and folders below exist",
    "there and are not here: they cannot be opened, listed or changed from this copy. Say so when",
    "a task needs one of them, so the person can decide what to do.",
    "",
    ...lines,
    ...(more > 0 ? ["", `And ${more} more.`] : []),
    "",
  ].join("\n");
};

/**
 * Brings the copy up to the real folder: makes it, or after a change remakes what changed. A
 * file the agent has edited in the copy and not yet handed back is left as the agent has it; one
 * changed on both sides is a conflict. Only a file whose bytes changed is de-identified again.
 */
export const syncCopy = async (options: CopyOptions): Promise<SyncReport> => {
  const limits = { ...DEFAULT_COPY_LIMITS, ...options.limits };
  const { copyRoot, realRoot } = options;
  let previous = readManifest(options.stateDir);
  if (
    previous !== undefined &&
    (previous.mode !== options.mode ||
      previous.realRoot !== realRoot ||
      previous.copyRoot !== copyRoot ||
      !NodeFS.existsSync(copyRoot))
  ) {
    // Another mode is another copy: nothing of a masked one may stand in a redacted one. A copy
    // that is gone is made again, and is not taken for one the agent emptied.
    NodeFS.rmSync(copyRoot, { recursive: true, force: true });
    previous = undefined;
  }
  NodeFS.mkdirSync(copyRoot, { recursive: true, mode: 0o700 });
  const before = new Map((previous?.entries ?? []).map((entry) => [entry.real, entry]));
  const found = await walk(realRoot, limits);

  const names: Record<string, string> = { ...previous?.names };
  const unnamed = [...new Set(found.map((entry) => entry.name))].filter(
    (name) => names[name] === undefined,
  );
  let namesWritten: ReadonlyArray<string>;
  try {
    namesWritten = await deidentifyNames(unnamed, options.mode, options.context);
  } catch (cause) {
    throw new CopyUnavailableError(
      `The names of the folder's files could not be checked for personal data, so no copy was made. ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
  }
  unnamed.forEach((name, index) => (names[name] = namesWritten[index] ?? REDACTED_LABEL));

  // Paths: a path keeps the copy path it had; a new one takes a name free in its folder.
  const copyPaths = new Map<string, string>([["", ""]]);
  const taken = new Map<string, Set<string>>();
  const takenIn = (folder: string): Set<string> => {
    let set = taken.get(folder);
    if (set === undefined) taken.set(folder, (set = new Set()));
    return set;
  };
  for (const entry of found) {
    const kept = before.get(entry.real)?.copy;
    if (kept !== undefined) {
      copyPaths.set(entry.real, kept);
      takenIn(entry.folder).add(NodePath.posix.basename(kept).toLowerCase());
    }
  }
  for (const entry of found) {
    if (copyPaths.has(entry.real)) continue;
    const folder = copyPaths.get(entry.folder) ?? "";
    const name = freeName(names[entry.name] ?? REDACTED_LABEL, takenIn(entry.folder));
    copyPaths.set(entry.real, joined(folder, name));
  }
  const copyPathOf = (real: string): string => copyPaths.get(real) ?? real;

  const entries = new Map<string, CopyEntry>();
  const conflicts = new Set<string>();
  let deidentified = 0;
  let sealed = 0;
  let bytesRead = 0;

  /** True when the agent changed the copy's file since it was written here. */
  const editedInCopy = (entry: CopyEntry): boolean =>
    entry.copyHash !== undefined && hashOnDisk(onDisk(copyRoot, entry.copy)) !== entry.copyHash;

  const removeFromCopy = (copy: string): void =>
    NodeFS.rmSync(onDisk(copyRoot, copy), { recursive: true, force: true });

  const files: Array<Found> = [];
  for (const entry of found) {
    const copy = copyPathOf(entry.real);
    if (options.isSealed?.(entry.real) === true) {
      sealed += 1;
      removeFromCopy(copy);
      continue;
    }
    if (entry.skipped !== undefined) {
      entries.set(entry.real, {
        real: entry.real,
        copy,
        kind: entry.kind,
        withheld: entry.skipped,
      });
    } else if (entry.kind === "folder") {
      NodeFS.mkdirSync(onDisk(copyRoot, copy), { recursive: true, mode: 0o700 });
      entries.set(entry.real, { real: entry.real, copy, kind: "folder" });
    } else if (entry.kind === "file") {
      files.push(entry);
    }
  }

  await inParallel(files, limits.concurrency, async (entry) => {
    const copy = copyPathOf(entry.real);
    const was = before.get(entry.real);
    const copyFile = onDisk(copyRoot, copy);
    const unchanged =
      was !== undefined && was.realSize === entry.size && was.realMtimeMs === entry.mtimeMs;
    if (was !== undefined && was.withheld === undefined && editedInCopy(was)) {
      // The agent's edit waits to be handed back. A real file changed meanwhile is a conflict.
      if (!unchanged && hashOnDisk(onDisk(realRoot, entry.real)) !== was.realHash) {
        conflicts.add(entry.real);
      }
      entries.set(entry.real, was);
      return;
    }
    // A file withheld because detection was away is tried again; any other reason still holds.
    if (
      was !== undefined &&
      unchanged &&
      was.withheld !== "unavailable" &&
      (was.withheld !== undefined || NodeFS.existsSync(copyFile))
    ) {
      entries.set(entry.real, was);
      return;
    }
    const bytes = await NodeFSP.readFile(onDisk(realRoot, entry.real)).catch(() => undefined);
    if (bytes === undefined) {
      removeFromCopy(copy);
      entries.set(entry.real, { real: entry.real, copy, kind: "file", withheld: "unreadable" });
      return;
    }
    bytesRead += bytes.length;
    const realHash = hashOfFile(bytes);
    const stamp = { realHash, realSize: entry.size, realMtimeMs: entry.mtimeMs };
    if (was?.realHash === realHash && was.withheld === undefined && NodeFS.existsSync(copyFile)) {
      entries.set(entry.real, { ...was, ...stamp });
      return;
    }
    const made = await deidentify(entry.real, bytes, options, limits);
    if (made.bytes === undefined) {
      removeFromCopy(copy);
      entries.set(entry.real, {
        real: entry.real,
        copy,
        kind: "file",
        withheld: made.withheld ?? "unreadable",
        ...stamp,
      });
      return;
    }
    deidentified += 1;
    await NodeFSP.mkdir(NodePath.dirname(copyFile), { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(copyFile, made.bytes, { mode: (entry.mode & 0o777) | 0o600 });
    entries.set(entry.real, {
      real: entry.real,
      copy,
      kind: "file",
      ...stamp,
      copyHash: hashOfFile(made.bytes),
      ...(made.segments === undefined ? {} : { segments: made.segments }),
    });
  });

  // Links last: one is made only to something that is in the copy.
  const resolvedRoot = await NodeFSP.realpath(realRoot);
  for (const entry of found) {
    if (entry.kind !== "link" || entry.skipped !== undefined) continue;
    if (options.isSealed?.(entry.real) === true) continue;
    const copy = copyPathOf(entry.real);
    const copyFile = onDisk(copyRoot, copy);
    NodeFS.rmSync(copyFile, { force: true });
    const leadsTo = await NodeFSP.realpath(onDisk(realRoot, entry.real)).catch(() => undefined);
    const inside =
      leadsTo === undefined
        ? undefined
        : NodePath.relative(resolvedRoot, leadsTo).split(NodePath.sep).join("/");
    const target = inside === undefined ? undefined : entries.get(inside);
    if (
      inside === undefined ||
      inside.startsWith("..") ||
      target === undefined ||
      target.withheld !== undefined
    ) {
      entries.set(entry.real, { real: entry.real, copy, kind: "link", withheld: "linkOutside" });
      continue;
    }
    const targetFile = onDisk(copyRoot, target.copy);
    await NodeFSP.mkdir(NodePath.dirname(copyFile), { recursive: true, mode: 0o700 });
    await NodeFSP.symlink(NodePath.relative(NodePath.dirname(copyFile), targetFile), copyFile);
    entries.set(entry.real, { real: entry.real, copy, kind: "link", target: target.copy });
  }

  // What left the real folder leaves the copy, unless the agent's edit of it is still waiting.
  for (const was of previous?.entries ?? []) {
    if (entries.has(was.real) || found.some((entry) => entry.real === was.real)) continue;
    if (was.kind === "file" && was.withheld === undefined && editedInCopy(was)) {
      conflicts.add(was.real);
      entries.set(was.real, was);
      continue;
    }
    if (NodeFS.existsSync(onDisk(copyRoot, was.copy))) removeFromCopy(was.copy);
  }

  const all = [...entries.values()].toSorted((left, right) => (left.real < right.real ? -1 : 1));
  const withheld = all.flatMap((entry) =>
    entry.withheld === undefined ? [] : [{ copy: entry.copy, reason: entry.withheld }],
  );
  const notice = NodePath.join(copyRoot, NOTICE_FILE);
  if (withheld.length > 0) NodeFS.writeFileSync(notice, noticeText(withheld), { mode: 0o600 });
  else NodeFS.rmSync(notice, { force: true });

  writeManifest(options.stateDir, {
    version: 1,
    mode: options.mode,
    realRoot,
    copyRoot,
    names,
    entries: all,
    conflicts: [...conflicts],
  });
  return {
    mirrored: all.filter((entry) => entry.kind === "file" && entry.withheld === undefined).length,
    deidentified,
    withheld,
    sealed,
    conflicts: [...conflicts],
    bytesRead,
  };
};
