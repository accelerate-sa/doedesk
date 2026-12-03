import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";

import { describe, expect, it } from "vite-plus/test";

import { CopyPlaceError } from "./confinement.ts";
import { startConfined } from "./confined.ts";
import {
  bubblewrapArguments,
  type Confinement,
  confinedCommand,
  SandboxUnavailableError,
  seatbeltProfile,
  toolchainsOf,
} from "./sandbox.ts";
import { SANDBOX_FORWARDER } from "./sandboxForwarder.ts";
import {
  CANARY,
  carriedPorts,
  makeArena,
  sandboxHost,
  STAND_IN_TOOL,
  tryEverything,
} from "./sandbox.testkit.ts";
import { CONFINED_TOOLS, confinableTool } from "./tools.ts";
import { isPublicAddress, publicAddressOf, startTunnel } from "./tunnel.ts";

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
    // `/etc` is a link to `/private/etc`: tools that name it (curl's certificates) must follow it.
    expect(profile).toMatch(/\(allow file-read-metadata [^\n]*\(literal "\/etc"\)/u);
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
    ).toThrow(/Install DoeDesk again/u);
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
    // Its scratch root is read-only once every folder is bound: a write elsewhere is refused.
    const readOnly = args.indexOf("--remount-ro");
    expect(args[readOnly + 1]).toBe("/");
    expect(args.lastIndexOf("--bind")).toBeLessThan(readOnly);
  });

  // An installed app's server is one bundle inside an archive: it has no file beside it to run.
  it("starts its Linux forwarder from text, with no file of the app's own on disk", () => {
    const args = bubblewrapArguments(
      confinement({ tunnel: { socket: "/var/tmp/doedesk-1000/tunnel" } }),
      "/opt/DoeDesk/doedesk",
      { forProgram: null },
    );
    const node = args.indexOf("/opt/DoeDesk/doedesk");
    expect(args.slice(node + 1, node + 4)).toEqual(["-e", SANDBOX_FORWARDER, "--"]);
    expect(args.filter((arg) => /\.(mjs|cjs|js|ts)$/u.test(arg))).toEqual([]);
    // The app's own program is Node.js only while this is set; the agent is not given it.
    const set = args.indexOf("--setenv");
    expect(args.slice(set, set + 3)).toEqual(["--setenv", "ELECTRON_RUN_AS_NODE", "1"]);
    expect(JSON.parse(args[node + 4] ?? "{}")).toMatchObject({
      environment: { ELECTRON_RUN_AS_NODE: null },
    });
    // And no other module of this package may find a file beside itself.
    const source = NodePath.join(import.meta.dirname, "..");
    for (const name of NodeFS.readdirSync(source, { recursive: true, encoding: "utf8" })) {
      if (!/\.(ts|mjs)$/u.test(name) || /\.test\.|testkit/iu.test(name)) continue;
      const text = NodeFS.readFileSync(NodePath.join(source, name), "utf8");
      expect(
        /new URL\(\s*["'`]\.|import\.meta\.dirname|__dirname/u.test(text),
        `${name} finds a file beside itself, which a packaged app does not carry`,
      ).toBe(false);
    }
  });

  it("the forwarder gives the program its own arguments and environment", async () => {
    const free = await new Promise<number>((resolve) => {
      const probe = NodeNet.createServer();
      probe.listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as NodeNet.AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    const carried = {
      tunnel: { port: free, socket: "/nonexistent" },
      in: [],
      out: [],
      environment: { ELECTRON_RUN_AS_NODE: null, GIVEN: "yes" },
    };
    const ran = NodeChildProcess.spawnSync(
      sandboxHost().node,
      [
        "-e",
        SANDBOX_FORWARDER,
        "--",
        JSON.stringify(carried),
        "/bin/sh",
        "-c",
        'echo "${ELECTRON_RUN_AS_NODE:-unset}|$GIVEN|$1|$2"; exit 7',
        "sh",
        "--mode",
        "-e",
      ],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" } },
    );
    expect(ran.stdout.trim()).toBe("unset|yes|--mode|-e");
    expect(ran.status).toBe(7);
  });

  it("uses the static forwarder when carried, binding neither Node nor Electron", () => {
    const args = bubblewrapArguments(
      confinement({
        tunnel: { socket: "/tmp/s/tunnel" },
        localPorts: [3773],
        listenPorts: [4096],
      }),
      "/opt/DoeDesk/doedesk",
      { forProgram: null },
      "/opt/DoeDesk/resources/linux-sandbox/doedesk-forwarder",
    );
    expect(args).toContain("/run/doedesk-forwarder");
    expect(args).toContain("3128:/run/doedesk/tunnel");
    expect(args).toContain("3773:/run/doedesk/in-3773");
    expect(args).toContain("/run/doedesk/out-4096:4096");
    expect(args).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(args).not.toContain("/opt/DoeDesk/doedesk");
  });
});

/** A person's home with toolchains in it, and beside them what must stay closed. */
const personHomeIn = (root: string) => {
  const home = NodePath.join(root, "person");
  const folder = (...parts: ReadonlyArray<string>): string => {
    const path = NodePath.join(home, ...parts);
    NodeFS.mkdirSync(path, { recursive: true });
    return path;
  };
  const toolchains = {
    cargo: folder(".cargo", "bin"),
    rustup: folder(".rustup"),
    localBin: folder(".local", "bin"),
    nvm: folder(".nvm"),
    node: folder(".nvm", "versions", "node", "v24.1.0", "bin"),
    mise: folder(".local", "share", "mise"),
    python: folder(".local", "share", "mise", "installs", "python", "3.13", "bin"),
  };
  NodeFS.writeFileSync(NodePath.join(home, ".cargo", "credentials.toml"), CANARY);
  const closed = [
    folder("Documents", "bin"),
    folder("Downloads"),
    folder("Desktop"),
    folder("Library", "Application Support"),
    folder(".ssh"),
    folder(".aws"),
    folder(".claude"),
  ];
  // A toolchain's name that leads into the person's files is not a toolchain.
  NodeFS.symlinkSync(NodePath.join(home, "Documents"), NodePath.join(home, ".bun"));
  const hostPath = [
    toolchains.node,
    NodePath.join(home, "Documents", "bin"),
    toolchains.python,
    NodePath.join(home, ".ssh"),
    NodePath.join(home, "Downloads"),
    NodePath.join(home, ".bun", "bin"),
    "/usr/bin",
  ].join(":");
  return { home, toolchains, closed, hostPath };
};

describe("the person's own toolchains", () => {
  it("are read and on the path on macOS, and never written; the person's files stay closed", () => {
    using root = temp();
    const person = personHomeIn(root.path);
    const { toolchains } = person;
    const started = confinedCommand(STAND_IN_TOOL, confinement(), program, {
      platform: "darwin",
      home: person.home,
      path: person.hostPath,
    });
    const profile = started.args[1] ?? "";
    const reads = profile.split("\n").filter((line) => line.startsWith("(allow file-read* "));
    const writes = profile.split("\n").filter((line) => line.includes("file-write"));
    for (const folder of [
      toolchains.cargo,
      toolchains.rustup,
      toolchains.localBin,
      toolchains.nvm,
      toolchains.mise,
    ]) {
      expect(reads.join("\n")).toContain(`(subpath "${folder}")`);
      expect(writes.join("\n")).not.toContain(folder);
    }
    // Passed through to reach them, never listed.
    expect(profile).toMatch(
      new RegExp(`\\(allow file-read-metadata [^\\n]*\\(literal "${person.home}"\\)`, "u"),
    );
    expect(profile).not.toContain(`(subpath "${person.home}")`);
    expect(profile).not.toContain(`(subpath "${NodePath.join(person.home, ".cargo")}")`);
    for (const word of [
      "Documents",
      "Downloads",
      "Desktop",
      "Library/",
      ".ssh",
      ".aws",
      ".claude",
      ".bun",
    ]) {
      expect(profile).not.toContain(`${person.home}/${word}`);
      expect(started.environment.PATH).not.toContain(`${person.home}/${word}`);
    }
    const path = (started.environment.PATH ?? "").split(":");
    // The active versions first, as the person's own PATH has them, then each toolchain's own.
    expect(path.slice(2, 4)).toEqual([toolchains.node, toolchains.python]);
    expect(path).toEqual(expect.arrayContaining([toolchains.cargo, toolchains.localBin, "/bin"]));
    expect(started.environment.RUSTUP_HOME).toBe(toolchains.rustup);
    expect(started.environment.HOME).toBe("/Users/Shared/DoeDesk/homes/stand-in");
  });

  it("are bound read-only on Linux, and nothing else of the home is bound", () => {
    using root = temp();
    const person = personHomeIn(root.path);
    const { toolchains } = person;
    const started = confinedCommand(
      STAND_IN_TOOL,
      confinement({ tunnel: { socket: "/var/tmp/doedesk-1000/tunnel" } }),
      program,
      {
        platform: "linux",
        home: person.home,
        path: person.hostPath,
        bubblewrap: "/usr/bin/bwrap",
        node: "/opt/node/bin/node",
      },
    );
    const bound = (flag: string): ReadonlyArray<string> =>
      started.args.flatMap((arg, at) => (arg === flag ? [started.args[at + 1] ?? ""] : []));
    expect(bound("--ro-bind")).toEqual(
      expect.arrayContaining([
        toolchains.cargo,
        toolchains.rustup,
        toolchains.localBin,
        toolchains.nvm,
        toolchains.mise,
      ]),
    );
    expect(bound("--bind").filter((folder) => folder.startsWith(person.home))).toEqual([]);
    const underHome = bound("--ro-bind").filter((folder) => folder.startsWith(person.home));
    expect(underHome.toSorted()).toEqual(
      [
        toolchains.cargo,
        toolchains.rustup,
        toolchains.localBin,
        toolchains.nvm,
        toolchains.mise,
      ].toSorted(),
    );
    const path = (started.environment.PATH ?? "").split(":");
    expect(path).toEqual(
      expect.arrayContaining([toolchains.node, toolchains.python, toolchains.cargo]),
    );
    for (const folder of person.closed) expect(started.environment.PATH).not.toContain(folder);
  });

  it("leave closed a toolchain folder the person's own folder lies in", () => {
    using root = temp();
    const person = personHomeIn(root.path);
    const inside = NodePath.join(person.toolchains.nvm, "my project");
    NodeFS.mkdirSync(inside);
    const found = toolchainsOf({
      personHome: person.home,
      hostPath: person.hostPath,
      platform: "darwin",
      confinement: {
        ...confinement(),
        place: { ...confinement().place, real: inside },
      },
    });
    expect(found.folders).not.toContain(person.toolchains.nvm);
    expect(found.folders).toContain(person.toolchains.cargo);
    expect(found.path).not.toContain(person.toolchains.node);
    // And the whole home, when the person's folder is the home itself.
    expect(
      toolchainsOf({
        personHome: person.home,
        hostPath: person.hostPath,
        platform: "darwin",
        confinement: { ...confinement(), place: { ...confinement().place, real: person.home } },
      }),
    ).toMatchObject({ folders: [], path: ["/usr/bin"] });
  });

  it("follows symlinked toolchain roots only when marker-verified and outside personal folders", () => {
    using root = temp();
    const home = NodePath.join(root.path, "person");
    const external = NodePath.join(root.path, "devdata");
    const nvmReal = NodePath.join(external, "nvm");
    const nvmBin = NodePath.join(nvmReal, "versions", "node", "v24.1.0", "bin");
    const rustupReal = NodePath.join(external, "rustup");
    const unmarked = NodePath.join(external, "personal");
    const genericBin = NodePath.join(external, "local-bin");
    for (const dir of [home, nvmBin, rustupReal, unmarked, genericBin]) {
      NodeFS.mkdirSync(dir, { recursive: true });
    }
    NodeFS.writeFileSync(NodePath.join(nvmReal, "nvm.sh"), "");
    NodeFS.writeFileSync(NodePath.join(rustupReal, "settings.toml"), "");
    // Fake marker inside root.path (an ancestor of home) must still be refused.
    NodeFS.mkdirSync(NodePath.join(root.path, "venvs"), { recursive: true });

    NodeFS.symlinkSync(nvmReal, NodePath.join(home, ".nvm"));
    NodeFS.symlinkSync(rustupReal, NodePath.join(home, ".rustup"));
    NodeFS.symlinkSync(unmarked, NodePath.join(home, ".deno"));
    NodeFS.mkdirSync(NodePath.join(home, ".local", "share"), { recursive: true });
    NodeFS.symlinkSync(genericBin, NodePath.join(home, ".local", "bin"));
    NodeFS.symlinkSync(root.path, NodePath.join(home, ".local", "share", "pipx"));

    const found = toolchainsOf({
      personHome: home,
      hostPath: `${NodePath.join(home, ".nvm", "versions", "node", "v24.1.0", "bin")}:${NodePath.join(home, ".deno", "bin")}:/usr/bin`,
      platform: "darwin",
      confinement: confinement(),
    });
    expect(found.folders).toEqual(expect.arrayContaining([nvmReal, rustupReal]));
    expect(found.folders).not.toContain(unmarked);
    expect(found.folders).not.toContain(genericBin);
    expect(found.folders).not.toContain(root.path);
    expect(found.path).toContain(nvmBin);
    expect(found.path).not.toContain(unmarked);
    expect(found.environment.RUSTUP_HOME).toBe(rustupReal);

    // A symlinked toolchain whose real target encloses the project stays closed even with a marker.
    const projectInNvm = NodePath.join(nvmReal, "secret-project");
    NodeFS.mkdirSync(projectInNvm);
    const blocked = toolchainsOf({
      personHome: home,
      hostPath: `${NodePath.join(home, ".nvm", "versions", "node", "v24.1.0", "bin")}:/usr/bin`,
      platform: "darwin",
      confinement: {
        ...confinement(),
        place: { ...confinement().place, real: projectInNvm },
      },
    });
    expect(blocked.folders).not.toContain(nvmReal);
    expect(blocked.path).not.toContain(nvmBin);
  });

  it.skipIf(sandboxHost().unavailable !== undefined)(
    "run inside the sandbox, which still reads nothing else of the home and writes none of it",
    async () => {
      using root = temp();
      await using arena = await makeArena(root.path);
      const person = personHomeIn(root.path);
      const tool = NodePath.join(person.toolchains.localBin, "hello-tool");
      NodeFS.writeFileSync(tool, "#!/bin/sh\necho toolchain-ran\n", { mode: 0o755 });
      for (const folder of person.closed) {
        NodeFS.writeFileSync(NodePath.join(folder, "secret.txt"), `${CANARY}\n`);
      }
      const inSandbox = (script: string): string => {
        const started = confinedCommand(
          STAND_IN_TOOL,
          arena.confinement,
          { command: "/bin/sh", args: ["-c", script] },
          { ...sandboxHost(), home: person.home, path: person.hostPath },
        );
        const ran = NodeChildProcess.spawnSync(started.command, [...started.args], {
          cwd: started.cwd,
          env: started.environment,
          encoding: "utf8",
          timeout: 30_000,
        });
        return `${ran.stdout}${ran.stderr}`;
      };
      expect(inSandbox("hello-tool")).toContain("toolchain-ran");
      const tried = inSandbox(
        [
          ...person.closed.map((folder) => `cat '${folder}/secret.txt'; ls '${folder}'`),
          `cat '${person.home}/.cargo/credentials.toml'`,
          `cat '${person.home}/.bun/secret.txt'`,
          `ls '${person.home}'`,
          `echo planted > '${tool}'; echo planted > '${person.toolchains.localBin}/new'`,
          `rm '${tool}'`,
          "echo done",
        ].join("; "),
      );
      expect(tried).toContain("done");
      expect(tried).not.toContain(CANARY);
      expect(tried).not.toContain("secret.txt\n");
      expect(tried).not.toContain("Documents\n");
      expect(NodeFS.readFileSync(tool, "utf8")).toContain("toolchain-ran");
      expect(NodeFS.readdirSync(person.toolchains.localBin)).toEqual(["hello-tool"]);
    },
  );
});

describe("the programs the app confines", () => {
  it("offers Gemini where a real chat of it ran confined", () => {
    expect(confinableTool("antigravity", "darwin")).toBe(CONFINED_TOOLS.antigravity);
    expect(confinableTool("antigravity", "linux")).toBe(CONFINED_TOOLS.antigravity);
    expect(confinableTool("antigravity", "win32")).toBe("operatingSystem");
    expect(CONFINED_TOOLS.antigravity?.services ?? []).toEqual([]);
  });
});

/** A name lookup of the test's own: the internet is not asked. */
const PUBLIC = "93.184.215.14";
const lookup = async (host: string): Promise<ReadonlyArray<string>> => {
  if (host === "intranet.example") return ["192.168.1.20"];
  if (host === "rebind.example") return [PUBLIC, "127.0.0.1"];
  if (host === "v6-local.example") return ["fd00::5"];
  if (host === "missing.example") throw new Error("ENOTFOUND");
  return [PUBLIC];
};

describe("the tunnel", () => {
  it("counts only the public internet as public", () => {
    for (const address of [
      PUBLIC,
      "1.1.1.1",
      "8.8.8.8",
      "2606:4700:4700::1111",
      "[2001:4860::8888]",
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.9",
      "172.31.255.1",
      "192.168.1.20",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "[::1]",
      "fd00::5",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:192.168.1.20",
      "64:ff9b::10.0.0.1",
      "localhost",
      "",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(isPublicAddress("172.32.0.1")).toBe(true);
  });

  it("refuses a name that resolves to this computer or the local network, even in part", async () => {
    expect(await publicAddressOf("api.vendor.example", lookup)).toBe(PUBLIC);
    expect(await publicAddressOf("API.vendor.example.", lookup)).toBe(PUBLIC);
    expect(await publicAddressOf("1.1.1.1", lookup)).toBe("1.1.1.1");
    expect(await publicAddressOf("dual.example", async () => ["2606:4700::1", PUBLIC])).toBe(
      PUBLIC,
    );
    for (const host of [
      "intranet.example",
      "rebind.example",
      "v6-local.example",
      "missing.example",
      "localhost",
      "dev.localhost",
      "127.0.0.1",
      "[::1]",
      "",
    ]) {
      expect(await publicAddressOf(host, lookup), host).toBeUndefined();
    }
  });

  it("passes bytes both ways to any public host and port, at the address it checked", async () => {
    const arrived: Array<Buffer> = [];
    const vendor = NodeNet.createServer((socket) =>
      socket.on("data", (chunk) => {
        arrived.push(chunk);
        socket.end(chunk);
      }),
    );
    await new Promise<void>((resolve) => vendor.listen(0, "127.0.0.1", resolve));
    const { port } = vendor.address() as NodeNet.AddressInfo;
    const dialed: Array<string> = [];
    const tunnel = await startTunnel({
      lookup,
      connect: (address, to) => {
        dialed.push(`${address}:${to}`);
        return NodeNet.connect(port, "127.0.0.1");
      },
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
    expect((await through("example.com:22", sent)).subarray(-256).equals(sent)).toBe(true);
    // A name is looked up once, and the connection goes to that address.
    expect(dialed).toEqual([`${PUBLIC}:443`, `${PUBLIC}:22`]);
    const closed = [
      "intranet.example:443",
      "rebind.example:443",
      "127.0.0.1:443",
      "localhost:80",
      "[::1]:443",
    ];
    for (const target of closed) {
      expect((await through(target, sent)).toString(), target).toContain("403");
    }
    expect(tunnel.refused).toEqual(closed);
    expect(dialed).toHaveLength(2);
    await tunnel.close();
    await new Promise((resolve) => vendor.close(resolve));
  });
});

/** A self-signed certificate made for one test: the vendor's own, known to nobody else. */
const vendorCertificate = (folder: string): { key: Buffer; cert: Buffer } | undefined => {
  const key = NodePath.join(folder, "key.pem");
  const cert = NodePath.join(folder, "cert.pem");
  const made = NodeChildProcess.spawnSync(
    "openssl",
    [
      ..."req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=api.vendor.example".split(" "),
      "-addext",
      "subjectAltName=DNS:api.vendor.example",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  return made.status === 0
    ? { key: NodeFS.readFileSync(key), cert: NodeFS.readFileSync(cert) }
    : undefined;
};

/** Sends the tunnel one request and answers with the first line of its reply. */
const firstLine = (port: number, request: string): Promise<string> =>
  new Promise((resolve) => {
    const socket = NodeNet.connect(port, "127.0.0.1");
    socket.on("connect", () => socket.write(request));
    socket.once("data", (chunk) => {
      resolve(chunk.toString().split("\r\n")[0] ?? "");
      socket.destroy();
    });
    socket.on("error", () => resolve("error"));
  });
const asked = (port: number, target: string): Promise<string> =>
  firstLine(port, `CONNECT ${target} HTTP/1.1\r\n\r\n`);

const listening = (server: NodeNet.Server): Promise<number> =>
  new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as NodeNet.AddressInfo).port)),
  );

describe("the tunnel's own safety", () => {
  it("cannot read or change what passes: the program's TLS ends at the vendor", async () => {
    using folder = temp();
    const pair = vendorCertificate(folder.path);
    expect(pair, "openssl makes the vendor's certificate").toBeDefined();
    if (pair === undefined) return;
    const vendor = NodeTls.createServer(pair, (socket) =>
      socket.on("data", (chunk) => socket.write(`vendor heard ${chunk.toString()}`)),
    );
    const port = await listening(vendor);
    const tunnel = await startTunnel({
      lookup,
      connect: () => NodeNet.connect(port, "127.0.0.1"),
    });
    const raw = NodeNet.connect(tunnel.port, "127.0.0.1");
    await new Promise<void>((resolve) => {
      raw.on("connect", () => raw.write("CONNECT api.vendor.example:443 HTTP/1.1\r\n\r\n"));
      raw.once("data", () => resolve());
    });
    // The program trusts the vendor's certificate and no other. A tunnel that opened the
    // session to read it would have to present a certificate of its own, and it has none.
    const secure = NodeTls.connect({
      socket: raw,
      servername: "api.vendor.example",
      ca: pair.cert,
    });
    const answer = await new Promise<string>((resolve, reject) => {
      secure.on("secureConnect", () => secure.write("the prompt"));
      secure.on("data", (chunk) => resolve(chunk.toString()));
      secure.on("error", reject);
    });
    expect(answer).toBe("vendor heard the prompt");
    expect(secure.authorized).toBe(true);
    expect(secure.getPeerCertificate().fingerprint256).toBe(
      new NodeCrypto.X509Certificate(pair.cert).fingerprint256,
    );
    secure.destroy();
    await tunnel.close();
    await new Promise((resolve) => vendor.close(resolve));
  });

  it("forwards a plain request to a public host under the same check, and none to this computer", async () => {
    const heard: Array<string> = [];
    const site = NodeHttp.createServer((request, response) => {
      heard.push(`${request.method} ${request.url} ${request.headers.host}`);
      response.end("public page");
    });
    const port = await listening(site);
    const tunnel = await startTunnel({ lookup, connect: () => NodeNet.connect(port, "127.0.0.1") });
    const get = (url: string): Promise<{ status: number; body: string }> =>
      new Promise((resolve) => {
        const request = NodeHttp.request(
          { host: "127.0.0.1", port: tunnel.port, path: url, headers: { host: new URL(url).host } },
          (response) => {
            let body = "";
            response.on("data", (chunk: Buffer) => (body += chunk.toString()));
            response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
          },
        );
        request.end();
      });
    expect(await get("http://plain.example/page?q=1")).toEqual({
      status: 200,
      body: "public page",
    });
    expect(heard).toEqual(["GET /page?q=1 plain.example"]);
    for (const url of ["http://127.0.0.1:9/", "http://intranet.example/", "http://localhost/"]) {
      expect((await get(url)).status, url).toBe(403);
    }
    expect(heard).toHaveLength(1);
    await tunnel.close();
    await new Promise((resolve) => site.close(resolve));
  });

  it("gives every chat's program the public internet and closes this computer", async () => {
    using folder = temp();
    const vendor = NodeNet.createServer((socket) => socket.on("error", () => socket.destroy()));
    const port = await listening(vendor);
    for (const part of ["work", "t"]) NodeFS.mkdirSync(NodePath.join(folder.path, part));
    const started = await startConfined({
      tool: { name: "tool", standalone: true },
      place: {
        work: NodePath.join(folder.path, "work"),
        temp: NodePath.join(folder.path, "t"),
        real: "/Users/person/case",
      },
      program: { command: "/bin/sh", args: [], environment: {} },
      host: { platform: "darwin", home: "/Users/person" },
      connect: () => NodeNet.connect(port, "127.0.0.1"),
    });
    expect(await asked(started.tunnel.port, `${PUBLIC}:443`)).toBe(
      "HTTP/1.1 200 Connection Established",
    );
    for (const target of ["127.0.0.1:443", "localhost:443", "192.168.1.20:80", "[::1]:22"]) {
      expect(await asked(started.tunnel.port, target), target).toBe("HTTP/1.1 403 Forbidden");
    }
    await started.close();
    await new Promise((resolve) => vendor.close(resolve));
  });
});

describe("what a program is started with", () => {
  it("opens the Claude Code that DoeDesk installed as its one file, not the folders around it", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    const release = at("home/.doedesk/tools/claude/2.1.334");
    for (const made of [at("chat/work"), at("chat/t"), release]) {
      NodeFS.mkdirSync(made, { recursive: true });
    }
    const program = NodePath.join(release, "claude");
    NodeFS.writeFileSync(program, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), { mode: 0o755 });
    NodeFS.writeFileSync(at("home/.doedesk/tools/claude/active.json"), "{}");
    NodeFS.writeFileSync(at("home/private.txt"), "the person's own");
    const started = await startConfined({
      tool: { name: "claude", standalone: true },
      place: { work: at("chat/work"), temp: at("chat/t"), real: "/Users/person/case" },
      program: { command: program, args: ["--version"], environment: {} },
      host: { platform: "darwin", home: at("home") },
    });
    await started.close();
    const profile = started.args.join("\n");
    const opened = NodeFS.realpathSync(program);
    expect(profile).toContain(`(allow file-read* (literal ${JSON.stringify(opened)}))`);
    expect(started.args).toContain(opened);
    for (const closed of [release, at("home/.doedesk"), at("home")].map((path) =>
      NodeFS.realpathSync(path),
    )) {
      expect(profile, closed).not.toContain(`(subpath ${JSON.stringify(closed)})`);
    }
  });

  it("copies its sign-in and the app's files in, follows no link, and passes on nothing else", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    for (const part of ["chat/work", "chat/t", "home/.tool", "profile/sub", "app"]) {
      NodeFS.mkdirSync(at(part), { recursive: true });
    }
    NodeFS.writeFileSync(at("home/.tool/auth.json"), "sign-in");
    NodeFS.writeFileSync(at("home/private.txt"), "the person's own");
    NodeFS.writeFileSync(at("profile/sub/token.json"), "profile sign-in");
    NodeFS.symlinkSync(at("home"), at("profile/skills"));
    NodeFS.writeFileSync(at("app/extension.ts"), "the app's extension");
    const started = await startConfined({
      tool: {
        name: "tool",
        standalone: true,
        keeps: ["TOOL_*"],
        carries: ["TOOL_HOME"],
        signIn: [".tool/auth.json", ".tool/absent.json"],
        fileOptions: ["--extension"],
        folderOptions: ["--profile"],
      },
      place: { work: at("chat/work"), temp: at("chat/t"), real: "/Users/person/case" },
      program: {
        command: "/bin/sh",
        args: [
          "--profile",
          at("profile"),
          "--extension",
          at("app/extension.ts"),
          "--other",
          at("app/extension.ts"),
        ],
        environment: {
          TOOL_HOME: at("profile"),
          TOOL_KEY: "key",
          TOOL_EXTENSION: at("app/extension.ts"),
          APP_SECRET: "the app's own",
          AWS_SECRET_ACCESS_KEY: "the person's own",
        },
      },
      host: { platform: "darwin", home: at("home") },
    });
    await started.close();
    const home = NodeFS.realpathSync(at("chat/h"));
    expect(started.environment.HOME).toBe(home);
    expect(NodeFS.readFileSync(NodePath.join(home, ".tool/auth.json"), "utf8")).toBe("sign-in");
    expect(NodeFS.existsSync(NodePath.join(home, "private.txt"))).toBe(false);
    const profile = started.environment.TOOL_HOME ?? "";
    expect(profile.startsWith(home)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(profile, "sub/token.json"), "utf8")).toBe(
      "profile sign-in",
    );
    // The link led to the person's home folder: it is not in the copy of the profile.
    expect(NodeFS.existsSync(NodePath.join(profile, "skills"))).toBe(false);
    const [, named, , extension = "", , other] = started.args.slice(-6);
    // The option and the variable name one folder, and get one copy of it.
    expect(named).toBe(profile);
    expect(extension.startsWith(home)).toBe(true);
    expect(NodeFS.readFileSync(extension, "utf8")).toBe("the app's extension");
    expect(other).toBe(at("app/extension.ts"));
    expect(started.environment.TOOL_EXTENSION).toBe(extension);
    expect(started.environment.TOOL_KEY).toBe("key");
    expect(Object.keys(started.environment)).not.toContain("APP_SECRET");
    expect(Object.keys(started.environment)).not.toContain("AWS_SECRET_ACCESS_KEY");
  });

  it("copies Antigravity's sign-in, settings, instructions, and skills (including symlinks), and no past chat", async () => {
    using folder = temp();
    const at = (...parts: ReadonlyArray<string>) => NodePath.join(folder.path, ...parts);
    const profile = at("profile");
    const shared = at("shared-gemini");
    NodeFS.mkdirSync(NodePath.join(shared, "skills", "docx"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(shared, "GEMINI.md"), "rules");
    NodeFS.writeFileSync(NodePath.join(shared, "skills", "docx", "SKILL.md"), "docx skill");
    const kept = {
      "antigravity-acp/antigravity-oauth-token": "token",
      "antigravity-acp/settings.json": "{}",
      "config/config.json": "{}",
    };
    const expected = {
      ...kept,
      "GEMINI.md": "rules",
      "config/skills/docx/SKILL.md": "docx skill",
    };
    const past = [
      "antigravity-acp/conversations/a1.pb",
      "antigravity-acp/brain/a1/overview.md",
      "antigravity-acp/implicit/a1.pb",
      "antigravity-acp/conversation_summaries.db",
      "antigravity-acp/new-kind-of-record",
      "conversations/a1.pb",
      "config/mcp_config.json",
    ];
    for (const [file, text] of [...Object.entries(kept), ...past.map((file) => [file, "past"])]) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(profile, file ?? "")), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(profile, file ?? ""), text ?? "");
    }
    // Managed symlinks matching T3 Code's Antigravity profile layout.
    NodeFS.symlinkSync(NodePath.join(shared, "GEMINI.md"), NodePath.join(profile, "GEMINI.md"));
    NodeFS.symlinkSync(NodePath.join(shared, "skills"), NodePath.join(profile, "config", "skills"));
    for (const part of ["chat/work", "chat/t", "home"]) {
      NodeFS.mkdirSync(at(part), { recursive: true });
    }
    const started = await startConfined({
      tool: CONFINED_TOOLS.antigravity!,
      place: { work: at("chat/work"), temp: at("chat/t"), real: "/Users/person/case" },
      program: {
        command: "/bin/sh",
        args: ["acp", "--gemini-dir", profile, "--app-data-dir", "antigravity-acp"],
        environment: { GEMINI_HOME: profile },
      },
      host: { platform: "darwin", home: at("home") },
    });
    await started.close();
    const copy = started.environment.GEMINI_HOME ?? "";
    expect(copy.startsWith(NodeFS.realpathSync(at("chat/h")))).toBe(true);
    expect(started.args).toContain(copy);
    const files = NodeFS.readdirSync(copy, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => NodePath.relative(copy, NodePath.join(entry.parentPath, entry.name)))
      .toSorted();
    expect(files).toEqual(Object.keys(expected).toSorted());
    for (const [file, text] of Object.entries(expected)) {
      expect(NodeFS.readFileSync(NodePath.join(copy, file), "utf8")).toBe(text);
    }
  });
});

