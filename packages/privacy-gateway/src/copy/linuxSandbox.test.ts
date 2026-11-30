import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { linuxSandbox } from "./confined.ts";
import { claudeCopySession } from "./confinement.ts";
import { confinedCommand } from "./sandbox.ts";
import { makeMaskingCore } from "../core.ts";
import { patternDetector } from "../detect.ts";
import { Pseudonymizer } from "../pseudonymizer.ts";
import { Vault } from "../vault.ts";

const made: Array<string> = [];
const folderWithBwrap = (): string => {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "doedesk-bwrap-"));
  made.push(folder);
  NodeFS.writeFileSync(NodePath.join(folder, "bwrap"), "#!/bin/sh\n", { mode: 0o755 });
  return folder;
};
afterEach(() => {
  for (const folder of made.splice(0)) NodeFS.rmSync(folder, { recursive: true, force: true });
});

describe("the sandbox on Linux", () => {
  it("uses the bubblewrap the app carries, ahead of the system's, so nothing is installed", () => {
    const carried = folderWithBwrap();
    const system = folderWithBwrap();
    const found = linuxSandbox({ PATH: system }, carried, () => true);
    expect(found).toMatchObject({ bubblewrap: NodePath.join(carried, "bwrap") });
    if ("missing" in found) throw new Error(found.missing);
    // Claude Code and Codex look bubblewrap up on PATH: the carried folder comes first.
    expect(found.path("/usr/bin:/bin")).toBe(`${carried}:/usr/bin:/bin`);
  });

  it("falls back to the system's bubblewrap where only that one may make a sandbox", () => {
    const carried = folderWithBwrap();
    const system = folderWithBwrap();
    const systemBwrap = NodePath.join(system, "bwrap");
    const found = linuxSandbox({ PATH: system }, carried, (bwrap) => bwrap === systemBwrap);
    expect(found).toMatchObject({ bubblewrap: systemBwrap });
    if ("missing" in found) throw new Error(found.missing);
    // The system's wins on PATH; the carried socat is still found behind it.
    expect(found.path(system)).toBe(`${system}:${carried}`);
  });

  it("says the install lacks it when there is no bubblewrap at all", () => {
    const empty = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "doedesk-empty-"));
    made.push(empty);
    const found = linuxSandbox({ PATH: empty }, empty, () => true);
    // A computer that has one in /usr/bin passes on its own; this one is judged by its answer.
    if (!("missing" in found)) return;
    expect(found).toEqual({
      reason: "sandboxMissing",
      missing: expect.stringContaining("Install DoeDesk again"),
    });
  });

  it("says the system forbids it when no bubblewrap may make a sandbox", () => {
    const carried = folderWithBwrap();
    expect(linuxSandbox({ PATH: "" }, carried, () => false)).toEqual({
      reason: "sandboxBlocked",
      missing: expect.stringContaining("does not allow the protection"),
    });
  });

  it("opens the carried programs to reading in Claude Code's sandbox, which runs socat inside", () => {
    const core = makeMaskingCore({
      pseudonymizer: new Pseudonymizer(new Vault(), patternDetector),
    });
    const place = {
      work: "/var/tmp/doedesk-1000/a1/work",
      temp: "/var/tmp/doedesk-1000/a1/t",
      real: NodePath.join(NodeOS.homedir(), "case"),
    };
    const session = claudeCopySession(core, place, {
      platform: "linux",
      sandboxPrograms: "/opt/DoeDesk/resources/linux-sandbox",
    });
    expect(session.settings.sandbox.enabled).toBe(true);
    expect(session.settings.sandbox.filesystem.allowRead).toEqual([
      place.work,
      place.temp,
      "/opt/DoeDesk/resources/linux-sandbox",
    ]);
  });
});

describe("a one-file program in the Linux sandbox", () => {
  it("is mounted at a path of its own, so the folders on the way to it show no names", () => {
    const place = {
      work: "/var/tmp/doedesk-1000/a1/work",
      temp: "/var/tmp/doedesk-1000/a1/t",
      real: NodePath.join(NodeOS.homedir(), "case"),
    };
    const program = NodePath.join(
      NodeOS.homedir(),
      ".doedesk/tools/antigravity-acp/1.5.20/antigravity",
    );
    const started = confinedCommand(
      { name: "antigravity", standalone: true },
      {
        place,
        home: "/var/tmp/doedesk-1000/a1/h",
        programFolders: [],
        programFiles: [program],
        tunnel: { socket: "/var/tmp/doedesk-1000/a1/s/tunnel" },
      },
      { command: program, args: ["acp"] },
      {
        platform: "linux",
        home: NodeOS.homedir(),
        bubblewrap: "/opt/DoeDesk/resources/linux-sandbox/bwrap",
        node: "/opt/DoeDesk/doedesk",
      },
    );
    const inside = "/run/doedesk-programs/0/antigravity";
    const bind = started.args.indexOf(program);
    expect(started.args.slice(bind - 1, bind + 2)).toEqual(["--ro-bind", program, inside]);
    expect(started.args.slice(-2)).toEqual([inside, "acp"]);
    // Nothing under the home folder is a mount point inside: its names stay out of sight.
    const mounted = started.args.flatMap((arg, at) =>
      arg === "--bind" || arg === "--ro-bind" ? [started.args[at + 2]] : [],
    );
    expect(mounted.some((path) => path?.startsWith(NodeOS.homedir()))).toBe(false);
  });
});
