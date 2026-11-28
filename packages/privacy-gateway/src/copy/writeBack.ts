import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { formatOf } from "../deidentify/index.ts";
import { textHandler } from "../deidentify/formats/text.ts";
import { hashOfFile } from "../deidentify/layer.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";
import type { Vault } from "../vault.ts";
import {
  ATTACHED_FOLDER,
  type CopyEntry,
  type CopyManifest,
  type HeldChange,
  type HeldReason,
  NOTICE_FILE,
  onDisk,
  readManifest,
  REDACTED_IN_NAME,
  textOf,
  writeManifest,
} from "./copy.ts";
import { holdsStandIn, restoreEdit, segmentsBetween } from "./merge.ts";
import { isOfficePackage, restoreOfficePackage } from "./office.ts";
import { windowsCopyName, windowsFileSystem } from "./windowsFiles.ts";

/**
 * Carries what an agent did in the copy to the real folder: an edited text file, a new one, a
 * deleted one, a renamed one. Anything that cannot be carried over exactly is held, with a
 * reason the person is told, and the real folder is left as it was for that file.
 */

export interface AppliedChange {
  readonly kind: "edited" | "created" | "deleted" | "renamed";
  /** Path in the real folder. */
  readonly real: string;
  /** For a rename, the path it had. */
  readonly from?: string;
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

/** Each reason a change is held, in a sentence for the person. Clients word their own from the reason. */
export const HELD_SENTENCES: Readonly<Record<HeldReason, string>> = {
  changedUnderneath:
    "The file was changed in your folder after your AI got its copy. Both versions are kept: yours is in your folder, the AI's is waiting.",
  document:
    "Your AI edited a Word, Excel, PowerPoint, PDF or picture file. An edit inside such a file cannot be carried to your folder yet, so your file is unchanged.",
  newDocument:
    "Your AI made a file that is not text and holds stand-ins that could not be turned back, so it was not put in your folder.",
  name: "The file's name holds a stand-in or a redacted value that cannot be turned back, so it was not put in your folder.",
  notFollowed:
    "The AI's copy of this file could not be lined up with your file, so its edit was not carried to your folder.",
  movedRedaction:
    "The edit writes a redacted value in a new place. A redacted value is kept nowhere, so it cannot be put there.",
  linkOut: "Your AI made a link that leads outside its working folder. It was not carried over.",
  manyDeleted:
    "Your AI removed most of the files it was given. They were not deleted from your folder.",
  attached:
    "Your AI edited its copy of a file you attached. The attachment is not a file in your folder, so there is nothing to change.",
};

/** The copy is gone, or was never made: nothing is carried anywhere. Written for the person. */
export class CopyMissingError extends Error {
  override readonly name = "CopyMissingError";
}

/** Folders the vendors' programs keep notes of their own in: not the agent's work. */
const CLIENT_OWN = /^\.(?:claude|codex)\//u;

/** More files gone than this, and more than half of them, is not taken for an agent's tidying. */
const MANY_DELETED = 20;

const heldId = (copy: string, reason: HeldReason): string =>
  NodeCrypto.createHash("sha256").update(`${reason}\u0000${copy}`).digest("hex").slice(0, 16);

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
  if (!windowsFileSystem) {
    NodeFS.writeFileSync(pending, bytes, mode === undefined ? {} : { mode });
    NodeFS.renameSync(pending, path);
    return;
  }
  const temp = NodeFS.openSync(pending, "wx");
  let replaced = false;
  try {
    try {
      NodeFS.writeFileSync(temp, bytes);
    } finally {
      NodeFS.closeSync(temp);
    }
    NodeFS.renameSync(pending, path);
    replaced = true;
  } finally {
    if (!replaced) NodeFS.unlinkSync(pending);
  }
};

const pathKey = (path: string): string => (windowsFileSystem ? path.toUpperCase() : path);

const blockedOnWindows = (cause: unknown): boolean =>
  windowsFileSystem &&
  ["EACCES", "EPERM", "EBUSY"].includes((cause as NodeJS.ErrnoException | undefined)?.code ?? "");

