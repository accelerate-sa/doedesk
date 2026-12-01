import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { MAX_CARRIED_FILE } from "./carry.ts";
import { CODEX_CUSTOMIZATION_ENTRIES } from "./tools.ts";

const MAX_SYNCED_FILES = 5000;
const MAX_SYNCED_DEPTH = 16;

/**
 * The reusable entries of Antigravity's profile a chat may change for good. Its sign-in and the
 * app's own settings for it are copied in (`ANTIGRAVITY_PROFILE_FILES`) and never carried back.
 */
export const ANTIGRAVITY_SYNCED_ENTRIES: ReadonlyArray<string> = ["GEMINI.md", "config/skills"];

/** Never carried out of a chat's home, whatever list names them: a program's sign-in. */
const SIGN_IN_NAMES: ReadonlySet<string> = new Set([
  "auth.json",
  ".credentials.json",
  "antigravity-oauth-token",
  ".oauth_refresh.lock",
  ".oauth_refresh.lock.owner",
  ".device-keys.json",
  ".device-keys.lock",
]);

/** Each regular file under the named entries, by its path from the root, with its SHA-256. */
export type CarriedSnapshot = Readonly<Record<string, string>>;

export interface ConfigChange {
  /** The file's path from the root, with forward slashes. */
  readonly path: string;
  readonly kind: "added" | "modified" | "deleted";
  /** The file in the chat's home. Absent for a deletion. */
  readonly source?: string;
  /** The SHA-256 of the file in the chat's home. Absent for a deletion. */
  readonly hash?: string;
}

const partsOf = (path: string): ReadonlyArray<string> | undefined => {
  const parts = path.split("/");
  return parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))
    ? undefined
    : parts;
};

const hashOf = (bytes: Buffer): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

/**
 * The regular files under the named entries. A link is never followed: one made inside the
 * sandbox would lead the app, which is not confined, to any file of the person's. `linkedEntries`
 * is for a root the program cannot make links in (the person's own folder): there a named entry
 * that is a link is the person's, and is read where it leads.
 */
const filesUnder = (
  root: string,
  entries: ReadonlyArray<string>,
  linkedEntries: boolean,
): Map<string, { readonly file: string; readonly size: number }> => {
  const found = new Map<string, { readonly file: string; readonly size: number }>();
  const walk = (file: string, path: string, depth: number, top: boolean): void => {
    if (found.size >= MAX_SYNCED_FILES || depth > MAX_SYNCED_DEPTH) return;
    if (SIGN_IN_NAMES.has(NodePath.basename(file))) return;
    let stat = NodeFS.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink() === true) {
      if (!top || !linkedEntries) return;
      stat = NodeFS.statSync(file, { throwIfNoEntry: false });
    }
    if (stat === undefined) return;
    if (stat.isFile()) {
      found.set(path, { file, size: stat.size });
      return;
    }
    if (!stat.isDirectory()) return;
    let names: ReadonlyArray<string>;
    try {
      names = NodeFS.readdirSync(file).toSorted();
    } catch {
      return;
    }
    for (const name of names) walk(NodePath.join(file, name), `${path}/${name}`, depth + 1, false);
  };
  for (const entry of entries) {
    const parts = partsOf(entry);
    if (parts !== undefined) walk(NodePath.join(root, ...parts), entry, 0, true);
  }
  return found;
};

const hashFile = (file: string): string | undefined => {
  try {
    return hashOf(NodeFS.readFileSync(file));
  } catch {
    return undefined;
  }
};

/** What the named reusable entries hold now, to compare with after a turn. */
export const snapshotCarriedEntries = (
  insideRoot: string,
  entries: ReadonlyArray<string>,
  options?: { readonly linkedEntries?: boolean },
): CarriedSnapshot => {
  const snapshot: Record<string, string> = {};
  for (const [path, { file, size }] of filesUnder(
    insideRoot,
    entries,
    options?.linkedEntries === true,
  )) {
    if (size > MAX_CARRIED_FILE) continue;
    const hash = hashFile(file);
    if (hash !== undefined) snapshot[path] = hash;
  }
  return snapshot;
};

