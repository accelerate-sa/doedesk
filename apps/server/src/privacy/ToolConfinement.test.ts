import { CONFINED_TOOLS, linuxSandbox } from "@t3tools/privacy-gateway";
import { confinedSpawn, setConfinementSource } from "@t3tools/provider-core/server/confinement";
import { CONFINEMENT_START_FAILURE } from "@t3tools/provider-core/server/failure";
import { setWorkingCopyLookup } from "@t3tools/provider-core/server/workingCopy";
import * as Effect from "effect/Effect";
import { serverSentence } from "@t3tools/shared/serverSentencesCopy";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- linuxSandbox reads a real executable named bwrap.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { it as effectIt } from "@effect/vitest";
import { describe, expect, it } from "vite-plus/test";

import { makeConfinementSource } from "./ToolConfinement.ts";

const on = (platform: string, windowsLauncher?: string) =>
  makeConfinementSource({
    platform,
    home: "/Users/person",
    // No bubblewrap anywhere on this path.
    environment: { PATH: "/nonexistent" },
    appPort: 3773,
    node: process.execPath,
    windowsLauncher,
  });

describe("whether a provider can be confined on this computer", () => {
  it("answers for Claude Code and Codex by their own sandboxes", () => {
    expect(on("darwin").of("claudeAgent")).toEqual({ confinable: true });
    expect(on("win32").of("codex")).toEqual({ confinable: false, reason: "sandboxMissing" });
  });

  it("on Linux answers for every program by the bubblewrap it finds, and says why not", () => {
    const linux = (
      found: NonNullable<Parameters<typeof makeConfinementSource>[0]["linuxSandbox"]>,
    ) =>
      makeConfinementSource({
        platform: "linux",
        home: "/home/person",
        environment: { PATH: "/usr/bin" },
        appPort: 3773,
        node: process.execPath,
        linuxSandboxPrograms: "/opt/DoeDesk/resources/linux-sandbox",
        linuxSandbox: found,
      });
    const works = linux({
      bubblewrap: "/opt/DoeDesk/resources/linux-sandbox/bwrap",
      path: (path) => `/opt/DoeDesk/resources/linux-sandbox:${path ?? ""}`,
    });
    for (const driver of ["claudeAgent", "codex"]) {
      expect(works.of(driver), driver).toEqual({ confinable: true });
    }
    // Claude Code and Codex find the carried bubblewrap (and socat) on their PATH.
    expect(works.sandboxPath("/usr/bin")).toBe("/opt/DoeDesk/resources/linux-sandbox:/usr/bin");
    expect(works.sandboxPath(undefined)).toBe("/opt/DoeDesk/resources/linux-sandbox:/usr/bin");
    expect(works.sandboxPrograms()).toBe("/opt/DoeDesk/resources/linux-sandbox");
    for (const reason of ["sandboxMissing", "sandboxBlocked"] as const) {
      const refused = linux({ reason, missing: "Why, in plain words." });
      for (const driver of ["claudeAgent", "codex", ...Object.keys(CONFINED_TOOLS)]) {
        const answer = refused.of(driver);
        // A described program not yet run on Linux says so before the sandbox is asked.
        if (answer.confinable === false && answer.reason === "notProven") continue;
        expect(answer, `${driver} ${reason}`).toEqual({ confinable: false, reason });
      }
      expect(refused.sandboxPath("/usr/bin")).toBe("/usr/bin");
      expect(refused.sandboxPrograms()).toBeUndefined();
    }
  });

  effectIt.effect(
    "on Linux says a sandbox that cannot start its forwarder in the plain sentence, and checks again until it starts",
    () => {
      const copy = {
        work: "/tmp/DoeDesk-1a2b3c4d/a1/work",
        temp: "/tmp/DoeDesk-1a2b3c4d/a1/t",
        real: "/home/person/case",
        mode: "masked" as const,
        threadId: "thread-1",
      };
      const checks: Array<string> = [];
      let starts = false;
      const source = makeConfinementSource({
        platform: "linux",
        home: "/home/person",
        environment: { PATH: "/usr/bin" },
        appPort: 3773,
        node: "/home/person/node/bin/node",
        linuxSandbox: { bubblewrap: "/opt/DoeDesk/bwrap", path: (path) => path ?? "" },
        forwarderStarts: (bubblewrap, node) => {
          checks.push(`${bubblewrap} ${node}`);
          return starts;
        },
      });
      const start = (command: string) =>
        confinedSpawn(copy.work, { driver: "antigravity", command, args: [], env: {} }).pipe(
          Effect.scoped,
          Effect.flip,
        );
      return Effect.gen(function* () {
        setWorkingCopyLookup({
          byFolder: (cwd) => (cwd === copy.work ? copy : undefined),
          byThread: () => undefined,
        });
        setConfinementSource(source);
        const refused = yield* start("/home/person/.local/bin/agy");
        expect(refused.message).toBe(CONFINEMENT_START_FAILURE);
        expect(checks).toEqual(["/opt/DoeDesk/bwrap /home/person/node/bin/node"]);
        starts = true;
        // Past the check: refused for the missing program now, and not checked again after.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const missing = yield* start("/nonexistent/agy");
          expect(missing.message).toMatch(/was not found/u);
        }
        expect(checks).toHaveLength(2);
        // Claude Code and Codex keep their own sandboxes and need no forwarder.
        expect(source.of("codex")).toEqual({ confinable: true });
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            setWorkingCopyLookup({ byFolder: () => undefined, byThread: () => undefined });
            setConfinementSource({
              of: () => ({ confinable: false, reason: "noDescription" }),
              confine: () => Promise.reject(new Error("Confinement is not set up.")),
            });
          }),
        ),
      );
    },
  );

  it("offers Claude Code, Codex and Antigravity on Windows when the install carries the launcher, and no other program", async () => {
    const launcher = "C:\\Program Files\\DoeDesk\\resources\\confine\\doedesk-confine.exe";
    for (const driver of ["claudeAgent", "codex", "antigravity"]) {
      expect(on("win32", launcher).of(driver), driver).toEqual({ confinable: true });
      expect(on("win32").of(driver), driver).toEqual({
        confinable: false,
        reason: "sandboxMissing",
      });
    }
    for (const driver of ["opencode", "pi", "cursor", "unknown"]) {
      expect(on("win32", launcher).of(driver), driver).toEqual({
        confinable: false,
        reason: "operatingSystem",
      });
    }
    // Asked to start one all the same, it starts nothing.
    const copy = {
      work: "C:\\DoeDesk-1a2b3c4d\\a1\\work",
      temp: "C:\\DoeDesk-1a2b3c4d\\a1\\t",
      real: "C:\\Users\\person\\case",
    };
    const spawn = { driver: "opencode", command: "C:\\opencode.exe", args: [], env: {} };
    await expect(on("win32", launcher).confine(copy, spawn)).rejects.toThrow(/Windows/u);
    await expect(on("win32").confine(copy, { ...spawn, driver: "codex" })).rejects.toThrow(
      /Install DoeDesk again/u,
    );
    // Not its own program file: a script a container cannot run.
    await expect(
      on("win32", launcher).confine(copy, { ...spawn, driver: "codex", command: "codex.cmd" }),
    ).rejects.toThrow(/Codex's own program file/u);
  });

  it("refuses in sentences every client says in its own language", async () => {
    const launcher = "C:\\Program Files\\DoeDesk\\resources\\confine\\doedesk-confine.exe";
    const copy = {
      work: "C:\\DoeDesk-1a2b3c4d\\a1\\work",
      temp: "C:\\DoeDesk-1a2b3c4d\\a1\\t",
      real: "C:\\Users\\person\\case",
    };
    const spawn = { driver: "codex", command: "C:\\opencode.exe", args: [], env: {} };
    const refusals = await Promise.all(
      [
        on("win32", launcher).confine(copy, { ...spawn, driver: "opencode" }),
        on("win32").confine(copy, spawn),
        on("win32", launcher).confine(copy, { ...spawn, command: "codex.cmd" }),
        on("win32", launcher).confine(copy, { ...spawn, driver: "claudeAgent", command: "x.cmd" }),
        on("win32", launcher).confine(copy, { ...spawn, driver: "antigravity", command: "x" }),
        on("darwin").confine(copy, { ...spawn, driver: "unknown" }),
      ].map((started) => started.then(String, (cause: Error) => cause.message)),
    );
    const carried = NodeFS.mkdtempSync(`${NodeOS.tmpdir()}/linux-sandbox-`);
    NodeFS.writeFileSync(`${carried}/bwrap`, "", { mode: 0o755 });
    refusals.push(
      ...[linuxSandbox({ PATH: "/nonexistent" }), linuxSandbox({}, carried, () => false)].map(
        (found) => ("missing" in found ? found.missing : "found"),
      ),
    );
    NodeFS.rmSync(carried, { recursive: true });
    const translated = ((message: unknown) =>
      typeof message === "string" ? "<t>" : message) as Parameters<typeof serverSentence>[1];
    expect(refusals).toEqual(
      expect.arrayContaining([
        "This AI tool cannot be kept inside the de-identified copy on Windows.",
        "A Masked or Redacted chat on Windows needs Codex's own program file (.exe). Install Codex in Settings, under AI accounts, and try again.",
        expect.stringContaining("Ubuntu 24.04 forbids it"),
      ]),
    );
    for (const refusal of refusals) {
      expect(serverSentence(refusal, translated), refusal).not.toContain(refusal.slice(0, 20));
    }
  });

  it("offers a described program only where a real chat of it was run", () => {
    for (const [driver, tool] of Object.entries(CONFINED_TOOLS)) {
      expect(on("darwin").of(driver), driver).toEqual(
        tool.ranOn.includes("darwin")
          ? { confinable: true }
          : { confinable: false, reason: "notProven" },
      );
      if (driver !== "antigravity") {
        expect(on("win32").of(driver), driver).toEqual({
          confinable: false,
          reason: "operatingSystem",
        });
      }
    }
  });

  it("says why for a program with no description", () => {
    for (const driver of ["cursor", "grok", "kiro", "fx", "muse", "acpRegistry", "unknown"]) {
      expect(on("darwin").of(driver), driver).toEqual({
        confinable: false,
        reason: "noDescription",
      });
    }
  });

  it("starts nothing for a program it cannot confine", async () => {
    const copy = {
      work: "/Users/Shared/DoeDesk/a1/work",
      temp: "/Users/Shared/DoeDesk/a1/t",
      real: "/Users/person/case",
    };
    await expect(
      on("darwin").confine(copy, { driver: "cursor", command: "/bin/echo", args: [], env: {} }),
    ).rejects.toThrow(/cannot be kept inside/u);
  });
});