const readReal = (path: string): Buffer | undefined => {
  try {
    return NodeFS.readFileSync(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
};

const canChange = (path: string): boolean => {
  if (!windowsFileSystem) return true;
  try {
    return (NodeFS.statSync(path).mode & 0o200) !== 0;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return true;
    if (blockedOnWindows(cause)) return false;
    throw cause;
  }
};

const isDocument = (path: string): boolean => {
  const handler = formatOf(path);
  return handler !== undefined && handler !== textHandler;
};

const holdsRedaction = (name: string): boolean =>
  name.includes(REDACTED_LABEL) || name.includes(REDACTED_IN_NAME);

interface Pass {
  /** Held changes the person said to carry out as the agent left them, by id. */
  readonly force: ReadonlySet<string>;
}

const carry = async (options: WriteBackOptions, pass: Pass): Promise<WriteBackReport> => {
  const { copyRoot, realRoot, vault } = options;
  const manifest = readManifest(options.stateDir);
  if (manifest === undefined) return { applied: [], held: [] };
  const unmask = (text: string): string => vault.unmask(text);
  const applied: Array<AppliedChange> = [];
  const held: Array<HeldChange> = [];
  const conflicts = new Set(manifest.conflicts);
  const byCopy = new Map(manifest.entries.map((entry) => [pathKey(entry.copy), entry]));
  const entries = new Map(manifest.entries.map((entry) => [entry.real, entry]));
  if (!NodeFS.existsSync(copyRoot)) {
    throw new CopyMissingError(
      "The de-identified copy is not where it was, so nothing was carried to the real folder.",
    );
  }
  const inCopy = listCopy(copyRoot);
  const present = new Set(inCopy.map((file) => pathKey(file.copy)));

  /** Holds a change, unless the person said to carry this one out: then `false`, and it goes on. */
  const hold = (
    kind: HeldChange["kind"],
    copy: string,
    reason: HeldReason,
    real?: string,
  ): boolean => {
    const id = heldId(copy, reason);
    const appliable = reason === "changedUnderneath" || reason === "manyDeleted";
    if (appliable && pass.force.has(id)) return false;
    held.push({ id, kind, copy, reason, appliable, ...(real === undefined ? {} : { real }) });
    return true;
  };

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
      const entry = index < parts.length - 1 ? byCopy.get(pathKey(prefix)) : undefined;
      if (entry !== undefined && entry.kind === "folder" && !entry.real.startsWith(":")) {
        real = entry.real;
      } else {
        const name = manifest.mode === "masked" ? unmask(part) : part;
        if (
          holdsStandIn(name) ||
          holdsRedaction(name) ||
          (windowsFileSystem && windowsCopyName(name) !== name)
        )
          return undefined;
        real = real === "" ? name : `${real}/${name}`;
      }
      known = prefix;
    }
    return real;
  };

  const gone = manifest.entries.filter(
    (entry) =>
      entry.kind === "file" &&
      entry.withheld === undefined &&
      entry.attached !== true &&
      !present.has(pathKey(entry.copy)),
  );
  const renamedFrom = new Map<string, CopyEntry>();
  const mirrored = manifest.entries.filter(
    (entry) => entry.kind === "file" && entry.withheld === undefined && entry.attached !== true,
  ).length;
  const manyGone = gone.length > MANY_DELETED && gone.length * 2 > mirrored;

  /** Folders the agent made on the way to a new file, so the next sync knows them. */
  const noteFolders = (copy: string, real: string): void => {
    const copyParts = copy.split("/");
    const realParts = real.split("/");
    for (let depth = 1; depth < copyParts.length; depth += 1) {
      const copyFolder = copyParts.slice(0, depth).join("/");
      const realFolder = realParts.slice(0, depth).join("/");
      if (!byCopy.has(pathKey(copyFolder)) && !entries.has(realFolder)) {
        entries.set(realFolder, { real: realFolder, copy: copyFolder, kind: "folder" });
      }
    }
  };

  const applyFile = (
    kind: HeldChange["kind"],
    copy: string,
    real: string,
    op: () => void,
  ): boolean => {
    try {
      op();
      return true;
    } catch (cause) {
      if (!blockedOnWindows(cause)) throw cause;
      hold(kind, copy, "notFollowed", real);
      return false;
    }
  };

  for (const file of inCopy) {
    const copyFile = onDisk(copyRoot, file.copy);
    const entry = byCopy.get(pathKey(file.copy));
    if (file.link) {
      if (entry?.kind !== "link") hold("link", file.copy, "linkOut");
      continue;
    }
    const bytes = NodeFS.readFileSync(copyFile);
    const copyHash = hashOfFile(bytes);
    if (entry !== undefined && entry.kind === "file") {
      if (entry.copyHash === copyHash) continue;
      if (entry.attached === true) {
        hold("edited", file.copy, "attached");
        continue;
      }
      const realFile = onDisk(realRoot, entry.real);
      let realBytes: Buffer | undefined;
      if (!canChange(realFile)) {
        hold("edited", file.copy, "notFollowed", entry.real);
        continue;
      }
      if (
        !applyFile("edited", file.copy, entry.real, () => {
          realBytes = readReal(realFile);
        })
      )
        continue;
      const changed = realBytes === undefined || hashOfFile(realBytes) !== entry.realHash;
      if (changed) {
        conflicts.add(entry.real);
        if (hold("edited", file.copy, "changedUnderneath", entry.real)) continue;
      }
      const edited = textOf(bytes);
      if (isDocument(entry.real) && entry.segments === undefined) {
        hold("edited", file.copy, "document", entry.real);
        continue;
      }
      if (edited === undefined) {
        hold("edited", file.copy, "notFollowed", entry.real);
        continue;
      }
      let text: string;
      if (changed) {
        // The person chose the agent's version over theirs: all of it is the agent's writing,
        // and a redacted value in it would take the place of the value the real file has.
        if (edited.includes(REDACTED_LABEL)) {
          hold("edited", file.copy, "movedRedaction", entry.real);
          continue;
        }
        text = manifest.mode === "masked" ? unmask(edited) : edited;
      } else {
        const real = realBytes === undefined ? undefined : textOf(realBytes);
        if (real === undefined || entry.segments === undefined) {
          hold("edited", file.copy, "notFollowed", entry.real);
          continue;
        }
        const restored = restoreEdit(real, entry.segments, edited, unmask);
        if (!restored.ok) {
          hold("edited", file.copy, "movedRedaction", entry.real);
          continue;
        }
        text = restored.text;
      }
      const mode = NodeFS.existsSync(realFile) ? NodeFS.statSync(realFile).mode & 0o777 : 0o644;
      if (!applyFile("edited", file.copy, entry.real, () => writeReal(realFile, text, mode)))
        continue;
      entries.set(entry.real, stamped(entry.real, entry.copy, Buffer.from(text), bytes));
      conflicts.delete(entry.real);
      applied.push({ kind: "edited", real: entry.real });
      continue;
    }
    // A file the copy did not have: moved from one it had, or new.
    if (CLIENT_OWN.test(file.copy)) continue;
    // What the agent writes beside the attachments belongs to no folder of the person's.
    const copyPath = file.copy.startsWith(`${ATTACHED_FOLDER}/`)
      ? file.copy.slice(ATTACHED_FOLDER.length + 1)
      : file.copy;
    const real = realPathOf(copyPath);
    if (real === undefined) {
      hold("created", file.copy, "name");
      continue;
    }
    const realFile = onDisk(realRoot, real);
    if (NodeFS.existsSync(realFile)) {
      hold("created", file.copy, "changedUnderneath", real);
      continue;
    }
    const moved = gone.find(
      (candidate) => candidate.copyHash === copyHash && !renamedFrom.has(candidate.real),
    );
    if (moved !== undefined) {
      const from = onDisk(realRoot, moved.real);
      const move = () => {
        const original = readReal(from);
        if (original === undefined || hashOfFile(original) !== moved.realHash) return false;
        if (!canChange(from)) {
          hold("created", file.copy, "notFollowed", real);
          return true;
        }
        NodeFS.mkdirSync(NodePath.dirname(realFile), { recursive: true });
        NodeFS.renameSync(from, realFile);
        renamedFrom.set(moved.real, moved);
        entries.delete(moved.real);
        entries.set(real, stamped(real, file.copy, original, bytes));
        noteFolders(file.copy, real);
        applied.push({ kind: "renamed", real, from: moved.real });
        return true;
      };
      let handled = false;
      if (
        !applyFile("created", file.copy, real, () => {
          handled = move();
        }) ||
        handled
      ) {
        renamedFrom.set(moved.real, moved);
        continue;
      }
    }
    const text = textOf(bytes);
    const mode = NodeFS.statSync(copyFile).mode & 0o777;
    if (text === undefined || isDocument(file.copy)) {
      // A new Office file is carried over with the stand-ins in its text turned back. In a
      // redacted chat there is nothing to turn back, and any other new file goes as it is.
      const restored =
        manifest.mode === "masked" && isOfficePackage(file.copy)
          ? await restoreOfficePackage(bytes, vault)
          : manifest.mode === "redacted" || !isDocument(file.copy)
            ? bytes
            : undefined;
      if (restored === undefined) {
        hold("created", file.copy, "newDocument", real);
        continue;
      }
      if (!applyFile("created", file.copy, real, () => writeReal(realFile, restored, mode)))
        continue;
      entries.set(real, stamped(real, file.copy, restored, bytes));
      noteFolders(file.copy, real);
      applied.push({ kind: "created", real });
      continue;
    }
    // In a redacted chat a label the agent wrote is only a word: there is nothing behind it.
    const written = manifest.mode === "masked" ? unmask(text) : text;
    if (!applyFile("created", file.copy, real, () => writeReal(realFile, written, mode))) continue;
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
    let realBytes: Buffer | undefined;
    if (!canChange(realFile)) {
      hold("deleted", entry.copy, "notFollowed", entry.real);
      continue;
    }
    if (
      !applyFile("deleted", entry.copy, entry.real, () => {
        realBytes = readReal(realFile);
      })
    )
      continue;
    if (realBytes === undefined || hashOfFile(realBytes) !== entry.realHash) {
      conflicts.add(entry.real);
      // Never appliable: deleting a file the person has since changed needs their own hand.
      held.push({
        id: heldId(entry.copy, "changedUnderneath"),
        kind: "deleted",
        copy: entry.copy,
        real: entry.real,
        reason: "changedUnderneath",
        appliable: false,
      });
      continue;
    }
    if (manyGone && hold("deleted", entry.copy, "manyDeleted", entry.real)) continue;
    if (
      !applyFile("deleted", entry.copy, entry.real, () => {
        if (windowsFileSystem) NodeFS.unlinkSync(realFile);
        else NodeFS.rmSync(realFile);
      })
    )
      continue;
    entries.delete(entry.real);
    conflicts.delete(entry.real);
    applied.push({ kind: "deleted", real: entry.real });
  }

  writeManifest(options.stateDir, {
    ...manifest,
    entries: [...entries.values()],
    conflicts: [...conflicts],
    held,
  });
  return { applied, held };
};

