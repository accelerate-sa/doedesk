import type { PrivacySealedListing } from "@t3tools/contracts";

/** What a folder's row says about sealing. Sealed files leave the folder, so its row speaks for them. */
export interface SealedTreeMark {
  /** Files sealed out of this folder, at any depth. */
  readonly count: number;
  /** The folder itself is sealed: a file that arrives in it is sealed too. */
  readonly folder: boolean;
}

const withSlashes = (path: string): string => path.replaceAll("\\", "/").replace(/\/+$/, "");

/** `path` as the file tree writes it from inside `root`, or undefined when it does not lie in it. */
const pathInside = (root: string, path: string): string | undefined => {
  const inside = withSlashes(path);
  return inside.startsWith(`${root}/`) ? inside.slice(root.length + 1) : undefined;
};

/**
 * The folders of a file tree rooted at `cwd` that hold sealed files, by the tree's own paths. A
 * file is never marked: the computer moves a sealed file out of its folder, so a file still
 * listed at that path is another file and is not sealed.
 */
export function sealedTreeMarks(
  listing: PrivacySealedListing | null,
  cwd: string | null,
): ReadonlyMap<string, SealedTreeMark> {
  const marks = new Map<string, { count: number; folder: boolean }>();
  if (listing === null || cwd === null) return marks;
  const root = withSlashes(cwd);
  const markAt = (path: string) => {
    const existing = marks.get(path);
    if (existing !== undefined) return existing;
    const created = { count: 0, folder: false };
    marks.set(path, created);
    return created;
  };
  for (const folder of listing.folders ?? []) {
    const path = pathInside(root, folder.path);
    if (path !== undefined) markAt(path).folder = true;
  }
  for (const document of listing.documents) {
    const path = document.origin === undefined ? undefined : pathInside(root, document.origin);
    if (path === undefined) continue;
    const segments = path.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      markAt(segments.slice(0, depth).join("/")).count += 1;
    }
  }
  return marks;
}
