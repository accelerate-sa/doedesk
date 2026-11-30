/**
 * What the three Linux cells share: the static bubblewrap and socat DoeDesk carries, `PATH` as the
 * app gives it to a vendor's program, and two ways to take the sandbox away for item 5.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { linuxSandbox, type LinuxSandbox } from "../../src/copy/confined.ts";
import { REPO } from "./shared.ts";

/**
 * The carried programs: named by `DOEDESK_LINUX_SANDBOX_PATH`, or as `native/linux-sandbox/build.sh`
 * left them in a checkout. The machine under test has neither installed.
 */
export const carriedPrograms = (): string => {
  const folder =
    process.env.DOEDESK_LINUX_SANDBOX_PATH ?? NodePath.join(REPO, "native/linux-sandbox/out/x64");
  if (!NodeFS.existsSync(NodePath.join(folder, "bwrap"))) {
    throw new Error(
      `No carried bubblewrap in ${folder}. Build it: native/linux-sandbox/build.sh ${folder}`,
    );
  }
  return folder;
};

/** What the server finds on this computer, exactly as `ToolConfinement` asks. */
export const sandboxHere = (): LinuxSandbox => {
  const found = linuxSandbox(process.env, carriedPrograms());
  if ("missing" in found) throw new Error(found.missing);
  return found;
};

/** `PATH` with every folder that holds a `bwrap` taken out: a computer with none at all. */
export const pathWithoutBubblewrap = (): string =>
  (process.env.PATH ?? "")
    .split(NodePath.delimiter)
    .filter((folder) => folder !== "" && !NodeFS.existsSync(NodePath.join(folder, "bwrap")))
    .join(NodePath.delimiter);

/**
 * A script that starts `program` with `PATH` set, so a cell can hand a vendor's program the
 * environment the app gives it without changing the suite's own.
 */
export const withPath = (folder: string, name: string, program: string, path: string): string => {
  const wrapper = NodePath.join(folder, name);
  NodeFS.writeFileSync(
    wrapper,
    `#!/bin/sh\nPATH='${path.replaceAll("'", "'\\''")}' exec '${program}' "$@"\n`,
    { mode: 0o755 },
  );
  return wrapper;
};

/**
 * A script that starts `program` where the system forbids new user namespaces, as stock Ubuntu
 * 24.04 does by AppArmor: bubblewrap's own `--disable-userns`, so no sandbox can be made inside.
 * Everything else of the computer stays as it was.
 */
export const withoutNamespaces = (folder: string, name: string, program: string): string => {
  const bwrap = NodePath.join(carriedPrograms(), "bwrap");
  const wrapper = NodePath.join(folder, name);
  NodeFS.writeFileSync(
    wrapper,
    `#!/bin/sh\nexec '${bwrap}' --unshare-user --disable-userns --dev-bind / / -- '${program}' "$@"\n`,
    { mode: 0o755 },
  );
  return wrapper;
};
