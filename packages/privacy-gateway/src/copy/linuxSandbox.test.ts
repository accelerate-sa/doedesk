import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { linuxSandbox } from "./confined.ts";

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
    NodeFS.writeFileSync(NodePath.join(carried, "doedesk-forwarder"), "#!/bin/sh\n", {
      mode: 0o755,
    });
    const system = folderWithBwrap();
    const found = linuxSandbox({ PATH: system }, carried, () => true);
    expect(found).toMatchObject({
      bubblewrap: NodePath.join(carried, "bwrap"),
      forwarder: NodePath.join(carried, "doedesk-forwarder"),
    });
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
    // The system's wins on PATH; the carried folder is still behind it.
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
});
