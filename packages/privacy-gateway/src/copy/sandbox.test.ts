import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { CopyPlaceError } from "./confinement.ts";
import {
  bubblewrapArguments,
  type Confinement,
  confinedCommand,
  SandboxUnavailableError,
  seatbeltProfile,
} from "./sandbox.ts";
import { makeArena, sandboxHost, STAND_IN_TOOL, startStandIn } from "./sandbox.testkit.ts";
import { isAllowedHost, startTunnel } from "./tunnel.ts";

const temp = (): { readonly path: string } & Disposable => {
  const path = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sandbox-")));
  return { path, [Symbol.dispose]: () => NodeFS.rmSync(path, { recursive: true, force: true }) };
};

const HOME = "/Users/person";
const confinement = (over: Partial<Confinement> = {}): Confinement => ({
  place: {
    work: "/Users/Shared/DoeDesk/a1/work",
    temp: "/Users/Shared/DoeDesk/a1/t",
    real: `${HOME}/Documents/Marta Kowalczyk case`,
  },
  home: "/Users/Shared/DoeDesk/homes/stand-in",
  programFolders: ["/opt/tool/bin"],
  tunnel: { port: 4100 },
  ...over,
});
const program = { command: "/opt/tool/bin/tool", args: ["acp"] };

describe("the sandbox the app writes", () => {
  it("names the copy, the program and the tunnel, and never the person's folder or home", () => {
    const profile = seatbeltProfile(STAND_IN_TOOL, confinement());
    expect(profile).toContain("(deny default)");
    expect(profile).toContain('(subpath "/Users/Shared/DoeDesk/a1/work")');
    expect(profile).toContain('(remote tcp "localhost:4100")');
    expect(profile).not.toContain("Marta");
    expect(profile).not.toContain(HOME);
    // Passed through, never listed: the folders above the copy.
    expect(profile).toMatch(/\(allow file-read-metadata [^\n]*\(literal "\/Users"\)/u);
    expect(profile).not.toMatch(/\(subpath "\/Users"\)/u);
    expect(profile).not.toContain("network-inbound");
    expect(profile).not.toContain("SecurityServer");
  });

  it("opens only what a program's description asks for", () => {
    const profile = seatbeltProfile(
      { ...STAND_IN_TOOL, services: ["com.apple.SecurityServer"], listens: true },
      confinement({ localPorts: [4200] }),
    );
    expect(profile).toContain('(global-name "com.apple.SecurityServer")');
    expect(profile).toContain('(remote tcp "localhost:4200")');
    expect(profile).toContain("network-inbound");
  });

  it("gives the program an environment of its own, with the app's left out", () => {
    const started = confinedCommand(
      { ...STAND_IN_TOOL, environment: (home) => ({ TOOL_CONFIG: `${home}/config` }) },
      confinement(),
      program,
      { platform: "darwin", home: HOME },
    );
    expect(started.command).toBe("/usr/bin/sandbox-exec");
    expect(started.args.slice(-2)).toEqual(["/opt/tool/bin/tool", "acp"]);
    expect(started.environment).toMatchObject({
      HOME: "/Users/Shared/DoeDesk/homes/stand-in",
      TMPDIR: "/Users/Shared/DoeDesk/a1/t",
      HTTPS_PROXY: "http://127.0.0.1:4100",
      TOOL_CONFIG: "/Users/Shared/DoeDesk/homes/stand-in/config",
    });
    expect(Object.keys(started.environment)).not.toContain("USER");
  });

  it("refuses a program installed where the person's files are", () => {
    for (const programFolders of [[HOME], ["/Users"], [`${HOME}/Documents`]]) {
      expect(() =>
        confinedCommand(STAND_IN_TOOL, confinement({ programFolders }), program, {
          platform: "darwin",
          home: HOME,
        }),
      ).toThrow(CopyPlaceError);
    }
    // Under the home folder, beside the person's files and not above them: allowed.
    expect(() =>
      confinedCommand(
        STAND_IN_TOOL,
        confinement({ programFolders: [`${HOME}/.local/bin`] }),
        program,
        {
          platform: "darwin",
          home: HOME,
        },
      ),
    ).not.toThrow();
  });

  it("says not supported where it cannot confine, and starts nothing", () => {
    expect(() =>
      confinedCommand(STAND_IN_TOOL, confinement(), program, { platform: "win32", home: HOME }),
    ).toThrow(SandboxUnavailableError);
    expect(() =>
      confinedCommand(STAND_IN_TOOL, confinement({ tunnel: { socket: "/run/t" } }), program, {
        platform: "linux",
        home: "/home/person",
      }),
    ).toThrow(/bubblewrap/u);
  });

  it("binds on Linux only the copy, the home made for the program and its program files", () => {
    const args = bubblewrapArguments(
      confinement({ tunnel: { socket: "/var/tmp/doedesk-1000/tunnel" } }),
      "/opt/node/bin/node",
    );
    expect(args).toContain("--unshare-all");
    expect(args).toContain("--new-session");
    expect(args).not.toContain("--share-net");
    const bound = args.flatMap((arg, at) =>
      arg === "--bind" || arg === "--ro-bind" ? [args[at + 1]] : [],
    );
    expect(bound).toContain("/Users/Shared/DoeDesk/a1/work");
    expect(bound.some((path) => path === "/" || path === "/home" || path?.includes("Marta"))).toBe(
      false,
    );
  });
});

describe("the tunnel", () => {
  it("allows a listed name and its subdomains, and no address or look-alike", () => {
    const hosts = ["vendor.example"];
    expect(isAllowedHost(hosts, "vendor.example")).toBe(true);
    expect(isAllowedHost(hosts, "API.vendor.example.")).toBe(true);
    for (const host of [
      "evilvendor.example",
      "vendor.example.evil.test",
      "127.0.0.1",
      "[::1]",
      "localhost",
      "",
    ]) {
      expect(isAllowedHost(hosts, host), host).toBe(false);
    }
  });

  it("passes bytes both ways as they were sent and refuses every other host and port", async () => {
    const arrived: Array<Buffer> = [];
    const vendor = NodeNet.createServer((socket) =>
      socket.on("data", (chunk) => {
        arrived.push(chunk);
        socket.end(chunk);
      }),
    );
    await new Promise<void>((resolve) => vendor.listen(0, "127.0.0.1", resolve));
    const { port } = vendor.address() as NodeNet.AddressInfo;
    const tunnel = await startTunnel({
      hosts: ["vendor.example"],
      connect: () => NodeNet.connect(port, "127.0.0.1"),
    });
    const through = (target: string, send: Buffer): Promise<Buffer> =>
      new Promise((resolve) => {
        const socket = NodeNet.connect(tunnel.port, "127.0.0.1");
        const chunks: Array<Buffer> = [];
        socket.on("connect", () => socket.write(`CONNECT ${target} HTTP/1.1\r\n\r\n`));
        socket.on("data", (chunk) => {
          if (chunks.push(chunk) === 1 && chunk.toString().startsWith("HTTP/1.1 200")) {
            socket.write(send);
          }
        });
        socket.on("close", () => resolve(Buffer.concat(chunks)));
      });
    const sent = Buffer.from(Array.from({ length: 256 }, (_, byte) => byte));
    const answer = await through("api.vendor.example:443", sent);
    expect(Buffer.concat(arrived).equals(sent)).toBe(true);
    expect(answer.subarray(-256).equals(sent)).toBe(true);
    for (const target of ["example.com:443", "api.vendor.example:22", "127.0.0.1:443"]) {
      expect((await through(target, sent)).toString(), target).toContain("403");
    }
    expect(tunnel.refused).toEqual(["example.com:443", "api.vendor.example:22", "127.0.0.1:443"]);
    await tunnel.close();
    await new Promise((resolve) => vendor.close(resolve));
  });
});

const host = sandboxHost();

/** Every way out is tried in the conformance suite (`src/conformance.test.ts`). */
describe.skipIf(host.unavailable !== undefined)("a program in the sandbox", () => {
  it.skipIf(host.platform !== "darwin")(
    "opens a port of this computer when the app names it",
    async () => {
      using root = temp();
      await using arena = await makeArena(root.path);
      const named = startStandIn({ ...arena.confinement, localPorts: [arena.localPort] });
      const reply = await named.ask({ do: "direct", host: "127.0.0.1", port: arena.localPort });
      await named.close();
      expect(reply.output).toContain("CANARY");
    },
  );
});
