import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { formatOf } from "../deidentify/index.ts";
import { readSpreadsheet } from "../deidentify/formats/spreadsheet.ts";
import { extensionOf } from "../deidentify/formats/shared.ts";
import { textHandler } from "../deidentify/formats/text.ts";
import { hashOfFile } from "../deidentify/layer.ts";
import { readOfficeTexts } from "../deidentify/preview.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";
import type { Vault } from "../vault.ts";
import {
  ATTACHED_FOLDER,
  baselinePath,
  type CopyEntry,
  type CopyManifest,
  type HeldChange,
  type HeldReason,
  isOfficePackage,
  keepBaseline,
  NOTICE_FILE,
  onDisk,
  readManifest,
  REDACTED_IN_NAME,
  textOf,
  writeManifest,
} from "./copy.ts";
import { holdsStandIn, restoreEdit, segmentsBetween } from "./merge.ts";
import { mergeOfficeEdit, restoreOfficePackage } from "./office.ts";

/**
 * Carries what an agent did in the copy to the real folder: an edited file, a new one, a deleted
 * one, a renamed one. Anything that cannot be carried over exactly, or that the person has to
 * say yes to first, is held with a reason the person is told, and the real folder is left as it
 * was for that file. Nothing is written over a file that changed since the agent got its copy.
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
  approval:
    "Your AI wants to make this change. Nothing in your folder changes until you approve it.",
  interrupted:
    "Your AI's turn stopped before this change reached your folder. Look at it, then apply or discard it.",
  changedUnderneath:
    "This file was changed in your folder after your AI got its copy. Your version is in your folder and the AI's is waiting: keep yours, use the AI's, or save the AI's as a new file beside yours.",
  removedUnderneath:
    "This file was deleted, moved or renamed in your folder after your AI got its copy. You can put the AI's version back in its old place, or discard it.",
  replacedUnderneath:
    "A folder or a link now stands where this file was in your folder. You can save the AI's version as a new file beside it, or discard it.",
  nameTaken:
    "Your folder already has a file with this name, which your AI was not given. You can save the AI's file under a new name beside it, replace your file with it, or discard it.",
  openElsewhere:
    "This file is open in Word, Excel or PowerPoint. Close it there, then apply the change.",
  unwritable:
    "The change could not be written to your folder: the file or folder is read-only, in use, or its drive cannot be reached. Nothing was changed. Try again, or save the AI's version as a new file.",
  document:
    "Your AI made or edited a PDF or a picture. DoeDesk cannot put the real values back into such a file: it shows stand-ins and covered areas where your AI could not see them. Nothing of yours was changed; you can keep the AI's file as a new file in your folder.",
  coveredPicture:
    "Your AI changed a picture in this file that DoeDesk had covered parts of before showing it. What was under the cover cannot be put back into the AI's picture, so your file is unchanged. You can save the AI's version as a new file beside it.",
  removedValues:
    "Your AI rewrote a part of this file from which DoeDesk had removed values, not replaced them with stand-ins. Removed values are kept nowhere, so they cannot be put back into the AI's version, and your file is unchanged. You can save the AI's version as a new file beside it; it shows [REDACTED] where the values were.",
  standInLeft:
    "The AI's file holds a stand-in that DoeDesk has no value for, so it was not put in your folder. You can put it there as it is and correct it yourself.",
  name: "The file's name holds a stand-in or a removed value that cannot be turned back, so it was not put in your folder.",
  notFollowed:
    "Your AI's copy of this file could not be lined up with your file, so its edit was not carried over.",
  movedRedaction:
    "The edit writes a removed value in a new place. A removed value is kept nowhere, so it cannot be put there.",
  linkOut: "Your AI made a link that leads outside its working folder. It was not carried over.",
  outsideFolder:
    "This change would be written through a link that leads outside your folder, so it was not made.",
  manyDeleted:
    "Your AI removed most of the files it was given. They were not deleted from your folder.",
  attached:
    "Your AI edited its copy of a file you attached. The attachment is not a file in your folder, so nothing was changed.",
};

/** The copy is gone, or was never made: nothing is carried anywhere. Written for the person. */
export class CopyMissingError extends Error {
  override readonly name = "CopyMissingError";
}

/** Folders the vendors' programs keep notes of their own in: not the agent's work. */
const CLIENT_OWN = /^\.(?:claude|codex)\//u;

/** More files gone than this, and more than half of them, is not taken for an agent's tidying. */
const MANY_DELETED = 20;

/** What is written into the name of a file that holds the agent's version beside the person's. */
export const SAVED_BESIDE = "AI version";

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

const JOURNAL_FILE = "journal.jsonl";