/** Carries the agent's work to the real folder, and keeps the list of what was held. */
export const writeBack = (options: WriteBackOptions): Promise<WriteBackReport> =>
  carry(options, { force: new Set() });

/** What is held now, as of the last writing back. */
export const heldChanges = (stateDir: string): ReadonlyArray<HeldChange> =>
  readManifest(stateDir)?.held ?? [];

export type HeldResolution =
  /** Carry it out as the agent left it. Only for a change that is `appliable`. */
  | "apply"
  /** Throw the agent's version away: the copy goes back to what the real folder has. */
  | "discard";

const forget = (manifest: CopyManifest, stateDir: string, ids: ReadonlySet<string>): void =>
  writeManifest(stateDir, {
    ...manifest,
    held: (manifest.held ?? []).filter((change) => !ids.has(change.id)),
  });

/**
 * Settles held changes as the person said. `discard` removes the agent's version from the copy;
 * the next sync puts the real file's copy back. Returns what is still held.
 */
export const resolveHeld = async (
  options: WriteBackOptions,
  ids: ReadonlyArray<string>,
  resolution: HeldResolution,
): Promise<WriteBackReport> => {
  const manifest = readManifest(options.stateDir);
  if (manifest === undefined) return { applied: [], held: [] };
  const chosen = (manifest.held ?? []).filter((change) => ids.includes(change.id));
  if (resolution === "apply") {
    return carry(options, {
      force: new Set(chosen.filter((change) => change.appliable).map((change) => change.id)),
    });
  }
  const byCopy = new Map(manifest.entries.map((entry) => [pathKey(entry.copy), entry]));
  const entries = new Map(manifest.entries.map((entry) => [entry.real, entry]));
  for (const change of chosen) {
    const entry = byCopy.get(pathKey(change.copy));
    NodeFS.rmSync(onDisk(options.copyRoot, change.copy), { force: true });
    // Without its hash the entry is no longer "the agent's edit": the next sync remakes the file.
    if (entry !== undefined && entry.kind === "file") {
      const { copyHash: _copyHash, realSize: _realSize, ...rest } = entry;
      entries.set(entry.real, rest);
    }
  }
  const settled = new Set(chosen.map((change) => change.id));
  forget(
    {
      ...manifest,
      entries: [...entries.values()],
      conflicts: manifest.conflicts.filter(
        (real) => !chosen.some((change) => change.real === real),
      ),
    },
    options.stateDir,
    settled,
  );
  return { applied: [], held: heldChanges(options.stateDir) };
};
