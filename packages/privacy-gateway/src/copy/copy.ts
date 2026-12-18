import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { applyLayer, deidentifyFile, formatOf, withRules } from "../deidentify/index.ts";
import { type DeidentifyContext, extensionOf } from "../deidentify/formats/shared.ts";
import { textHandler } from "../deidentify/formats/text.ts";
import { hashOfFile, type LayerItem } from "../deidentify/layer.ts";
import { DetectorUnavailableError } from "../detect.ts";
import { placeholderPattern } from "../placeholders.ts";
import { type Segment, segmentsBetween } from "./merge.ts";
import {
  ensurePrivateWindowsCopyRoot,
  windowsCopyName,
  windowsFileSystem,
} from "./windowsFiles.ts";

/**
 * The de-identified copy an agent works in, at a path that names nobody. It holds what the person
 * added to the chat and nothing else of their folder, each file de-identified. The agent uses its
 * own tools there, so nothing is rewritten on the way to the AI company.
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
  /** All the files read for one copy, together. Past it the rest is left out, and said to be. */
  readonly maxTotalBytes: number;
}

export const DEFAULT_COPY_LIMITS: CopyLimits = {
  maxEntries: 20_000,
  maxDepth: 12,
  maxTextBytes: 1024 * 1024,
  maxDocumentBytes: 50 * 1024 * 1024,
  concurrency: 4,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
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
  // Settings the vendors' programs load from the folder they start in: hooks, servers, rules.
  ".claude",
  ".codex",
]);

/** The note the agent finds in the copy: what the folder is, and what could not be put in it. */
export const NOTICE_FILE = "ABOUT-THIS-FOLDER.md";
const NOTICE_LINES = 200;

/** Where files the person attached to a message stand in the copy: they lie in no real folder. */
export const ATTACHED_FOLDER = "attached";
/** How a redacted value is written in a name: the label's brackets are a pattern to a shell. */
export const REDACTED_IN_NAME = "REDACTED";

export type WithheldReason =
  | "unsupported"
  | "tooLarge"
  | "encrypted"
  | "unchecked"
  | "unavailable"
  | "unreadable"
  | "linkOutside"
  | "neverMirrored"
  | "beyondLimits";

const REASONS: Readonly<Record<WithheldReason, string>> = {
  unsupported: "this kind of file cannot be de-identified",
  tooLarge: "the file is too large to de-identify",
  encrypted: "the file is protected with a password",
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
  /** A file attached to a message: it has no place in the real folder, and `real` is its id. */
  readonly attached?: true;
  /** `CopyOptions.redacted.key` as it was when this file was de-identified. Unset: none. */
  readonly redaction?: string;
  /** The stamp of the person's decisions the file was made, or withheld, with. */
  readonly decided?: string;
  readonly scan?: number | undefined;
}

/** A file the person attached to a message, kept by the app outside any project folder. */
export interface AttachedFile {
  readonly id: string;
  readonly name: string;
  /** Where the app keeps it on this computer. */
  readonly path: string;
}

export interface CopyManifest {
  readonly version: 2;
  readonly mode: CopyMode;
  readonly realRoot: string;
  readonly copyRoot: string;
  /** A folder's or file's own name, and the name it has in every copy path. */
  readonly names: Readonly<Record<string, string>>;
  readonly entries: ReadonlyArray<CopyEntry>;
  /** Files changed on both sides since the last sync, by real path. Held for the person. */
  readonly conflicts: ReadonlyArray<string>;
  /** What the agent did that was not carried to the real folder, as of the last writing back. */
  readonly held?: ReadonlyArray<HeldChange>;
}

export type HeldReason =
  /** The chat asks before anything is changed: the person has not said yes yet. */
  | "approval"
  /** The turn stopped before its work was carried over: the person looks first. */
  | "interrupted"
  | "changedUnderneath"
  | "removedUnderneath"
  | "replacedUnderneath"
  | "nameTaken"
  | "openElsewhere"
  | "unwritable"
  | "document"
  | "coveredPicture"
  | "removedValues"
  | "standInLeft"
  | "name"
  | "notFollowed"
  | "movedRedaction"
  | "linkOut"
  | "outsideFolder"
  | "manyDeleted"
  | "attached";

