import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** A settings or skill file is small. Anything larger is a cache or a download. */
export const MAX_CARRIED_FILE = 8 * 1024 * 1024;
const MAX_CARRIED_TREE_BYTES = 32 * 1024 * 1024;
const MAX_CARRIED_TREE_FILES = 1000;
const MAX_CARRIED_DEPTH = 16;

interface CopyBudget {
  files: number;
  bytes: number;
}

const newBudget = (): CopyBudget => ({ files: 0, bytes: 0 });

const withinBudget = (budget: CopyBudget, size: number): boolean =>
  size <= MAX_CARRIED_FILE &&
  budget.files < MAX_CARRIED_TREE_FILES &&
  budget.bytes + size <= MAX_CARRIED_TREE_BYTES;

const recordFile = (budget: CopyBudget, size: number): void => {
  budget.files += 1;
  budget.bytes += size;
};

const safeStat = (path: string): NodeFS.Stats | undefined => {
  try {
    return NodeFS.statSync(path);
  } catch {
    return undefined;
  }
};

const safeRealpath = (path: string): string | undefined => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return undefined;
  }
};

const copyFileMode = (source: string, target: string, mode: number): void => {
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true, mode: 0o700 });
  NodeFS.copyFileSync(source, target);
  try {
    NodeFS.chmodSync(target, (mode & 0o111) !== 0 ? 0o700 : 0o600);
  } catch {
    // Non-POSIX filesystems ignore mode bits.
  }
};

/**
 * Copies one named reusable file or folder into a chat's isolated home, following symlinks (e.g.
 * a managed `GEMINI.md` or `skills` link) while guarding against cycles and oversized trees.
 */
export const copyEntry = (source: string, target: string): boolean =>
  copyEntryTree(source, target, newBudget(), new Set(), 0);

const copyEntryTree = (
  source: string,
  target: string,
  budget: CopyBudget,
  seen: Set<string>,
  depth: number,
): boolean => {
  const stat = safeStat(source);
  if (stat === undefined) return false;
  if (stat.isFile()) {
    if (!withinBudget(budget, stat.size)) return false;
    copyFileMode(source, target, stat.mode);
    recordFile(budget, stat.size);
    return true;
  }
  if (!stat.isDirectory() || depth >= MAX_CARRIED_DEPTH) return false;
  const realDir = safeRealpath(source);
  if (realDir === undefined || seen.has(realDir)) return false;
  seen.add(realDir);
  try {
    NodeFS.mkdirSync(target, { recursive: true, mode: 0o700 });
    let entries: ReadonlyArray<string>;
    try {
      entries = NodeFS.readdirSync(source);
    } catch {
      return true;
    }
    for (const name of entries) {
      copyEntryTree(
        NodePath.join(source, name),
        NodePath.join(target, name),
        budget,
        seen,
        depth + 1,
      );
    }
    return true;
  } finally {
    seen.delete(realDir);
  }
};

/** Copies only the named relative files or folders from `from` into `to`. */
export const copyNamedEntries = (
  from: string,
  to: string,
  entries: ReadonlyArray<string>,
): void => {
  const budget = newBudget();
  for (const entry of entries) {
    const parts = entry.split("/");
    copyEntryTree(NodePath.join(from, ...parts), NodePath.join(to, ...parts), budget, new Set(), 0);
  }
};

/**
 * Reads named relative files or folders from `from` into a flat map keyed by POSIX paths under
 * `prefix` (used when staging files into a Windows container home).
 */
export const collectNamedEntries = (
  from: string,
  entries: ReadonlyArray<string>,
  prefix: string,
): Record<string, Buffer> => {
  const collected: Record<string, Buffer> = {};
  const budget = newBudget();
  const walk = (source: string, key: string, seen: Set<string>, depth: number): void => {
    const stat = safeStat(source);
    if (stat === undefined) return;
    if (stat.isFile()) {
      if (!withinBudget(budget, stat.size)) return;
      try {
        collected[key] = NodeFS.readFileSync(source);
        recordFile(budget, stat.size);
      } catch {
        // Unreadable file: skip without failing the rest of the chat's settings.
      }
      return;
    }
    if (!stat.isDirectory() || depth >= MAX_CARRIED_DEPTH) return;
    const realDir = safeRealpath(source);
    if (realDir === undefined || seen.has(realDir)) return;
    seen.add(realDir);
    try {
      let names: ReadonlyArray<string>;
      try {
        names = NodeFS.readdirSync(source);
      } catch {
        return;
      }
      for (const name of names) {
        walk(NodePath.join(source, name), `${key}/${name}`, seen, depth + 1);
      }
    } finally {
      seen.delete(realDir);
    }
  };
  for (const entry of entries) {
    const normalized = entry.replace(/^\/+/u, "");
    walk(NodePath.join(from, ...normalized.split("/")), `${prefix}/${normalized}`, new Set(), 0);
  }
  return collected;
};