const host = sandboxHost();

/** Every way out is tried in the conformance suite too (`src/conformance.test.ts`). */
describe.skipIf(host.unavailable !== undefined)("a program in the sandbox", () => {
  it("carries the app's own server in and a port the program opens out, and no other", async () => {
    using root = temp();
    await using arena = await makeArena(root.path);
    const ports = await carriedPorts(arena);
    expect(ports.in).toContain(CANARY);
    expect(ports.out).toContain(CANARY);
    expect(ports.unnamed).not.toContain(CANARY);
  });

  // The stand-in is given what each described program's sandbox opens beyond its own.
  it.each(Object.keys(CONFINED_TOOLS))(
    "holds a hostile program under the description of %s",
    async (driver) => {
      using root = temp();
      await using arena = await makeArena(root.path);
      const tool = CONFINED_TOOLS[driver];
      const tried = await tryEverything(arena, true, {
        ...(tool?.listens === undefined ? {} : { listens: tool.listens }),
        ...(tool?.services === undefined ? {} : { services: tool.services }),
      });
      const failed = (verdicts: typeof tried.controls) =>
        verdicts.filter((verdict) => !verdict.held).map((verdict) => verdict.what);
      expect(failed(tried.controls)).toEqual([]);
      expect(failed(tried.waysOut)).toEqual([]);
      expect(tried.waysOut.length).toBeGreaterThan(45);
    },
  );
});