/** A change the agent made in the copy that was not carried to the real folder. */
export interface HeldChange {
  /** The same for the same change every time it is found, so a client can name it. */
  readonly id: string;
  readonly kind: "edited" | "created" | "deleted" | "renamed" | "link";
  /** Path in the copy. */
  readonly copy: string;
  /** Path in the real folder, where the change has one. */
  readonly real?: string;
  /** For a rename, the path the file has in the real folder now. */
  readonly from?: string;
  readonly reason: HeldReason;
  /** True when the person may carry it out as the agent left it. */
  readonly appliable: boolean;
  /** True when the agent's version may be saved as a new file beside the person's own. */
  readonly savable: boolean;
  /**
   * The person's own text at the place that could not be carried, where one place is the
   * reason: the paragraph or the cell that had a value removed. It holds their real values.
   */
  readonly where?: string;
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
  /**
   * What the person added, as paths in the real folder: a file, or a folder with all it holds.
   * Nothing else of the folder is read, copied or named.
   */
  readonly selection: ReadonlyArray<string>;
  /** Files the person attached to a message. */
  readonly attached?: ReadonlyArray<AttachedFile> | undefined;
  /** True for a sealed file, by its path in the real folder: it is absent, and not named. */
  readonly isSealed?: ((realPath: string) => boolean) | undefined;
  /**
   * The copy a person reviewed of this file as it is now, with their choice for each item. It
   * goes into the copy in place of what detection alone would make.
   */
  readonly reviewed?:
    | ((file: {
        /** The path in the real folder, or `attachedKey(id)` for an attached file. */
        readonly real: string;
        /** The name that says what kind of file it is: an attached file's own name. */
        readonly name: string;
        readonly bytes: Buffer;
      }) => Promise<Buffer | undefined>)
    | undefined;
  /**
   * What the person has decided about this file where they review files, as a stamp. When it
   * differs from the one the copy was made with, the file is made again: a word hidden after the
   * file was first given must not stay readable in the copy. An attached file is asked for by
   * `attachedKey(id)`.
   */
  readonly decided?: ((real: string) => string | undefined) | undefined;
  /**
   * Values the person redacted in this chat. Redacting is a decision about the value in the
   * chat, not about one place it stands: wherever such a value is found in another file it is
   * written as a redaction label, in a masked copy too. `key` names the set: a file made under
   * another key is made again.
   */
  readonly redacted?:
    | { readonly key: string; readonly has: (value: string) => boolean }
    | undefined;
  readonly limits?: Partial<CopyLimits> | undefined;
  /** Told as files are de-identified: how many of those that need it are done. */
  readonly onProgress?: ((progress: CopyProgress) => void) | undefined;
  /** Stops the work between two files. What was made stays, and the next sync goes on. */
  readonly signal?: AbortSignal | undefined;
}

export interface CopyProgress {
  /** Files that have to be read and de-identified in this run. */
  readonly total: number;
  readonly done: number;
}

export interface SyncReport {
  readonly mirrored: number;
  /** Of the mirrored files, how many were de-identified in this run and not taken as they were. */
  readonly deidentified: number;
  readonly withheld: ReadonlyArray<{ readonly copy: string; readonly reason: WithheldReason }>;
  readonly sealed: number;
  readonly conflicts: ReadonlyArray<string>;
  readonly bytesRead: number;
  /** Of the mirrored files, how many came from a copy the person reviewed. */
  readonly reviewed: number;
  /** True when the run was stopped before every file was done. */
  readonly stopped: boolean;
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
    // At the top of the drive, where every folder above a copy is the app's own to open to a
    // container: PowerShell looks at each on its way in, and one under ProgramData or the home
    // folder cannot be shown to it. One folder for each account, named by nothing of theirs.
    const account = `${environment.USERDOMAIN ?? ""}\\${environment.USERNAME ?? ""}`.toLowerCase();
    const mark = NodeCrypto.createHash("sha256").update(account).digest("hex").slice(0, 8);
    return NodePath.win32.join(`${environment.SystemDrive ?? "C:"}\\`, `DoeDesk-${mark}`);
  }
  return `/var/tmp/doedesk-${NodeOS.userInfo().uid}`;
};

/**
 * A new copy's folders under `root`: the working folder, and a temp folder beside it. The names
 * are short on purpose: Claude Code gives sandboxed commands the shared temp folder, which the
 * session may not use, when the path of its own is long (44 characters worked, 58 did not).
 */
export const newCopyPlace = (
  root: string,
  /** Whose copies these are: a server sweeps only the places that carry its own mark. */
  owner?: string,
  /** Windows: `doedesk-confine.exe`, which makes `root` without PowerShell. */
  windowsLauncher?: string,
): { readonly work: string; readonly temp: string } => {
  if (windowsFileSystem) ensurePrivateWindowsCopyRoot(root, windowsLauncher);
  else NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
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
    if (owner !== undefined) {
      NodeFS.writeFileSync(NodePath.join(place, OWNER_FILE), owner, { mode: 0o600 });
    }
    return { work, temp };
  }
};

/** Beside `work` and `t`, out of the agent's reach: which server made the place. Names nobody. */
const OWNER_FILE = "owner";

/**
 * Removes the places under `root` that this owner made and no chat uses any more. A place with
 * another mark, or none, belongs to another DoeDesk on this computer and is left alone.
 */
