import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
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
});

describe("the programs the app confines", () => {
  it("offers Gemini where a real chat of it ran confined, and reaches only Google's measured hosts", () => {
    expect(confinableTool("antigravity", "darwin")).toBe(CONFINED_TOOLS.antigravity);
    expect(confinableTool("antigravity", "linux")).toBe("notProven");
    expect(confinableTool("antigravity", "win32")).toBe("operatingSystem");
    const hosts = CONFINED_TOOLS.antigravity?.hosts ?? [];
    // Its model list and chats: a sibling of `cloudcode-pa.googleapis.com`, not a subdomain.
    expect(isAllowedHost(hosts, "daily-cloudcode-pa.googleapis.com")).toBe(true);
    expect(isAllowedHost(hosts, "oauth2.googleapis.com")).toBe(true);
    // The account's name, usage reports, and Google's other services are left out.
    for (const host of ["www.googleapis.com", "play.googleapis.com", "googleapis.com"]) {
      expect(isAllowedHost(hosts, host), host).toBe(false);
    }
    expect(CONFINED_TOOLS.antigravity?.services ?? []).toEqual([]);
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
      hosts: ["vendor.example"],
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

  it("passes on nothing it could read: a plain request is refused and reaches no host", async () => {
    let reached = 0;
    const vendor = NodeNet.createServer(() => (reached += 1));
    const port = await listening(vendor);
    const tunnel = await startTunnel({
      hosts: ["vendor.example"],
      connect: () => NodeNet.connect(port, "127.0.0.1"),
    });
    for (const method of ["GET", "POST", "PUT"]) {
      const reply = await firstLine(
        tunnel.port,
        `${method} http://api.vendor.example/v1/messages HTTP/1.1\r\nHost: api.vendor.example\r\nContent-Length: 0\r\n\r\n`,
      );
      expect(reply, method).toBe("HTTP/1.1 405 Method Not Allowed");
    }
    expect(reached).toBe(0);
    expect(tunnel.connected).toEqual([]);
    await tunnel.close();
    await new Promise((resolve) => vendor.close(resolve));
  });

  it("opens a model's host for the chat that uses it, and for no other chat", async () => {
    using folder = temp();
    const vendor = NodeNet.createServer((socket) => socket.on("error", () => socket.destroy()));
    const port = await listening(vendor);
    const chat = (name: string, hosts: ReadonlyArray<string>) => {
      const root = NodePath.join(folder.path, name);
      for (const part of ["work", "t"]) {
        NodeFS.mkdirSync(NodePath.join(root, part), { recursive: true });
      }
      return startConfined({
        tool: { name: "tool", hosts: ["vendor.example"], standalone: true },
        place: {
          work: NodePath.join(root, "work"),
          temp: NodePath.join(root, "t"),
          real: "/Users/person/case",
        },
        program: { command: "/bin/sh", args: [], environment: {} },
        hosts,
        host: { platform: "darwin", home: "/Users/person" },
        connect: () => NodeNet.connect(port, "127.0.0.1"),
      });
    };
    const modelHosts = CONFINED_TOOLS.opencode?.modelHosts ?? (() => ["no description"]);
    // A model another company hosts names that company's host; the program's own names none.
    expect(modelHosts("openrouter/z-ai/glm-5.3")).toEqual(["openrouter.ai"]);
    expect(modelHosts("anthropic/claude-haiku")).toEqual(["api.anthropic.com"]);
    expect(modelHosts("opencode/some-free-model")).toEqual([]);
    expect(modelHosts("unheard-of/model")).toEqual([]);
    const elsewhere = await chat("a", modelHosts("openrouter/z-ai/glm-5.3"));
    const own = await chat("b", []);
    const ok = "HTTP/1.1 200 Connection Established";
    const no = "HTTP/1.1 403 Forbidden";
    expect(await asked(elsewhere.tunnel.port, "openrouter.ai:443")).toBe(ok);
    expect(await asked(own.tunnel.port, "openrouter.ai:443")).toBe(no);
    for (const tunnel of [elsewhere.tunnel, own.tunnel]) {
      expect(await asked(tunnel.port, "api.vendor.example:443")).toBe(ok);
      for (const target of [
        "api.anthropic.com:443",
        "example.com:443",
        "openrouter.ai.evil.test:443",
        "openrouter.ai:80",
        "127.0.0.1:443",
        "localhost:443",
      ]) {
        expect(await asked(tunnel.port, target), target).toBe(no);
      }
    }
    await elsewhere.close();
    await own.close();
    await new Promise((resolve) => vendor.close(resolve));
  });
});

describe("what a program is started with", () => {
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
        hosts: [],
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