/**
 * What the program added, changed and deleted under the named entries since the snapshot. A
 * file that became a link, a folder, or larger than a settings file is left out, not deleted.
 */
export const diffCarriedEntries = (
  snapshot: CarriedSnapshot,
  insideRoot: string,
  entries: ReadonlyArray<string>,
  options?: { readonly linkedEntries?: boolean },
): ReadonlyArray<ConfigChange> => {
  const changes: Array<ConfigChange> = [];
  const now = filesUnder(insideRoot, entries, options?.linkedEntries === true);
  for (const [path, { file, size }] of now) {
    if (size > MAX_CARRIED_FILE) continue;
    const hash = hashFile(file);
    if (hash === undefined || snapshot[path] === hash) continue;
    changes.push({
      path,
      kind: snapshot[path] === undefined ? "added" : "modified",
      source: file,
      hash,
    });
  }
  for (const path of Object.keys(snapshot)) {
    if (now.has(path)) continue;
    const parts = partsOf(path);
    if (parts === undefined) continue;
    // Gone, and nothing in its place: anything else there is not a deletion to carry out.
    if (NodeFS.lstatSync(NodePath.join(insideRoot, ...parts), { throwIfNoEntry: false })) continue;
    changes.push({ path, kind: "deleted" });
  }
  return changes.toSorted((left, right) => left.path.localeCompare(right.path));
};

/** The snapshot after these changes were settled, carried out or dropped. */
export const advanceSnapshot = (
  snapshot: CarriedSnapshot,
  changes: ReadonlyArray<ConfigChange>,
): CarriedSnapshot => {
  const next: Record<string, string> = { ...snapshot };
  for (const change of changes) {
    if (change.hash === undefined) delete next[change.path];
    else next[change.path] = change.hash;
  }
  return next;
};

