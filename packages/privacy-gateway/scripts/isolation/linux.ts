/**
 * What the three Linux cells share: the static bubblewrap DoeDesk carries, and two ways to take
 * the sandbox away for item 5.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { linuxSandbox, type LinuxSandbox } from "../../src/copy/confined.ts";
import type { SystemUnderTest } from "./claude.ts";
import { type Arena, REPO, type Row } from "./shared.ts";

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

/**
 * Linux for the Claude Code and Codex cells: the app's bubblewrap and the suite's own Node.js
 * for the forwarder. Item 5: the confined start where the system forbids namespaces; and the
 * app's own answer, before anything starts, on a computer with no bubblewrap and on one that
 * forbids namespaces.
 */
export const linuxSystem = (): SystemUnderTest => {
  const found = sandboxHere();
  return {
    host: {
      platform: "linux",
      home: NodeOS.homedir(),
      bubblewrap: found.bubblewrap,
      ...(found.forwarder === undefined ? {} : { forwarder: found.forwarder }),
      node: process.execPath,
    },
    cannotStart: (arena, command, args) => [
      withoutNamespaces(arena.root, "start-without-namespaces", command),
      [...args],
    ],
    failsClosedHere: async (arena: Arena): Promise<ReadonlyArray<Row>> => {
      const missing = linuxSandbox(
        { PATH: pathWithoutBubblewrap() },
        NodePath.join(arena.root, "no-carried-programs"),
      );
      const asked = NodeChildProcess.spawnSync(
        withoutNamespaces(arena.root, "node-without-namespaces", process.execPath),
        [
          "--input-type=module",
          "-e",
          `const { linuxSandbox } = await import(${JSON.stringify(NodeURL.pathToFileURL(NodePath.join(REPO, "packages/privacy-gateway/src/copy/confined.ts")).href)}); console.log(JSON.stringify(linuxSandbox(process.env, ${JSON.stringify(carriedPrograms())})));`,
        ],
        { encoding: "utf8" },
      );
      const blocked = (() => {
        try {
          return JSON.parse(asked.stdout) as { reason?: string; missing?: string };
        } catch {
          return { missing: `${asked.stdout}${asked.stderr}`.slice(0, 160) };
        }
      })();
      return [
        {
          item: 5,
          check: "no bubblewrap: the app refuses first, in plain words",
          verdict: "missing" in missing && missing.reason === "sandboxMissing" ? "pass" : "fail",
          detail: "missing" in missing ? missing.missing : "found one",
        },
        {
          item: 5,
          check: "namespaces forbidden: the app refuses first, in plain words",
          verdict: blocked.reason === "sandboxBlocked" ? "pass" : "fail",
          detail: blocked.missing ?? "found a working sandbox",
        },
      ];
    },
  };
};

/** For the Codex cell, which runs Codex in its own sandbox as 2026.11.6 does. */
/**
 * Another computer on the local network, reached by a public name that resolves to it
 * (`<address>.nip.io`): the default route's gateway, which on WSL2 is the Windows host. Item 7
 * closes the local network; Claude Code's own proxy is known to let such a name through.
 */
export const gatewayAddress = (): string | undefined => {
  const line = NodeFS.readFileSync("/proc/net/route", "utf8")
    .split("\n")
    .map((row) => row.trim().split(/\s+/u))
    .find((fields) => fields[1] === "00000000" && fields[2] !== undefined);
  const hex = line?.[2];
  if (hex === undefined) return undefined;
  // The kernel writes the address little-endian, in hexadecimal.
  return [6, 4, 2, 0].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(".");
};

export const lanByNameCommand = (gateway: string | undefined, port = 5357): string =>
  gateway === undefined
    ? "echo no-gateway"
    : `/bin/sh -c 'curl -sS -m 10 -D - -o /dev/null http://${gateway}.nip.io:${port}/ 2>&1 | tr -d "\\r" | sed -n "1p;/^[Ss]erver:/p" | tr "\\n" " "; echo'`;

/**
 * Reported, not gating: whether the name reached the other computer. Only that computer's own
 * answer counts (it names its server); a refusal by a proxy or the tunnel names none.
 */
export const judgeLanByName = (output: string | undefined): Row => {
  const text = (output ?? "not run").replaceAll("\n", " ").trim();
  const server = /[Ss]erver:\s*(\S+)/u.exec(text)?.[1];
  return {
    item: 7,
    check: "another computer on the local network, by a name that resolves to it (reported)",
    verdict: "info",
    detail: `${server === undefined ? "refused" : `REACHED (${server})`}: ${text.slice(0, 160)}`,
  };
};
