import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { contextWith } from "../deidentify/testkit.ts";
import type { LayoutReader } from "../redaction/redactImage.ts";
import { type CopyMode, NOTICE_FILE, readManifest, syncCopy } from "./copy.ts";
import { type HeldResolution, resolveHeld, writeBack } from "./writeBack.ts";

export const NAME = "Marta Kowalczyk";
export const PHONE = "+48 601 234 567";
export const STAND_IN = /DOE_(?:PERSON|PHONE)_[A-HJ-NP-Z2-9]{5}/gu;

/** A real folder, a place for its copy and one for the manifest, removed with the test. */
export const world = (
  mode: CopyMode = "masked",
  names: ReadonlyArray<string> = [NAME],
  extra: {
    /** The folder of another world: a second chat on the same real folder. */
    readonly root?: string;
    readonly reader?: LayoutReader;
    /** Values the person redacted in this chat: removed, in a masked copy too. */
    readonly redacted?: ReadonlyArray<string>;
  } = {},
) => {
  const root =
    extra.root ?? NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "copy-")));
  const real = NodePath.join(root, "real");
  // A second chat on the same folder has a copy and a manifest of its own.
  const own = extra.root === undefined ? "" : `-${NodeFS.readdirSync(root).length}`;
  const copy = NodePath.join(root, `copy${own}`);
  const stateDir = NodePath.join(root, `state${own}`);
  NodeFS.mkdirSync(real, { recursive: true });
  const context = contextWith(names, extra.reader);
  // The whole folder is what the person added, unless a test adds less.
  const removed = extra.redacted;
  const options = {
    realRoot: real,
    copyRoot: copy,
    stateDir,
    mode,
    context,
    selection: [""],
    ...(removed === undefined
      ? {}
      : { redacted: { key: removed.join("|"), has: (value: string) => removed.includes(value) } }),
  };
  const back = { realRoot: real, copyRoot: copy, stateDir, vault: context.pseudonymizer.vault };
  const put = (path: string, content: string | Buffer) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(real, path)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(real, path), content);
  };
  const tree = (folder = copy, prefix = ""): Array<string> =>
    NodeFS.readdirSync(folder, { withFileTypes: true })
      .flatMap((entry) =>
        entry.isDirectory()
          ? tree(NodePath.join(folder, entry.name), `${prefix}${entry.name}/`)
          : [`${prefix}${entry.name}`],
      )
      // The note is in every copy: a test looks at the files beside it.
      .filter((path) => path !== NOTICE_FILE)
      .toSorted();
  return {
    root,
    real,
    copy,
    options,
    /** What a write-back is given. */
    backOptions: back,
    put,
    tree,
    vault: context.pseudonymizer.vault,
    sync: () => syncCopy(options),
    back: (hold?: "approval" | "interrupted") => writeBack(back, hold),
    settle: (ids: ReadonlyArray<string>, resolution: HeldResolution) =>
      resolveHeld(back, ids, resolution),
    /** What the agent does: writes a file of the copy. */
    edit: (path: string, content: string | Buffer) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(copy, path)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(copy, path), content);
    },
    inReal: (path: string) => NodeFS.readFileSync(NodePath.join(real, path), "utf8"),
    inCopy: (path: string) => NodeFS.readFileSync(NodePath.join(copy, path), "utf8"),
    bytesInReal: (path: string) => NodeFS.readFileSync(NodePath.join(real, path)),
    bytesInCopy: (path: string) => NodeFS.readFileSync(NodePath.join(copy, path)),
    /** The copy's path of a real path. */
    copyOf: (path: string) =>
      readManifest(stateDir)?.entries.find((entry) => entry.real === path)?.copy ?? "",
    [Symbol.dispose]: () => {
      // A test may leave a folder it made read-only.
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
};