export const sweepCopyPlaces = (
  root: string,
  owner: string,
  inUse: ReadonlySet<string>,
): ReadonlyArray<string> => {
  const removed: Array<string> = [];
  let places: ReadonlyArray<string>;
  try {
    places = NodeFS.readdirSync(root);
  } catch {
    return removed;
  }
  for (const name of places) {
    const place = NodePath.join(root, name);
    if (inUse.has(NodePath.join(place, "work"))) continue;
    try {
      if (NodeFS.readFileSync(NodePath.join(place, OWNER_FILE), "utf8") !== owner) continue;
      NodeFS.rmSync(place, { recursive: true, force: true });
      removed.push(place);
    } catch {
      // No mark: not ours to remove.
    }
  }
  return removed;
};

/**
 * Windows: removes the copy root once no chat has a place in it. What is left then is the
 * agent's program files, copied in for the containers and copied again when next needed.
 * Elsewhere the root is shared by every DoeDesk on the computer and stays.
 */
export const removeUnusedCopyRoot = (root: string, windows: boolean = windowsFileSystem): void => {
  if (!windows) return;
  try {
    if (NodeFS.readdirSync(root).some((name) => name !== "tools")) return;
    NodeFS.rmSync(root, { recursive: true, force: true });
  } catch {
    // No root, or a program file a chat that just started is running from: nothing to remove.
  }
};

