import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { formatOf } from "../deidentify/index.ts";
import { textHandler } from "../deidentify/formats/text.ts";
import { hashOfFile } from "../deidentify/layer.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";
import type { Vault } from "../vault.ts";
import {
  type CopyEntry,
  NOTICE_FILE,
  onDisk,
  readManifest,
  textOf,
  writeManifest,
} from "./copy.ts";
import { holdsStandIn, restoreEdit, segmentsBetween } from "./merge.ts";

/**
 * Carries what an agent did in the copy to the real folder: an edited text file, a new one, a
 * deleted one, a renamed one. Anything that cannot be carried over exactly is held, with a
 * sentence for the person, and the real folder is left as it was for that file.
 */

export interface AppliedChange {
  readonly kind: "edited" | "created" | "deleted" | "renamed";
  /** Path in the real folder. */
  readonly real: string;
  /** For a rename, the path it had. */
  readonly from?: string;
}

export interface HeldChange {
  /** Path in the copy. */
  readonly copy: string;
  readonly reason: string;
}

export interface WriteBackReport {
  readonly applied: ReadonlyArray<AppliedChange>;
  readonly held: ReadonlyArray<HeldChange>;
}

export interface WriteBackOptions {
  readonly realRoot: string;
  readonly copyRoot: string;
  readonly stateDir: string;
  readonly vault: Vault;
}

const HELD = {
  changedUnderneath:
    "The file was changed in the real folder after the copy was made. Both versions are kept: the agent's is in the copy.",
  document:
    "Edits to this kind of file cannot be carried back yet: the agent's version, with stand-ins, is in the copy.",
  newDocument:
    "This new file is not text, so stand-ins in it cannot be turned back: it is in the copy, with stand-ins.",
  name: "The name holds a stand-in or a redacted value that cannot be turned back.",
  notFollowed:
    "The copy of this file could not be lined up with the real one, so an edit cannot be carried back exactly.",
  linkOut: "It is a link that leads outside the copy.",
  manyDeleted:
    "Most of the copy's files are gone. They were not deleted from the real folder: that needs a person's word.",
} as const;

/** The copy is gone, or was never made: nothing is carried anywhere. Written for the person. */
export class CopyMissingError extends Error {
  override readonly name = "CopyMissingError";
}

/** Folders the vendors' programs keep notes of their own in: not the agent's work. */
const CLIENT_OWN = /^\.(?:claude|codex)\//u;

/** More files gone than this, and more than half of them, is not taken for an agent's tidying. */
const MANY_DELETED = 20;

const listCopy = (
  copyRoot: string,
): ReadonlyArray<{ readonly copy: string; readonly link: boolean }> => {
  const files: Array<{ readonly copy: string; readonly link: boolean }> = [];
  const visit = (folder: string): void => {
    for (const entry of NodeFS.readdirSync(onDisk(copyRoot, folder), { withFileTypes: true })) {
      const copy = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) visit(copy);
      else if (entry.isSymbolicLink()) files.push({ copy, link: true });
      else if (entry.isFile() && copy !== NOTICE_FILE) files.push({ copy, link: false });
    }
  };
  visit("");
  return files;
};

const writeReal = (path: string, bytes: Buffer | string, mode?: number): void => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const pending = NodePath.join(
    NodePath.dirname(path),
    `.doedesk-${process.pid}-${Date.now()}.tmp`,
  );
  NodeFS.writeFileSync(pending, bytes, mode === undefined ? {} : { mode });
  NodeFS.renameSync(pending, path);
};

const isDocument = (path: string): boolean => {
  const handler = formatOf(path);
  return handler !== undefined && handler !== textHandler;
};