/** One change on its way into the real folder, written down before the folder is touched. */
interface Intent {
  readonly kind: AppliedChange["kind"] | "saved";
  readonly real: string;
  /** The copy's file the change came from, and what it held when it was carried. */
  readonly copy?: string;
  readonly copyHash?: string;
  readonly from?: string;
  /** The temporary file beside the target, as a path in the real folder. */
  readonly temp?: string;
  /** What the real file holds once the change is in. */
  readonly hash?: string;
}

const noteIntent = (stateDir: string, intent: Intent): void => {
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  NodeFS.appendFileSync(NodePath.join(stateDir, JOURNAL_FILE), `${JSON.stringify(intent)}\n`, {
    mode: 0o600,
  });
};

const readIntents = (stateDir: string): ReadonlyArray<Intent> => {
  let text: string;
  try {
    text = NodeFS.readFileSync(NodePath.join(stateDir, JOURNAL_FILE), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    try {
      return line.trim() === "" ? [] : [JSON.parse(line) as Intent];
    } catch {
      // A line the server stopped in the middle of: its change never reached the folder.
      return [];
    }
  });
};

/**
 * Writes a file of the real folder whole or not at all: under a temporary name beside it, then
 * moved into place. A reader, a sync client or a crash never finds half of it.
 */
const writeReal = (
  options: WriteBackOptions,
  intent: Intent,
  bytes: Buffer | string,
  mode: number,
): void => {
  const path = onDisk(options.realRoot, intent.real);
  const buffer = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const name = `.doedesk-${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  const folder = NodePath.posix.dirname(intent.real);
  const temp = folder === "." ? name : `${folder}/${name}`;
  noteIntent(options.stateDir, { ...intent, temp, hash: hashOfFile(buffer) });
  const pending = onDisk(options.realRoot, temp);
  try {
    const file = NodeFS.openSync(pending, "wx", mode);
    try {
      NodeFS.writeSync(file, buffer);
      NodeFS.fsyncSync(file);
    } finally {
      NodeFS.closeSync(file);
    }
    NodeFS.renameSync(pending, path);
  } catch (cause) {
    NodeFS.rmSync(pending, { force: true });
    throw cause;
  }
};

const isDocument = (path: string): boolean => {
  const handler = formatOf(path);
  return handler !== undefined && handler !== textHandler;
};

const holdsRedaction = (name: string): boolean =>
  name.includes(REDACTED_LABEL) || name.includes(REDACTED_IN_NAME);

/** The entry of a file as it stands in both folders now: the next edit starts from here. */
const stamp = (
  options: WriteBackOptions,
  real: string,
  copy: string,
  realBytes: Buffer,
  copyBytes: Buffer,
  followed = true,
): CopyEntry => {
  const stats = NodeFS.statSync(onDisk(options.realRoot, real));
  const realText = followed ? textOf(realBytes) : undefined;
  const copyText = followed ? textOf(copyBytes) : undefined;
  const segments =
    realText === undefined || copyText === undefined
      ? undefined
      : segmentsBetween(realText, copyText);
  const copyHash = hashOfFile(copyBytes);
  if (followed && isOfficePackage(real)) {
    keepBaseline(options.stateDir, onDisk(options.copyRoot, copy), copyHash);
  }
  return {
    real,
    copy,
    kind: "file",
    realHash: hashOfFile(realBytes),
    realSize: stats.size,
    realMtimeMs: stats.mtimeMs,
    copyHash,
    ...(segments === undefined ? {} : { segments }),
  };
};

const readOrUndefined = (path: string): Buffer | undefined => {
  try {
    return NodeFS.readFileSync(path);
  } catch {
    return undefined;
  }
};

/**
 * Finishes what a write-back that was stopped left behind. A change whose file reached its place
 * is recorded as carried; one that did not is found again by the next write-back, and its
 * temporary file is removed. Returns what turned out to have been carried.
 */
export const recoverWriteBack = (options: WriteBackOptions): ReadonlyArray<AppliedChange> => {
  const intents = readIntents(options.stateDir);
  const journal = NodePath.join(options.stateDir, JOURNAL_FILE);
  if (intents.length === 0) {
    NodeFS.rmSync(journal, { force: true });
    return [];
  }
  const manifest = readManifest(options.stateDir);
  const entries = new Map((manifest?.entries ?? []).map((entry) => [entry.real, entry]));
  const applied: Array<AppliedChange> = [];
  for (const intent of intents) {
    if (intent.temp !== undefined) {
      NodeFS.rmSync(onDisk(options.realRoot, intent.temp), { force: true });
    }
    const realFile = onDisk(options.realRoot, intent.real);
    if (intent.kind === "deleted") {
      if (NodeFS.existsSync(realFile)) continue;
      entries.delete(intent.real);
      applied.push({ kind: "deleted", real: intent.real });
      continue;
    }
    const realBytes = readOrUndefined(realFile);
    if (realBytes === undefined) continue;
    if (intent.kind === "saved") {
      if (hashOfFile(realBytes) === intent.hash)
        applied.push({ kind: "created", real: intent.real });
      continue;
    }
    if (intent.copy === undefined) continue;
    const copyBytes = readOrUndefined(onDisk(options.copyRoot, intent.copy));
    if (intent.kind === "renamed") {
      if (intent.from === undefined || NodeFS.existsSync(onDisk(options.realRoot, intent.from))) {
        continue;
      }
      entries.delete(intent.from);
    } else if (hashOfFile(realBytes) !== intent.hash) {
      continue;
    }
    // A copy the agent went on changing is still its edit: the entry keeps the hash that was
    // carried, and the next write-back finds the rest.
    const same = copyBytes !== undefined && hashOfFile(copyBytes) === intent.copyHash;
    const entry = stamp(options, intent.real, intent.copy, realBytes, copyBytes ?? realBytes, same);
    entries.set(intent.real, {
      ...entry,
      ...(intent.copyHash === undefined ? {} : { copyHash: intent.copyHash }),
    });
    applied.push({
      kind: intent.kind,
      real: intent.real,
      ...(intent.from === undefined ? {} : { from: intent.from }),
    });
  }
  if (manifest !== undefined) {
    writeManifest(options.stateDir, { ...manifest, entries: [...entries.values()] });
  }
  NodeFS.rmSync(journal, { force: true });
  return applied;
};

/** Reasons that only say the person has not answered yet. They wait until the person does. */
const WAITING: ReadonlySet<HeldReason> = new Set(["approval", "interrupted"]);

interface Pass {
  /** Set when nothing is carried without the person's word: why each change waits. */
  readonly hold?: "approval" | "interrupted" | undefined;
  /** Changes the person settled, by their path in the copy: these are carried. */
  readonly chosen: ReadonlySet<string>;
  /** Held changes the person said to carry out as the agent left them, by id. */
  readonly force: ReadonlySet<string>;
  /** Looks at one file of the copy only, changes nothing, and keeps what would be written. */
  readonly dry?: { readonly copy: string; content?: Buffer | string };
}

type RealState =
  | { readonly kind: "missing" }
  | { readonly kind: "file"; readonly bytes: Buffer; readonly hash: string; readonly mode: number }
  /** A folder, a link or anything else that is not a file of its own. A link is never followed. */
  | { readonly kind: "other" }
  /** A file that cannot be read now: on Windows, one another program holds open for itself. */
  | { readonly kind: "inUse" };

const carry = async (options: WriteBackOptions, pass: Pass): Promise<WriteBackReport> => {
  const { copyRoot, realRoot, vault } = options;
  const dry = pass.dry;
  if (dry === undefined) recoverWriteBack(options);
  const manifest = readManifest(options.stateDir);
  if (manifest === undefined) return { applied: [], held: [] };
  const masked = manifest.mode === "masked";
  const unmask = (text: string): string => (masked ? vault.unmask(text) : text);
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
  const waited = new Map(
    (manifest.held ?? []).flatMap((change) =>
      WAITING.has(change.reason) ? [[change.copy, change.reason] as const] : [],
    ),
  );
  let realBase: string | undefined;
  try {
    realBase = NodeFS.realpathSync(realRoot);
  } catch {
    // The person's folder cannot be reached: a drive that is away. Everything waits.
    realBase = undefined;
  }

  const record = (
    kind: HeldChange["kind"],
    copy: string,
    reason: HeldReason,
    detail: {
      readonly real?: string | undefined;
      readonly from?: string | undefined;
      readonly appliable?: boolean;
      readonly savable?: boolean;
      readonly where?: string | undefined;
    },
  ): void => {
    held.push({
      id: heldId(copy, reason),
      kind,
      copy,
      reason,
      appliable: detail.appliable === true,
      savable: detail.savable === true,
      ...(detail.real === undefined ? {} : { real: detail.real }),
      ...(detail.from === undefined ? {} : { from: detail.from }),
      ...(detail.where === undefined ? {} : { where: detail.where }),
    });
  };
  /** Holds a change, unless the person said to carry this one out: then `false`, and it goes on. */
  const hold = (
    kind: HeldChange["kind"],
    copy: string,
    reason: HeldReason,
    detail: Parameters<typeof record>[3],
  ): boolean => {
    if (detail.appliable === true && pass.force.has(heldId(copy, reason))) return false;
    record(kind, copy, reason, detail);
    return true;
  };
  /** The reason a change waits for the person's word, when it does. */
  const waits = (copy: string): "approval" | "interrupted" | undefined => {
    if (pass.chosen.has(copy)) return undefined;
    return pass.hold ?? (waited.get(copy) as "approval" | "interrupted" | undefined);
  };

  const stateOf = (real: string): RealState => {
    const path = onDisk(realRoot, real);
    const stats = NodeFS.lstatSync(path, { throwIfNoEntry: false });
    if (stats === undefined) return { kind: "missing" };
    if (!stats.isFile()) return { kind: "other" };
    let bytes: Buffer;
    try {
      bytes = NodeFS.readFileSync(path);
    } catch {
      return { kind: "inUse" };
    }
    return { kind: "file", bytes, hash: hashOfFile(bytes), mode: stats.mode & 0o777 };
  };
  /**
   * Why nothing may be written at a path of the real folder: it would land outside the folder,
   * through a link that stands where one of its folders was, or the folder cannot be reached.
   */
  const barred = (real: string): "outsideFolder" | "unwritable" | undefined => {
    if (realBase === undefined) return "unwritable";
    let folder = NodePath.dirname(onDisk(realRoot, real));
    for (;;) {
      try {
        const resolved = NodeFS.realpathSync(folder);
        const relative = NodePath.relative(realBase, resolved);
        const inside = !relative.startsWith("..") && !NodePath.isAbsolute(relative);
        return inside ? undefined : "outsideFolder";
      } catch {
        const up = NodePath.dirname(folder);
        if (up === folder) return "unwritable";
        folder = up;
      }
    }
  };
  /** True while Word, Excel or PowerPoint has the file open: each leaves a small file beside it. */
  const openInOffice = (real: string): boolean => {
    if (!isOfficePackage(real)) return false;
    const path = onDisk(realRoot, real);
    const name = NodePath.basename(path);
    return [name, name.slice(1), name.slice(2)].some((rest) =>
      NodeFS.existsSync(NodePath.join(NodePath.dirname(path), `~$${rest}`)),
    );
  };
  const readOnly = (real: string): boolean => {
    try {
      NodeFS.accessSync(onDisk(realRoot, real), NodeFS.constants.W_OK);
      return false;
    } catch {
      return true;
    }
  };
  /** Carries one change out. A failure holds the change: the folder is as it was for that file. */
  const attempt = (
    kind: HeldChange["kind"],
    copy: string,
    detail: Parameters<typeof record>[3],
    run: () => void,
  ): boolean => {
    try {
      run();
      return true;
    } catch {
      record(kind, copy, "unwritable", { ...detail, appliable: true });
      return false;
    }
  };

  /** The real path of a path the agent made: known folders as they are, new names turned back. */
  const realPathOf = (copy: string, asWritten: boolean): string | undefined => {
    const parts = copy.split("/");
    let known = "";
    let real = "";
    for (const [index, part] of parts.entries()) {
      const prefix = known === "" ? part : `${known}/${part}`;
      const entry = index < parts.length - 1 ? byCopy.get(prefix) : undefined;
      if (entry !== undefined && entry.kind === "folder" && !entry.real.startsWith(":")) {
        real = entry.real;
      } else {
        const name = unmask(part);
        if (!asWritten && (holdsStandIn(name) || holdsRedaction(name))) return undefined;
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
      // Without its hash the copy's file was discarded and waits to be made again.
      entry.copyHash !== undefined &&
      !present.has(entry.copy),
  );
  const renamedFrom = new Set<string>();
  const mirrored = manifest.entries.filter(
    (entry) => entry.kind === "file" && entry.withheld === undefined && entry.attached !== true,
  ).length;
  // A copy without its note was emptied, by the agent or by a person tidying the disk: what is
  // missing from it is no one's considered deletion.
  const manyGone =
    gone.length > 0 &&
    ((gone.length > MANY_DELETED && gone.length * 2 > mirrored) ||
      !NodeFS.existsSync(NodePath.join(copyRoot, NOTICE_FILE)));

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
    if (dry !== undefined && file.copy !== dry.copy) continue;
    const copyFile = onDisk(copyRoot, file.copy);
    const entry = byCopy.get(file.copy);
    if (file.link) {
      if (entry?.kind !== "link") record("link", file.copy, "linkOut", {});
      continue;
    }
    const bytes = NodeFS.readFileSync(copyFile);
    const copyHash = hashOfFile(bytes);
    if (entry !== undefined && entry.kind === "file") {
      if (entry.copyHash === copyHash) continue;
      if (entry.attached === true) {
        record("edited", file.copy, "attached", { savable: true });
        continue;
      }
      const real = entry.real;
      const office = isOfficePackage(real);
      const bar = barred(real);
      if (bar !== undefined) {
        record("edited", file.copy, bar, { real, appliable: bar === "unwritable" });
        continue;
      }
      const now = stateOf(real);
      if (now.kind === "other") {
        conflicts.add(real);
        record("edited", file.copy, "replacedUnderneath", { real, savable: true });
        continue;
      }
      if (now.kind === "inUse") {
        record("edited", file.copy, "unwritable", { real, savable: true, appliable: true });
        continue;
      }
      // True once the person chose the agent's version over a file of theirs that changed or
      // is gone: all of it is the agent's writing then.
      let whole = false;
      if (now.kind === "missing") {
        conflicts.add(real);
        if (hold("edited", file.copy, "removedUnderneath", { real, appliable: true })) continue;
        whole = true;
      } else if (now.hash !== entry.realHash) {
        conflicts.add(real);
        const text = !isDocument(real) || entry.segments !== undefined;
        if (
          hold("edited", file.copy, "changedUnderneath", { real, appliable: text, savable: true })
        ) {
          continue;
        }
        whole = true;
      }
      let content: Buffer | string;
      if (office) {
        if (whole) {
          const restored = masked ? await restoreOfficePackage(bytes, vault) : bytes;
          if (
            restored === undefined &&
            hold("edited", file.copy, "standInLeft", { real, appliable: true })
          ) {
            continue;
          }
          content = restored ?? bytes;
        } else {
          const baseline =
            entry.copyHash === undefined
              ? undefined
              : readOrUndefined(baselinePath(options.stateDir, entry.copyHash));
          if (baseline === undefined || now.kind !== "file") {
            record("edited", file.copy, "notFollowed", { real, savable: true });
            continue;
          }
          const merged = await mergeOfficeEdit({
            path: real,
            real: now.bytes,
            baseline,
            edited: bytes,
            vault,
            restoreStandIns: masked,
          });
          if (!merged.ok) {
            record("edited", file.copy, merged.reason, {
              real,
              savable: true,
              where: merged.where,
            });
            continue;
          }
          if (merged.unchanged) {
            // The same file written another way: there is nothing to carry.
            if (dry === undefined)
              entries.set(real, {
                ...stamp(options, real, entry.copy, now.bytes, bytes),
                scan: entry.scan,
              });
            continue;
          }
          content = merged.bytes;
        }
      } else if (isDocument(real) && entry.segments === undefined) {
        if (!whole) {
          record("edited", file.copy, "document", { real, savable: true });
          continue;
        }
        content = bytes;
      } else {
        const edited = textOf(bytes);
        if (edited === undefined) {
          record("edited", file.copy, "notFollowed", { real, savable: true });
          continue;
        }
        if (whole) {
          // A redacted value in it would take the place of the value the real file has.
          if (edited.includes(REDACTED_LABEL)) {
            record("edited", file.copy, "movedRedaction", { real, savable: true });
            continue;
          }
          content = unmask(edited);
        } else {
          const realText = now.kind === "file" ? textOf(now.bytes) : undefined;
          if (realText === undefined || entry.segments === undefined) {
            record("edited", file.copy, "notFollowed", { real, savable: true });
            continue;
          }
          const restored = restoreEdit(realText, entry.segments, edited, unmask);
          if (!restored.ok) {
            record("edited", file.copy, "movedRedaction", { real, savable: true });
            continue;
          }
          content = restored.text;
        }
      }
      if (dry !== undefined) {
        dry.content = content;
        continue;
      }
      const detail = { real, savable: true };
      const waiting = waits(file.copy);
      if (waiting !== undefined) {
        record("edited", file.copy, waiting, { ...detail, appliable: true });
        continue;
      }
      if (now.kind === "file") {
        if (
          openInOffice(real) &&
          hold("edited", file.copy, "openElsewhere", { ...detail, appliable: true })
        ) {
          continue;
        }
        if (readOnly(real)) {
          record("edited", file.copy, "unwritable", { ...detail, appliable: true });
          continue;
        }
      }
      const mode = now.kind === "file" ? now.mode : 0o644;
      const written = typeof content === "string" ? Buffer.from(content) : content;
      const carried = attempt("edited", file.copy, detail, () =>
        writeReal(options, { kind: "edited", real, copy: file.copy, copyHash }, written, mode),
      );
      if (!carried) continue;
      entries.set(real, { ...stamp(options, real, entry.copy, written, bytes), scan: entry.scan });
      conflicts.delete(real);
      applied.push({ kind: "edited", real });
      continue;
    }
    // A file the copy did not have: moved from one it had, or new.
    if (CLIENT_OWN.test(file.copy)) continue;
    // What the agent writes beside the attachments belongs to no folder of the person's.
    const copyPath = file.copy.startsWith(`${ATTACHED_FOLDER}/`)
      ? file.copy.slice(ATTACHED_FOLDER.length + 1)
      : file.copy;
    let real = realPathOf(copyPath, false);
    if (real === undefined) {
      if (hold("created", file.copy, "name", { appliable: true })) continue;
      real = realPathOf(copyPath, true) ?? copyPath;
    }
    const bar = barred(real);
    if (bar !== undefined) {
      record("created", file.copy, bar, { real, appliable: bar === "unwritable" });
      continue;
    }
    const realFile = onDisk(realRoot, real);
    const now = stateOf(real);
    const moved = gone.find(
      (candidate) => candidate.copyHash === copyHash && !renamedFrom.has(candidate.real),
    );
    const from = moved === undefined ? undefined : stateOf(moved.real);
    if (moved !== undefined && from?.kind === "inUse") {
      // The rename waits with its file: neither a second file is written nor the first deleted.
      renamedFrom.add(moved.real);
      record("renamed", file.copy, "unwritable", { real, from: moved.real, appliable: true });
      continue;
    }
    if (moved !== undefined && from?.kind === "file" && from.hash === moved.realHash) {
      renamedFrom.add(moved.real);
      const detail = { real, from: moved.real };
      const fromFile = onDisk(realRoot, moved.real);
      // On a disk that takes `A` and `a` for one name, a change of case finds its own file.
      const itself =
        now.kind !== "missing" &&
        realFile.toLowerCase() === fromFile.toLowerCase() &&
        NodeFS.statSync(realFile).ino === NodeFS.statSync(fromFile).ino &&
        NodeFS.statSync(realFile).dev === NodeFS.statSync(fromFile).dev;
      if (now.kind !== "missing" && !itself) {
        record("renamed", file.copy, "nameTaken", detail);
        continue;
      }
      if (dry !== undefined) continue;
      const waiting = waits(file.copy);
      if (waiting !== undefined) {
        record("renamed", file.copy, waiting, { ...detail, appliable: true });
        continue;
      }
      if (
        openInOffice(moved.real) &&
        hold("renamed", file.copy, "openElsewhere", { ...detail, appliable: true })
      ) {
        continue;
      }
      const carried = attempt("renamed", file.copy, detail, () => {
        NodeFS.mkdirSync(NodePath.dirname(realFile), { recursive: true });
        noteIntent(options.stateDir, { kind: "renamed", ...detail, copy: file.copy, copyHash });
        NodeFS.renameSync(fromFile, realFile);
      });
      if (!carried) continue;
      entries.delete(moved.real);
      entries.set(real, {
        ...stamp(options, real, file.copy, from.bytes, bytes),
        scan: moved.scan,
      });
      noteFolders(file.copy, real);
      applied.push({ kind: "renamed", ...detail });
      continue;
    }
    // The person's own file of that name, which the agent was not given, is replaced only on
    // their word.
    if (
      now.kind !== "missing" &&
      hold("created", file.copy, "nameTaken", {
        real,
        appliable: now.kind === "file",
        savable: true,
      })
    ) {
      continue;
    }
    const text = textOf(bytes);
    const mode = NodeFS.statSync(copyFile).mode & 0o777;
    let content: Buffer;
    if (text === undefined || isDocument(file.copy)) {
      // A new Office file is carried over with the stand-ins in its text turned back. In a
      // redacted chat there is nothing to turn back, and any other new file goes as it is.
      const restored =
        masked && isOfficePackage(file.copy)
          ? await restoreOfficePackage(bytes, vault)
          : !masked || !isDocument(file.copy)
            ? bytes
            : undefined;
      // A new PDF or picture may show stand-ins nothing can turn back: the person is told.
      const reason = isOfficePackage(file.copy) ? "standInLeft" : "document";
      if (restored === undefined && hold("created", file.copy, reason, { real, appliable: true })) {
        continue;
      }
      content = restored ?? bytes;
    } else {
      // In a redacted chat a label the agent wrote is only a word: there is nothing behind it.
      content = Buffer.from(unmask(text));
    }
    if (dry !== undefined) {
      dry.content = content;
      continue;
    }
    const detail = { real, savable: true };
    const waiting = waits(file.copy);
    if (waiting !== undefined) {
      record("created", file.copy, waiting, { ...detail, appliable: true });
      continue;
    }
    const carried = attempt("created", file.copy, detail, () =>
      writeReal(options, { kind: "created", real, copy: file.copy, copyHash }, content, mode),
    );
    if (!carried) continue;
    entries.set(real, stamp(options, real, file.copy, content, bytes));
    noteFolders(file.copy, real);
    conflicts.delete(real);
    applied.push({ kind: "created", real });
  }

  for (const entry of gone) {
    if (renamedFrom.has(entry.real)) continue;
    if (dry !== undefined) continue;
    const detail = { real: entry.real };
    const bar = barred(entry.real);
    if (bar !== undefined) {
      record("deleted", entry.copy, bar, { ...detail, appliable: bar === "unwritable" });
      continue;
    }
    const now = stateOf(entry.real);
    if (now.kind === "missing") {
      entries.delete(entry.real);
      continue;
    }
    if (now.kind === "inUse") {
      record("deleted", entry.copy, "unwritable", { ...detail, appliable: true });
      continue;
    }
    if (now.kind === "other" || now.hash !== entry.realHash) {
      conflicts.add(entry.real);
      // Never appliable: deleting a file the person has since changed needs their own hand.
      record("deleted", entry.copy, "changedUnderneath", detail);
      continue;
    }
    if (manyGone && hold("deleted", entry.copy, "manyDeleted", { ...detail, appliable: true })) {
      continue;
    }
    const waiting = waits(entry.copy);
    if (waiting !== undefined) {
      record("deleted", entry.copy, waiting, { ...detail, appliable: true });
      continue;
    }
    if (
      openInOffice(entry.real) &&
      hold("deleted", entry.copy, "openElsewhere", { ...detail, appliable: true })
    ) {
      continue;
    }
    const carried = attempt("deleted", entry.copy, detail, () => {
      noteIntent(options.stateDir, { kind: "deleted", real: entry.real });
      NodeFS.rmSync(onDisk(realRoot, entry.real));
    });
    if (!carried) continue;
    entries.delete(entry.real);
    conflicts.delete(entry.real);
    applied.push({ kind: "deleted", real: entry.real });
  }

  if (dry === undefined) {
    writeManifest(options.stateDir, {
      ...manifest,
      entries: [...entries.values()],
      conflicts: [...conflicts],
      held,
    });
    NodeFS.rmSync(NodePath.join(options.stateDir, JOURNAL_FILE), { force: true });
  }
  return { applied, held };
};

/**
 * Carries the agent's work to the real folder, and keeps the list of what was held. With `hold`
 * nothing is carried: every change waits for the person, for the reason given. A change that
 * waited before goes on waiting until the person settles it, whatever is said here.
 */
export const writeBack = (
  options: WriteBackOptions,
  hold?: "approval" | "interrupted",
): Promise<WriteBackReport> => carry(options, { hold, chosen: new Set(), force: new Set() });

/** What is held now, as of the last writing back. */
export const heldChanges = (stateDir: string): ReadonlyArray<HeldChange> =>
  readManifest(stateDir)?.held ?? [];

export type HeldResolution =
  /** Carry it out as the agent left it. Only for a change that is `appliable`. */
  | "apply"
  /** Throw the agent's version away: the copy goes back to what the real folder has. */
  | "discard"
  /** Keep both: the agent's version becomes a new file beside the person's. Only where `savable`. */
  | "saveAsNew";

/** The agent's version as far as it can be given real values: what a file saved beside holds. */
const bestEffort = async (
  manifest: CopyManifest,
  path: string,
  bytes: Buffer,
  vault: Vault,
): Promise<Buffer> => {
  if (manifest.mode !== "masked") return bytes;
  if (isOfficePackage(path)) return (await restoreOfficePackage(bytes, vault)) ?? bytes;
  const text = isDocument(path) && extensionOf(path) !== ".csv" ? undefined : textOf(bytes);
  return text === undefined ? bytes : Buffer.from(vault.unmask(text));
};

/** A name beside `real` that no file has: `contract (AI version).docx`, then `(AI version 2)`. */
const nameBeside = (realRoot: string, real: string): string => {
  const extension = extensionOf(real);
  const stem = extension === "" ? real : real.slice(0, real.length - extension.length);
  for (let count = 1; ; count += 1) {
    const mark = count === 1 ? SAVED_BESIDE : `${SAVED_BESIDE} ${count}`;
    const candidate = `${stem} (${mark})${extension}`;
    if (NodeFS.lstatSync(onDisk(realRoot, candidate), { throwIfNoEntry: false }) === undefined) {
      return candidate;
    }
  }
};

/**
 * Settles held changes as the person said. `apply` carries them out; `discard` removes the
 * agent's version from the copy, and the next sync puts the real file's copy back; `saveAsNew`
 * writes the agent's version as a new file beside the person's and then does the same. Returns
 * what was carried and what is still held.
 */
export const resolveHeld = async (
  options: WriteBackOptions,
  ids: ReadonlyArray<string>,
  resolution: HeldResolution,
): Promise<WriteBackReport> => {
  recoverWriteBack(options);
  const manifest = readManifest(options.stateDir);
  if (manifest === undefined) return { applied: [], held: [] };
  const chosen = (manifest.held ?? []).filter((change) => ids.includes(change.id));
  if (resolution === "apply") {
    const appliable = chosen.filter((change) => change.appliable);
    return carry(options, {
      chosen: new Set(appliable.map((change) => change.copy)),
      force: new Set(appliable.map((change) => change.id)),
    });
  }
  const applied: Array<AppliedChange> = [];
  const settled = new Set<string>();
  const byCopy = new Map(manifest.entries.map((entry) => [entry.copy, entry]));
  const entries = new Map(manifest.entries.map((entry) => [entry.real, entry]));
  for (const change of chosen) {
    const copyFile = onDisk(options.copyRoot, change.copy);
    const entry = byCopy.get(change.copy);
    if (resolution === "saveAsNew") {
      if (!change.savable) continue;
      const bytes = readOrUndefined(copyFile);
      if (bytes === undefined) continue;
      // An attachment lies in no folder of the person's: its copy is saved at the folder's top,
      // under the name the person gave the file.
      const written = NodePath.posix.basename(change.copy);
      const beside =
        change.real ??
        Object.entries(manifest.names).find(([, inCopy]) => inCopy === written)?.[0] ??
        written;
      const real = nameBeside(options.realRoot, beside);
      const content = await bestEffort(manifest, beside, bytes, options.vault);
      try {
        writeReal(options, { kind: "saved", real }, content, 0o644);
      } catch {
        // Still held, for the reason it was: the person may try again.
        continue;
      }
      applied.push({ kind: "created", real });
    }
    settled.add(change.id);
    if (change.kind === "renamed" && change.from !== undefined) {
      // The file goes back under the name the person's own has.
      const original = entries.get(change.from);
      if (original !== undefined && NodeFS.existsSync(copyFile)) {
        const back = onDisk(options.copyRoot, original.copy);
        NodeFS.mkdirSync(NodePath.dirname(back), { recursive: true });
        NodeFS.renameSync(copyFile, back);
      }
      continue;
    }
    NodeFS.rmSync(copyFile, { force: true });
    // Without its hash the entry is no longer "the agent's edit": the next sync remakes the file.
    if (entry !== undefined && entry.kind === "file") {
      const { copyHash: _copyHash, realSize: _realSize, ...rest } = entry;
      entries.set(entry.real, rest);
    }
  }
  const held = (manifest.held ?? []).filter((change) => !settled.has(change.id));
  writeManifest(options.stateDir, {
    ...manifest,
    entries: [...entries.values()],
    conflicts: manifest.conflicts.filter(
      (real) => !chosen.some((change) => settled.has(change.id) && change.real === real),
    ),
    held,
  });
  NodeFS.rmSync(NodePath.join(options.stateDir, JOURNAL_FILE), { force: true });
  return { applied, held };
};

/** A held change as the person reads it: their file as it is, and as it would be. */
export interface HeldPreview {
  /** The file in the person's folder as text. Null when there is none, or it is not text. */
  readonly before: string | null;
  /**
   * What the change would leave there, with real values. Null for a deletion, and for a file
   * that cannot be shown as text.
   */
  readonly after: string | null;
  /** True when either text was cut short. */
  readonly truncated: boolean;
}

const MAX_PREVIEW = 200_000;

/** A file as the text a person reads in it. Undefined for a picture, a PDF, anything unread. */
const readableText = async (path: string, bytes: Buffer): Promise<string | undefined> => {
  try {
    if (extensionOf(path) === ".xlsx") {
      return (await readSpreadsheet({ path, bytes }))
        .map((sheet) => [sheet.name, ...sheet.rows.map((row) => row.cells.join("\t"))].join("\n"))
        .join("\n\n");
    }
    if (isOfficePackage(path)) {
      const shown = new Set([
        "body",
        "slide",
        "notes",
        "header",
        "footer",
        "footnotes",
        "endnotes",
      ]);
      return (await readOfficeTexts({ path, bytes }))
        .filter((part) => shown.has(part.role) && !part.name.includes("!"))
        .map((part) => part.text.trim())
        .filter((text) => text !== "")
        .join("\n\n");
    }
  } catch {
    return undefined;
  }
  return isDocument(path) && extensionOf(path) !== ".csv" ? undefined : textOf(bytes);
};

/** What a held change would do, for showing the person before they decide. */
export const previewHeld = async (
  options: WriteBackOptions,
  id: string,
): Promise<HeldPreview | undefined> => {
  const manifest = readManifest(options.stateDir);
  const change = manifest?.held?.find((candidate) => candidate.id === id);
  if (manifest === undefined || change === undefined) return undefined;
  let truncated = false;
  const cut = (text: string | undefined): string | null => {
    if (text === undefined) return null;
    if (text.length <= MAX_PREVIEW) return text;
    truncated = true;
    return text.slice(0, MAX_PREVIEW);
  };
  const name = change.real ?? change.copy;
  const realPath = change.kind === "renamed" ? change.from : change.real;
  const realBytes =
    realPath === undefined ? undefined : readOrUndefined(onDisk(options.realRoot, realPath));
  const before = realBytes === undefined ? undefined : await readableText(name, realBytes);
  if (change.kind === "deleted" || change.kind === "link") {
    return { before: cut(before), after: null, truncated };
  }
  const dry: NonNullable<Pass["dry"]> = { copy: change.copy };
  await carry(options, { chosen: new Set([change.copy]), force: new Set([change.id]), dry });
  const copyBytes = readOrUndefined(onDisk(options.copyRoot, change.copy));
  // A change that cannot be carried as it is: the agent's version, as far as it can be read.
  const written =
    dry.content ??
    (copyBytes === undefined
      ? undefined
      : await bestEffort(manifest, name, copyBytes, options.vault));
  const after =
    written === undefined
      ? undefined
      : await readableText(name, typeof written === "string" ? Buffer.from(written) : written);
  return { before: cut(before), after: cut(after), truncated };
};