const isWithin = (root: string, path: string): boolean => {
  const relative = NodePath.relative(root, path);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

/**
 * Where a change lands in the person's folder. A link the person keeps there (a managed
 * `GEMINI.md`, a `skills` folder kept elsewhere) is followed to the real file or folder, so the
 * link stays a link; from there on every part is looked at again, so the path stays inside
 * what the link names. Undefined when it cannot be written safely.
 */
const hostTargetOf = (hostRoot: string, path: string, create: boolean): string | undefined => {
  const parts = partsOf(path);
  if (parts === undefined) return undefined;
  let folder: string;
  try {
    folder = NodeFS.realpathSync(hostRoot);
  } catch {
    return undefined;
  }
  let within = folder;
  for (const part of parts.slice(0, -1)) {
    const next = NodePath.join(folder, part);
    const stat = NodeFS.lstatSync(next, { throwIfNoEntry: false });
    if (stat === undefined) {
      if (!create) return undefined;
      NodeFS.mkdirSync(next, { mode: 0o700 });
      folder = next;
    } else if (stat.isSymbolicLink()) {
      try {
        folder = NodeFS.realpathSync(next);
      } catch {
        return undefined;
      }
      if (!NodeFS.statSync(folder).isDirectory()) return undefined;
      within = folder;
    } else if (stat.isDirectory()) {
      folder = next;
    } else {
      return undefined;
    }
  }
  const target = NodePath.join(folder, parts.at(-1) ?? "");
  const stat = NodeFS.lstatSync(target, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink() === true) {
    try {
      const real = NodeFS.realpathSync(target);
      return NodeFS.statSync(real).isFile() ? real : undefined;
    } catch {
      // A link to nothing: writing would make a file wherever it names.
      return undefined;
    }
  }
  if (stat !== undefined && !stat.isFile()) return undefined;
  try {
    return isWithin(within, NodeFS.realpathSync(NodePath.dirname(target))) ? target : undefined;
  } catch {
    return undefined;
  }
};

const decoder = new TextDecoder("utf-8", { fatal: true });

/** The bytes as text, when they are UTF-8 text. */
const textOf = (bytes: Buffer): string | undefined => {
  if (bytes.includes(0)) return undefined;
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
};

/** A text file with the person's values put back for its stand-ins; any other file as it is. */
export const restoredBytes = (bytes: Buffer, restore: (text: string) => string): Buffer => {
  const text = textOf(bytes);
  return text === undefined ? bytes : Buffer.from(restore(text), "utf8");
};

const writeAtomically = (target: string, bytes: Buffer, executable: boolean): void => {
  const existing = NodeFS.statSync(target, { throwIfNoEntry: false });
  const mode = ((existing?.mode ?? 0o644) & 0o777) | (executable ? 0o100 : 0);
  const temp = NodePath.join(
    NodePath.dirname(target),
    `.${NodePath.basename(target)}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    NodeFS.writeFileSync(temp, bytes, { mode, flag: "wx" });
    try {
      NodeFS.chmodSync(temp, mode);
    } catch {
      // Non-POSIX filesystems ignore mode bits.
    }
    NodeFS.renameSync(temp, target);
  } catch (cause) {
    NodeFS.rmSync(temp, { force: true });
    throw cause;
  }
};

/**
 * The file a change names, as it was when the change was found. Undefined when it is no longer
 * that file: changed again, or replaced by a link, since it was compared. The next comparison
 * finds what stands there then.
 */
export const changedFile = (
  change: ConfigChange,
): { readonly bytes: Buffer; readonly executable: boolean } | undefined => {
  if (change.source === undefined || change.hash === undefined) return undefined;
  try {
    const stat = NodeFS.lstatSync(change.source);
    if (!stat.isFile() || stat.size > MAX_CARRIED_FILE) return undefined;
    const bytes = NodeFS.readFileSync(change.source);
    return hashOf(bytes) === change.hash
      ? { bytes, executable: (stat.mode & 0o100) !== 0 }
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Carries a chat's changes to its reusable settings, skills and instructions to the person's
 * own folder. Returns the changes that reached it; one that could not be written safely stays
 * out, and is found again by the next comparison.
 */
export const applyConfigChanges = (input: {
  readonly hostRoot: string;
  readonly changes: ReadonlyArray<ConfigChange>;
  /** Puts the person's values back for the stand-ins a text file holds. */
  readonly restore: (text: string) => string;
}): ReadonlyArray<ConfigChange> => {
  const applied: Array<ConfigChange> = [];
  for (const change of input.changes) {
    if (SIGN_IN_NAMES.has(NodePath.posix.basename(change.path))) continue;
    try {
      const target = hostTargetOf(input.hostRoot, change.path, change.kind !== "deleted");
      if (change.kind === "deleted") {
        // Nothing there, or nothing that may be removed: the deletion is settled either way.
        if (target !== undefined) NodeFS.rmSync(target, { force: true });
        applied.push(change);
        continue;
      }
      const found = target === undefined ? undefined : changedFile(change);
      if (target === undefined || found === undefined) continue;
      writeAtomically(target, restoredBytes(found.bytes, input.restore), found.executable);
      applied.push(change);
    } catch {
      // Read-only, in use, or gone: left for the next comparison.
    }
  }
  return applied;
};

/**
 * For entries the program wrote in the person's own folder: puts the person's values back for
 * the stand-ins in each text file it added or changed. Returns the snapshot to compare with next.
 */
export const restoreInPlace = (input: {
  readonly root: string;
  readonly entries: ReadonlyArray<string>;
  readonly snapshot: CarriedSnapshot;
  readonly restore: (text: string) => string;
}): { readonly restored: number; readonly snapshot: CarriedSnapshot } => {
  let restored = 0;
  const options = { linkedEntries: true };
  for (const change of diffCarriedEntries(input.snapshot, input.root, input.entries, options)) {
    if (change.source === undefined) continue;
    try {
      const real = NodeFS.realpathSync(change.source);
      const stat = NodeFS.statSync(real);
      const bytes = NodeFS.readFileSync(real);
      const next = restoredBytes(bytes, input.restore);
      if (next.equals(bytes)) continue;
      writeAtomically(real, next, (stat.mode & 0o100) !== 0);
      restored += 1;
    } catch {
      // Read-only or gone: its stand-ins stay, which reveals nothing.
    }
  }
  return {
    restored,
    snapshot: snapshotCarriedEntries(input.root, input.entries, options),
  };
};

/**
 * What Codex on macOS and Linux may write of its own folder in a chat that does not ask first,
 * as entries of its permission profile's `filesystem` table. Memories, sessions, history, its
 * sign-in and `config.toml` stay closed. A sandbox cannot grant a path that is not there.
 */
export const codexMacLinuxWritableCustomizations = (
  codexHome: string,
): Readonly<Record<string, "write">> => {
  const writable: Record<string, "write"> = {};
  for (const entry of CODEX_CUSTOMIZATION_ENTRIES) {
    try {
      writable[NodeFS.realpathSync(NodePath.join(codexHome, entry))] = "write";
    } catch {
      // Not there: nothing to grant.
    }
  }
  return writable;
};

/**
 * Makes what `codexMacLinuxWritableCustomizations` names, where Codex's folder exists and lacks
 * it: an empty `AGENTS.md` and empty `skills` and `prompts` folders read as none at all.
 */
export const ensureCodexCustomizations = (codexHome: string): void => {
  if (NodeFS.statSync(codexHome, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  for (const entry of CODEX_CUSTOMIZATION_ENTRIES) {
    const path = NodePath.join(codexHome, entry);
    if (NodeFS.lstatSync(path, { throwIfNoEntry: false }) !== undefined) continue;
    try {
      if (NodePath.extname(entry) === "") NodeFS.mkdirSync(path, { mode: 0o700 });
      else NodeFS.writeFileSync(path, "", { mode: 0o600, flag: "wx" });
    } catch {
      // Read-only: the entry is not granted, and Codex works as it does in a chat that asks.
    }
  }
};

/** The reusable entries one chat's program was started with, and where the person keeps them. */
export interface TrackedConfig {
  /** The person's folder the entries were copied from, and changes are carried to. */
  readonly hostRoot: string;
  /** The chat's copy of that folder. The same as `hostRoot` when the program writes in place. */
  readonly insideRoot: string;
  readonly entries: ReadonlyArray<string>;
  /** What the entries held when the program was started. */
  readonly snapshot: CarriedSnapshot;
}

/** By the chat's copy folder. The program's start writes it; the end of a turn reads it. */
const tracked = new Map<string, TrackedConfig>();

/**
 * Notes, at a program's start, the reusable entries of the chat that works in this copy. A
 * later start from the same folders keeps the first snapshot: a new one would take what the
 * program changed in between for what it was given.
 */
export const trackCarriedConfig = (
  work: string,
  config: Omit<TrackedConfig, "snapshot">,
): TrackedConfig => {
  const known = tracked.get(work);
  if (known?.hostRoot === config.hostRoot && known.insideRoot === config.insideRoot) return known;
  const inPlace = config.hostRoot === config.insideRoot;
  const made = {
    ...config,
    snapshot: snapshotCarriedEntries(config.insideRoot, config.entries, {
      linkedEntries: inPlace,
    }),
  };
  tracked.set(work, made);
  return made;
};

export const trackedCarriedConfig = (work: string): TrackedConfig | undefined => tracked.get(work);

export const untrackCarriedConfig = (work: string): void => {
  tracked.delete(work);
};

/** Forgets every copy that is no chat's any more. */
export const sweepCarriedConfig = (inUse: ReadonlySet<string>): void => {
  for (const work of tracked.keys()) if (!inUse.has(work)) tracked.delete(work);
};