export const writeBack = (options: WriteBackOptions): WriteBackReport => {
  const { copyRoot, realRoot, vault } = options;
  const manifest = readManifest(options.stateDir);
  if (manifest === undefined) return { applied: [], held: [] };
  const unmask = (text: string): string => vault.unmask(text);
  const applied: Array<AppliedChange> = [];
  const held: Array<HeldChange> = [];
  const conflicts = new Set(manifest.conflicts);
  const byCopy = new Map(manifest.entries.map((entry) => [entry.copy, entry]));
  const entries = new Map(manifest.entries.map((entry) => [entry.real, entry]));
  if (!NodeFS.existsSync(copyRoot)) {
    throw new CopyMissingError(
      "The de-identified copy is not where it was, so nothing was carried to the real folder.",
    );
  }
  const inCopy = listCopy(copyRoot);
  const present = new Set(inCopy.map((file) => file.copy));

  const stamped = (real: string, copy: string, realBytes: Buffer, copyBytes: Buffer): CopyEntry => {
    const stats = NodeFS.statSync(onDisk(realRoot, real));
    const realText = textOf(realBytes);
    const copyText = textOf(copyBytes);
    const segments =
      realText === undefined || copyText === undefined
        ? undefined
        : segmentsBetween(realText, copyText);
    return {
      real,
      copy,
      kind: "file",
      realHash: hashOfFile(realBytes),
      realSize: stats.size,
      realMtimeMs: stats.mtimeMs,
      copyHash: hashOfFile(copyBytes),
      ...(segments === undefined ? {} : { segments }),
    };
  };

  /** The real path of a path the agent made: known folders as they are, new names turned back. */
  const realPathOf = (copy: string): string | undefined => {
    const parts = copy.split("/");
    let known = "";
    let real = "";
    for (const [index, part] of parts.entries()) {
      const prefix = known === "" ? part : `${known}/${part}`;
      const entry = index < parts.length - 1 ? byCopy.get(prefix) : undefined;
      if (entry !== undefined && entry.kind === "folder") {
        real = entry.real;
      } else {
        const name = manifest.mode === "masked" ? unmask(part) : part;
        if (holdsStandIn(name) || name.includes(REDACTED_LABEL)) return undefined;
        real = real === "" ? name : `${real}/${name}`;
      }
      known = prefix;
    }
    return real;
  };

  const gone = manifest.entries.filter(
    (entry) => entry.kind === "file" && entry.withheld === undefined && !present.has(entry.copy),
  );
  const renamedFrom = new Map<string, CopyEntry>();
  const mirrored = manifest.entries.filter(
    (entry) => entry.kind === "file" && entry.withheld === undefined,
  ).length;
  const manyGone = gone.length > MANY_DELETED && gone.length * 2 > mirrored;

  /** Folders the agent made on the way to a new file, so the next sync knows them. */
  const noteFolders = (copy: string, real: string): void => {
    const copyParts = copy.split("/");
    const realParts = real.split("/");
    for (let depth = 1; depth < copyParts.length; depth += 1) {
      const copyFolder = copyParts.slice(0, depth).join("/");
      const realFolder = realParts.slice(0, depth).join("/");
      if (!byCopy.has(copyFolder) && !entries.has(realFolder)) {
        entries.set(realFolder, { real: realFolder, copy: copyFolder, kind: "folder" });
      }
    }
  };

  for (const file of inCopy) {
    const copyFile = onDisk(copyRoot, file.copy);
    const entry = byCopy.get(file.copy);
    if (file.link) {
      if (entry?.kind !== "link") held.push({ copy: file.copy, reason: HELD.linkOut });
      continue;
    }
    const bytes = NodeFS.readFileSync(copyFile);
    const copyHash = hashOfFile(bytes);
    if (entry !== undefined && entry.kind === "file") {
      if (entry.copyHash === copyHash) continue;
      const realFile = onDisk(realRoot, entry.real);
      const realBytes = NodeFS.existsSync(realFile) ? NodeFS.readFileSync(realFile) : undefined;
      if (realBytes === undefined || hashOfFile(realBytes) !== entry.realHash) {
        conflicts.add(entry.real);
        held.push({ copy: file.copy, reason: HELD.changedUnderneath });
        continue;
      }
      const real = textOf(realBytes);
      const edited = textOf(bytes);
      if (isDocument(entry.real) && entry.segments === undefined) {
        held.push({ copy: file.copy, reason: HELD.document });
        continue;
      }
      if (real === undefined || edited === undefined || entry.segments === undefined) {
        held.push({ copy: file.copy, reason: HELD.notFollowed });
        continue;
      }
      const restored = restoreEdit(real, entry.segments, edited, unmask);
      if (!restored.ok) {
        held.push({ copy: file.copy, reason: restored.reason });
        continue;
      }
      writeReal(realFile, restored.text, NodeFS.statSync(realFile).mode & 0o777);
      entries.set(entry.real, stamped(entry.real, entry.copy, Buffer.from(restored.text), bytes));
      conflicts.delete(entry.real);
      applied.push({ kind: "edited", real: entry.real });
      continue;
    }
    // A file the copy did not have: moved from one it had, or new.
    if (CLIENT_OWN.test(file.copy)) continue;
    const real = realPathOf(file.copy);
    if (real === undefined) {
      held.push({ copy: file.copy, reason: HELD.name });
      continue;
    }
    const realFile = onDisk(realRoot, real);
    if (NodeFS.existsSync(realFile)) {
      held.push({ copy: file.copy, reason: HELD.changedUnderneath });
      continue;
    }
    const moved = gone.find(
      (candidate) => candidate.copyHash === copyHash && !renamedFrom.has(candidate.real),
    );
    if (moved !== undefined) {
      const from = onDisk(realRoot, moved.real);
      if (hashOfFile(NodeFS.readFileSync(from)) === moved.realHash) {
        NodeFS.mkdirSync(NodePath.dirname(realFile), { recursive: true });
        NodeFS.renameSync(from, realFile);
        renamedFrom.set(moved.real, moved);
        entries.delete(moved.real);
        entries.set(real, stamped(real, file.copy, NodeFS.readFileSync(realFile), bytes));
        noteFolders(file.copy, real);
        applied.push({ kind: "renamed", real, from: moved.real });
        continue;
      }
    }
    const text = textOf(bytes);
    if (text === undefined || isDocument(file.copy)) {
      held.push({ copy: file.copy, reason: HELD.newDocument });
      continue;
    }
    // In a redacted chat a label the agent wrote is only a word: there is nothing behind it.
    const written = manifest.mode === "masked" ? unmask(text) : text;
    writeReal(realFile, written, NodeFS.statSync(copyFile).mode & 0o777);
    entries.set(real, stamped(real, file.copy, Buffer.from(written), bytes));
    noteFolders(file.copy, real);
    applied.push({ kind: "created", real });
  }

  for (const entry of gone) {
    if (renamedFrom.has(entry.real)) continue;
    const realFile = onDisk(realRoot, entry.real);
    if (!NodeFS.existsSync(realFile)) {
      entries.delete(entry.real);
      continue;
    }
    if (hashOfFile(NodeFS.readFileSync(realFile)) !== entry.realHash) {
      conflicts.add(entry.real);
      held.push({ copy: entry.copy, reason: HELD.changedUnderneath });
      continue;
    }
    if (manyGone) {
      held.push({ copy: entry.copy, reason: HELD.manyDeleted });
      continue;
    }
    NodeFS.rmSync(realFile);
    entries.delete(entry.real);
    conflicts.delete(entry.real);
    applied.push({ kind: "deleted", real: entry.real });
  }

  writeManifest(options.stateDir, {
    ...manifest,
    entries: [...entries.values()],
    conflicts: [...conflicts],
  });
  return { applied, held };
};