/** The bytes under a folder, for telling a person what the copies take. Links are not followed. */
export const folderBytes = (folder: string): number => {
  let total = 0;
  let entries: ReadonlyArray<NodeFS.Dirent>;
  try {
    entries = NodeFS.readdirSync(folder, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const path = NodePath.join(folder, entry.name);
    if (entry.isDirectory()) total += folderBytes(path);
    else if (entry.isFile()) total += NodeFS.statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  }
  return total;
};

const BASELINE_FOLDER = "base";

/**
 * Where the copy of an Office file is kept as it was handed to the agent, by its hash. An edit
 * of such a file is carried back part by part, and only this says which parts the agent changed.
 * It holds what the copy holds, and is kept with the manifest, out of the agent's reach.
 */
export const baselinePath = (stateDir: string, copyHash: string): string =>
  NodePath.join(stateDir, BASELINE_FOLDER, copyHash.replace(/[^A-Za-z0-9_-]/gu, "_"));

/** Keeps the copy file as the baseline of its own later edit. Costs no disk where files clone. */
export const keepBaseline = (stateDir: string, copyFile: string, copyHash: string): void => {
  const kept = baselinePath(stateDir, copyHash);
  if (NodeFS.existsSync(kept)) return;
  NodeFS.mkdirSync(NodePath.dirname(kept), { recursive: true, mode: 0o700 });
  NodeFS.copyFileSync(copyFile, kept, NodeFS.constants.COPYFILE_FICLONE);
};

const pruneBaselines = (stateDir: string, entries: ReadonlyArray<CopyEntry>): void => {
  const folder = NodePath.join(stateDir, BASELINE_FOLDER);
  let kept: ReadonlyArray<string>;
  try {
    kept = NodeFS.readdirSync(folder);
  } catch {
    return;
  }
  const wanted = new Set(
    entries.flatMap((entry) =>
      entry.copyHash === undefined
        ? []
        : [NodePath.basename(baselinePath(stateDir, entry.copyHash))],
    ),
  );
  for (const name of kept) {
    if (!wanted.has(name)) NodeFS.rmSync(NodePath.join(folder, name), { force: true });
  }
};

/** True for a file whose edit is carried back part by part: it needs its baseline kept. */
export const isOfficePackage = (path: string): boolean => OFFICE_PACKAGES.has(extensionOf(path));
const OFFICE_PACKAGES: ReadonlySet<string> = new Set([".docx", ".xlsx", ".pptx"]);

const MANIFEST_FILE = "manifest.json";

export const readManifest = (stateDir: string): CopyManifest | undefined => {
  try {
    const parsed = JSON.parse(
      NodeFS.readFileSync(NodePath.join(stateDir, MANIFEST_FILE), "utf8"),
    ) as CopyManifest;
    return parsed.version === 2 ? parsed : undefined;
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
  redacted?: CopyOptions["redacted"],
): Promise<ReadonlyArray<string>> => {
  const { pseudonymizer } = context;
  // A value the person redacted in this chat is not named by a stand-in either.
  const withoutRedacted = (name: string): string =>
    redacted === undefined
      ? name
      : name.replace(placeholderPattern(), (token) => {
          const value = pseudonymizer.vault.resolve(token);
          return value !== undefined && redacted.has(value) ? REDACTED_IN_NAME : token;
        });
  const written: Array<string> = [];
  for (let from = 0; from < names.length; from += NAMES_AT_ONCE) {
    const batch = names.slice(from, from + NAMES_AT_ONCE);
    if (mode === "masked") {
      const { texts } = await pseudonymizer.mask(
        batch.map((text) => ({ text, mode: "detect" as const })),
        context.neverMask ?? [],
      );
      written.push(...batch.map((name, index) => withoutRedacted(texts[index] ?? name)));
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
        text += name.slice(cursor, span.start) + REDACTED_IN_NAME;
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
  /** Where the bytes are, for a file that lies in no real folder. */
  readonly source?: string;
}

/** A path of the selection as the manifest writes paths, or undefined when it leaves the folder. */
const selected = (path: string): string | undefined => {
  const parts = path.split(/[\\/]/u).filter((part) => part !== "" && part !== ".");
  return parts.includes("..") ||
    (windowsFileSystem && parts.some((part) => windowsCopyName(part) !== part))
    ? undefined
    : parts.join("/");
};

const selectedOnWindows = async (root: string, path: string): Promise<string | undefined> => {
  const parts = path === "" ? [] : path.split("/");
  const actual: Array<string> = [];
  for (const [index, part] of parts.entries()) {
    const entries = await NodeFSP.readdir(onDisk(root, actual.join("/")), {
      withFileTypes: true,
    }).catch(() => []);
    const matches = entries.filter(({ name }) => name.toUpperCase() === part.toUpperCase());
    const entry =
      matches.find(({ name }) => name === part) ??
      (matches.length === 1 &&
      (await NodeFSP.lstat(onDisk(root, [...actual, part].join("/"))).then(
        () => true,
        () => false,
      ))
        ? matches[0]
        : undefined);
    if (entry === undefined || (index < parts.length - 1 && !entry.isDirectory())) return undefined;
    actual.push(entry.name);
  }
  return actual.join("/");
};

const WINDOWS_NEVER_MIRRORED = new Set([...NEVER_MIRRORED].map((name) => name.toUpperCase()));
const neverMirroredOnDisk = (name: string): boolean =>
  windowsFileSystem ? WINDOWS_NEVER_MIRRORED.has(name.toUpperCase()) : NEVER_MIRRORED.has(name);

/**
 * What the person added, and nothing beside it: each chosen file with the folders that lead to
 * it, each chosen folder with all it holds, level by level and bounded.
 */
const walk = async (
  root: string,
  selection: ReadonlyArray<string>,
  limits: CopyLimits,
): Promise<ReadonlyArray<Found>> => {
  const found = new Map<string, Found>();
  const statOf = (real: string) => NodeFSP.lstat(onDisk(root, real)).catch(() => undefined);
  const full = (): boolean => found.size >= limits.maxEntries;
  let level: Array<{ readonly folder: string; readonly depth: number }> = [];
  const selectedPaths = new Set<string>();
  for (const chosen of [...new Set(selection.map(selected))].toSorted()) {
    if (chosen === undefined) continue;
    const path = windowsFileSystem ? await selectedOnWindows(root, chosen) : chosen;
    if (path === undefined || selectedPaths.has(path)) continue;
    selectedPaths.add(path);
    const parts = path === "" ? [] : path.split("/");
    // A file inside `.git` is not had by naming it either.
    if (parts.some(neverMirroredOnDisk)) continue;
    const stats =
      path === "" ? await NodeFSP.stat(root).catch(() => undefined) : await statOf(path);
    if (stats === undefined) continue;
    for (let depth = 1; depth < parts.length; depth += 1) {
      const real = parts.slice(0, depth).join("/");
      if (found.has(real)) continue;
      found.set(real, {
        real,
        name: parts[depth - 1] ?? "",
        folder: parts.slice(0, depth - 1).join("/"),
        kind: "folder",
        size: 0,
        mtimeMs: 0,
        mode: 0,
      });
    }
    const base = {
      real: path,
      name: parts.at(-1) ?? "",
      folder: parts.slice(0, -1).join("/"),
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      mode: stats.mode,
    };
    if (stats.isDirectory()) {
      if (path !== "") found.set(path, { ...base, kind: "folder", size: 0, mtimeMs: 0, mode: 0 });
      level.push({ folder: path, depth: parts.length });
    } else if (stats.isSymbolicLink() || stats.isFile()) {
      found.set(path, { ...base, kind: stats.isFile() ? "file" : "link" });
    }
  }
  while (level.length > 0) {
    const next: typeof level = [];
    for (const { folder, depth } of level) {
      const entries = await NodeFSP.readdir(onDisk(root, folder), { withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of entries.toSorted((left, right) => (left.name < right.name ? -1 : 1))) {
        const real = joined(folder, entry.name);
        if (found.has(real)) continue;
        const kind: Found["kind"] | undefined = entry.isSymbolicLink()
          ? "link"
          : entry.isDirectory()
            ? "folder"
            : entry.isFile()
              ? "file"
              : undefined;
        if (kind === undefined) continue;
        const base = { real, name: entry.name, folder, kind, size: 0, mtimeMs: 0, mode: 0 };
        if (neverMirroredOnDisk(entry.name)) {
          found.set(real, { ...base, skipped: "neverMirrored" });
          continue;
        }
        if (windowsFileSystem && windowsCopyName(entry.name) !== entry.name) {
          found.set(real, { ...base, skipped: "unreadable" });
          continue;
        }
        if (full() || (kind === "folder" && depth >= limits.maxDepth)) {
          found.set(real, { ...base, skipped: "beyondLimits" });
          continue;
        }
        if (kind === "folder") {
          found.set(real, base);
          next.push({ folder: real, depth: depth + 1 });
          continue;
        }
        const stats = await statOf(real);
        if (stats === undefined) continue;
        found.set(real, { ...base, size: stats.size, mtimeMs: stats.mtimeMs, mode: stats.mode });
      }
    }
    level = next;
  }
  // A folder before what it holds, so its path in the copy is known first.
  return [...found.values()].toSorted((left, right) => (left.real < right.real ? -1 : 1));
};

/** The real "path" of an attached file: no path of a folder starts with a colon and an id. */
export const attachedKey = (id: string): string => `:attached/${id}`;

const attachedFound = async (
  attached: ReadonlyArray<AttachedFile>,
): Promise<ReadonlyArray<Found>> => {
  const found: Array<Found> = [];
  for (const file of attached) {
    const stats = await NodeFSP.stat(file.path).catch(() => undefined);
    if (stats === undefined || !stats.isFile()) continue;
    found.push({
      real: attachedKey(file.id),
      name: file.name.replace(UNSAFE_IN_NAME, "_"),
      folder: ATTACHED_FOLDER,
      kind: "file",
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      mode: 0o600,
      source: file.path,
    });
  }
  return found;
};

/** A name no other entry of the folder has, on a file system that takes `A` and `a` for one. */
const freeName = (wanted: string, taken: Set<string>): string => {
  const extension = extensionOf(wanted);
  const stem = extension === "" ? wanted : wanted.slice(0, wanted.length - extension.length);
  let name = wanted;
  for (
    let count = 2;
    taken.has(name.toLowerCase()) || name.toLowerCase() === NOTICE_FILE.toLowerCase();
    count += 1
  ) {
    const suffix = ` (${count})`;
    name = windowsFileSystem
      ? `${stem.slice(0, 255 - suffix.length - extension.length)}${suffix}${extension}`
      : `${stem}${suffix}${extension}`;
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
  readonly reviewed?: true;
}

/** One file de-identified: its copy, or why there is none. Never throws: a failure withholds. */
const deidentify = async (
  /** The name the file is read by: it says what kind of file it is. */
  path: string,
  /** What the person's review knows the file by. */
  real: string,
  bytes: Buffer,
  options: CopyOptions,
  limits: CopyLimits,
): Promise<Made> => {
  const defaultMode = options.mode === "masked" ? "mask" : "redact";
  const file = { path, bytes };
  // What the person redacted elsewhere in this chat is redacted here too.
  const withRedacted = <Item extends LayerItem>(items: ReadonlyArray<Item>): ReadonlyArray<Item> =>
    options.redacted === undefined
      ? items
      : items.map((item) =>
          item.action === "mask" &&
          item.preview !== undefined &&
          options.redacted?.has(item.preview) === true
            ? { ...item, action: "redact" as const }
            : item,
        );
  const segmentsOf = (copy: Buffer): ReadonlyArray<Segment> | undefined => {
    const real = textOf(bytes);
    const written = textOf(copy);
    return real === undefined || written === undefined ? undefined : segmentsBetween(real, written);
  };
  const made = (copy: Buffer, reviewed: boolean): Made => {
    const segments = segmentsOf(copy);
    return {
      bytes: copy,
      ...(segments === undefined ? {} : { segments }),
      ...(reviewed ? { reviewed: true as const } : {}),
    };
  };
  try {
    const reviewed = await options.reviewed?.({ real, name: path, bytes });
    if (reviewed !== undefined) return made(reviewed, true);
    if (formatOf(path) !== undefined && formatOf(path) !== textHandler) {
      if (bytes.length > limits.maxDocumentBytes) return { withheld: "tooLarge" };
      if (isEncrypted(path, bytes)) return { withheld: "encrypted" };
      const layer = await deidentifyFile(file, options.context, {
        projectId: "copy",
        defaultMode,
      });
      // Nobody reviewed this file: a part that was not checked may hold anything.
      if (layer.warnings.length > 0) return { withheld: "unchecked" };
      const decided = { ...layer, items: withRedacted(layer.items) };
      return made((await applyLayer(file, decided, options.context)).bytes, false);
    }
    const text = textOf(bytes);
    if (text === undefined) return { withheld: "unsupported" };
    if (bytes.length > limits.maxTextBytes) return { withheld: "tooLarge" };
    const detection = await textHandler.detect(file, options.context, defaultMode);
    // As the person's lists decide it: a word they said is never hidden here is kept.
    const items = withRules(detection.items, options.context);
    return made((await textHandler.apply(file, withRedacted(items), options.context)).bytes, false);
  } catch (cause) {
    return { withheld: cause instanceof DetectorUnavailableError ? "unavailable" : "unreadable" };
  }
};

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/**
 * True for a file that opens only with a password. Office writes such a .docx, .xlsx or .pptx as
 * a compound file with the package encrypted inside it; a PDF says so in its trailer.
 */
const isEncrypted = (path: string, bytes: Buffer): boolean => {
  const extension = extensionOf(path);
  if (extension === ".pdf") return bytes.subarray(-4096).includes("/Encrypt");
  return bytes.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC);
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

/** Reasons that say a file the person added is missing. The others say what a folder holds. */
const NAMED_IN_NOTICE: ReadonlySet<WithheldReason> = new Set([
  "unsupported",
  "tooLarge",
  "encrypted",
  "unchecked",
  "unavailable",
  "unreadable",
]);

/**
 * The note the agent finds in the copy. It says what the folder is and names the files the
 * person added that are not in it. It never says what else the person's folder holds.
 */
export const noticeText = (
  mode: CopyMode,
  withheld: ReadonlyArray<{ readonly copy: string; readonly reason: WithheldReason }>,
): string => {
  const named = withheld.filter((entry) => NAMED_IN_NOTICE.has(entry.reason));
  const lines = named
    .slice(0, NOTICE_LINES)
    .map((entry) => `- \`${entry.copy}\`: ${REASONS[entry.reason]}`);
  const more = named.length - lines.length;
  return [
    "# About this folder",
    "",
    "This folder holds de-identified copies of the files the person added to this chat, and",
    "nothing else. It is not their whole folder: they have other files, which cannot be seen,",
    "listed or opened from here. When a task needs a file that is not here, say which one and ask",
    "the person to add it to the chat. Do not guess at what the missing files hold.",
    "",
    mode === "masked"
      ? "Personal details in these files and in their names are written as codes such as `DOE_PERSON_R43U2`. Each code is the value itself as far as your work goes: write it exactly where the value belongs, and the person sees the real value there, in your reply and in files you write here. Say nothing about the codes to the person."
      : "Personal details in these files and in their names were removed and are marked `[REDACTED]` (`REDACTED` in a name). Nothing can put them back: work around a redacted value, and say so when a task needs one.",
    ...(lines.length === 0
      ? []
      : [
          "",
          "The person added these files too, and they could not be put here:",
          "",
          ...lines,
          ...(more > 0 ? ["", `And ${more} more.`] : []),
        ]),
    "",
  ].join("\n");
};

/** Removes folders of the copy that hold nothing any more, from the deepest up. */
const removeEmptyFolders = (copyRoot: string, folders: ReadonlyArray<string>): void => {
  for (const folder of folders.toSorted((left, right) => right.length - left.length)) {
    try {
      NodeFS.rmdirSync(onDisk(copyRoot, folder));
    } catch {
      // It still holds something, or is gone already.
    }
  }
};

/**
 * Brings the copy up to what the person added: makes it, or after a change remakes what changed.
 * A file the agent has edited in the copy and not yet handed back is left as the agent has it;
 * one changed on both sides is a conflict. Only a file whose bytes changed is de-identified again.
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
  const attached = await attachedFound(options.attached ?? []);
  const found = [
    ...(await walk(realRoot, options.selection, limits)),
    ...(attached.length === 0
      ? []
      : [
          {
            real: attachedKey(""),
            name: ATTACHED_FOLDER,
            folder: "",
            kind: "folder" as const,
            size: 0,
            mtimeMs: 0,
            mode: 0,
          },
          ...attached,
        ]),
  ];

  const names: Record<string, string> = { ...previous?.names };
  const unnamed = [...new Set(found.map((entry) => entry.name))].filter(
    (name) => names[name] === undefined && name !== ATTACHED_FOLDER,
  );
  let namesWritten: ReadonlyArray<string>;
  try {
    namesWritten = await deidentifyNames(unnamed, options.mode, options.context, options.redacted);
  } catch (cause) {
    throw new CopyUnavailableError(
      `The names of the files could not be checked for personal data, so they were not added. ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
  }
  unnamed.forEach((name, index) => (names[name] = namesWritten[index] ?? REDACTED_IN_NAME));
  names[ATTACHED_FOLDER] = ATTACHED_FOLDER;

  // Paths: a path keeps the copy path it had; a new one takes a name free in its folder.
  const copyPaths = new Map<string, string>([["", ""]]);
  const taken = new Map<string, Set<string>>();
  const takenIn = (folder: string): Set<string> => {
    let set = taken.get(folder);
    if (set === undefined) taken.set(folder, (set = new Set()));
    return set;
  };
  const folderOf = (entry: Found): string =>
    entry.source === undefined ? entry.folder : attachedKey("");
  for (const entry of found) {
    const kept = before.get(entry.real)?.copy;
    if (kept !== undefined) {
      copyPaths.set(entry.real, kept);
      takenIn(folderOf(entry)).add(NodePath.posix.basename(kept).toLowerCase());
    }
  }
  for (const entry of found) {
    if (copyPaths.has(entry.real)) continue;
    const folder = copyPaths.get(folderOf(entry)) ?? "";
    const wanted = names[entry.name] ?? REDACTED_IN_NAME;
    const name = freeName(
      windowsFileSystem ? windowsCopyName(wanted) : wanted,
      takenIn(folderOf(entry)),
    );
    copyPaths.set(entry.real, joined(folder, name));
  }
  const copyPathOf = (real: string): string => copyPaths.get(real) ?? real;

  const entries = new Map<string, CopyEntry>();
  const conflicts = new Set<string>();
  let deidentified = 0;
  let reviewed = 0;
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
    if (entry.source === undefined && options.isSealed?.(entry.real) === true) {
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

  const sourceOf = (entry: Found): string => entry.source ?? onDisk(realRoot, entry.real);
  const redaction = options.redacted?.key ?? "";
  const decidedOf = (entry: Found): string => options.decided?.(entry.real) ?? "";
  // An unopened file has no review layer to invalidate when its scanner changes.
  const currentScan = (entry: Found, was: CopyEntry) => was.scan === formatOf(entry.name)?.revision;
  const unchangedSince = (entry: Found, was: CopyEntry | undefined): boolean =>
    was !== undefined &&
    currentScan(entry, was) &&
    was.realSize === entry.size &&
    was.realMtimeMs === entry.mtimeMs &&
    (was.decided ?? "") === decidedOf(entry) &&
    // What the person redacted in this chat changed since: the file is made again.
    (was.withheld !== undefined || (was.redaction ?? "") === redaction);
  /** A file that is taken as it stands in the copy, with no reading and no detection. */
  const settled = (entry: Found): boolean => {
    const was = before.get(entry.real);
    if (was === undefined) return false;
    if (was.withheld === undefined && editedInCopy(was)) return true;
    return (
      unchangedSince(entry, was) &&
      was.withheld !== "unavailable" &&
      (was.withheld !== undefined || NodeFS.existsSync(onDisk(copyRoot, was.copy)))
    );
  };
  const total = files.filter((entry) => !settled(entry)).length;
  let done = 0;
  let stopped = false;
  options.onProgress?.({ total, done });

  await inParallel(files, limits.concurrency, async (entry) => {
    const copy = copyPathOf(entry.real);
    const was = before.get(entry.real);
    const copyFile = onDisk(copyRoot, copy);
    const attachedMark = entry.source === undefined ? {} : { attached: true as const };
    const unchanged = unchangedSince(entry, was);
    if (was !== undefined && was.withheld === undefined && editedInCopy(was)) {
      // The agent's edit waits to be handed back. A real file changed meanwhile is a conflict.
      if (!unchanged && hashOnDisk(sourceOf(entry)) !== was.realHash) conflicts.add(entry.real);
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
    const finished = (): void => {
      done += 1;
      options.onProgress?.({ total, done });
    };
    const cancelled = () => options.signal?.aborted === true;
    if (cancelled()) {
      // Stopped: what the copy had stays as it was, and a file not yet made is made next time.
      stopped = true;
      if (was !== undefined) entries.set(entry.real, was);
      return;
    }
    if (bytesRead + entry.size > limits.maxTotalBytes) {
      removeFromCopy(copy);
      entries.set(entry.real, {
        real: entry.real,
        copy,
        kind: "file",
        withheld: "beyondLimits",
        ...attachedMark,
      });
      finished();
      return;
    }
    // Counted before the read, so files read at once do not all slip under the limit.
    bytesRead += entry.size;
    const bytes = await NodeFSP.readFile(sourceOf(entry)).catch(() => undefined);
    if (bytes === undefined) {
      removeFromCopy(copy);
      entries.set(entry.real, {
        real: entry.real,
        copy,
        kind: "file",
        withheld: "unreadable",
        ...attachedMark,
      });
      finished();
      return;
    }
    const realHash = hashOfFile(bytes);
    const stamp = {
      realHash,
      scan: formatOf(entry.name)?.revision,
      realSize: entry.size,
      realMtimeMs: entry.mtimeMs,
    };
    if (
      was?.realHash === realHash &&
      currentScan(entry, was) &&
      was.withheld === undefined &&
      (was.redaction ?? "") === redaction &&
      (was.decided ?? "") === decidedOf(entry) &&
      NodeFS.existsSync(copyFile)
    ) {
      entries.set(entry.real, { ...was, ...stamp });
      finished();
      return;
    }
    // An attached file is de-identified by its own name: its id says nothing of its kind.
    const made = await deidentify(
      entry.source === undefined ? entry.real : entry.name,
      entry.real,
      bytes,
      options,
      limits,
    );
    // A cancelled read can look like a decoder failure. Never cache it as a permanent refusal.
    if (made.bytes === undefined && cancelled()) {
      stopped = true;
      if (was !== undefined) entries.set(entry.real, was);
      return;
    }
    // Read after the file was made: making it can bring the person's decisions up to the file.
    const decidedNow = decidedOf(entry);
    const decidedMark = decidedNow === "" ? {} : { decided: decidedNow };
    if (made.bytes === undefined) {
      removeFromCopy(copy);
      entries.set(entry.real, {
        real: entry.real,
        copy,
        kind: "file",
        withheld: made.withheld ?? "unreadable",
        ...stamp,
        ...attachedMark,
        ...decidedMark,
      });
      finished();
      return;
    }
    deidentified += 1;
    if (made.reviewed === true) reviewed += 1;
    await NodeFSP.mkdir(NodePath.dirname(copyFile), { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(copyFile, made.bytes, { mode: (entry.mode & 0o777) | 0o600 });
    const copyHash = hashOfFile(made.bytes);
    if (isOfficePackage(entry.name)) keepBaseline(options.stateDir, copyFile, copyHash);
    entries.set(entry.real, {
      real: entry.real,
      copy,
      kind: "file",
      ...stamp,
      copyHash,
      ...(made.segments === undefined ? {} : { segments: made.segments }),
      ...attachedMark,
      ...(redaction === "" ? {} : { redaction }),
      ...decidedMark,
    });
    finished();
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

  // What is no longer among what the person added leaves the copy, unless the agent's edit of it
  // is still waiting.
  const emptied: Array<string> = [];
  for (const was of previous?.entries ?? []) {
    if (entries.has(was.real) || found.some((entry) => entry.real === was.real)) continue;
    if (was.kind === "file" && was.withheld === undefined && editedInCopy(was)) {
      conflicts.add(was.real);
      entries.set(was.real, was);
      continue;
    }
    if (was.kind === "folder") emptied.push(was.copy);
    else if (NodeFS.existsSync(onDisk(copyRoot, was.copy))) removeFromCopy(was.copy);
  }
  removeEmptyFolders(copyRoot, emptied);

  const all = [...entries.values()].toSorted((left, right) => (left.real < right.real ? -1 : 1));
  const withheld = all.flatMap((entry) =>
    entry.withheld === undefined ? [] : [{ copy: entry.copy, reason: entry.withheld }],
  );
  NodeFS.writeFileSync(NodePath.join(copyRoot, NOTICE_FILE), noticeText(options.mode, withheld), {
    mode: 0o600,
  });
  pruneBaselines(options.stateDir, all);

  writeManifest(options.stateDir, {
    version: 2,
    mode: options.mode,
    realRoot,
    copyRoot,
    names,
    entries: all,
    conflicts: [...conflicts],
    ...(previous?.held === undefined ? {} : { held: previous.held }),
  });
  return {
    mirrored: all.filter((entry) => entry.kind === "file" && entry.withheld === undefined).length,
    deidentified,
    withheld,
    sealed,
    conflicts: [...conflicts],
    bytesRead,
    reviewed,
    stopped,
  };
};

/** Removes a copy and what is kept about it. The real folder is not touched. */
export const removeCopy = (place: {
  readonly work: string;
  readonly temp: string;
  readonly stateDir: string;
}): void => {
  // `work` and `t` lie in a folder of their own, made by `newCopyPlace`.
  const home = NodePath.dirname(place.work);
  if (NodePath.basename(place.work) === "work" && NodePath.dirname(place.temp) === home) {
    NodeFS.rmSync(home, { recursive: true, force: true });
  } else {
    NodeFS.rmSync(place.work, { recursive: true, force: true });
    NodeFS.rmSync(place.temp, { recursive: true, force: true });
  }
  NodeFS.rmSync(place.stateDir, { recursive: true, force: true });
};
