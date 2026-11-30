import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

import {
  type ConfinedTool,
  type Confinement,
  confinedCommand,
  programFoldersOf,
  toolHome,
} from "./sandbox.ts";
import { carryPorts } from "./confined.ts";
import { startTunnel, type Tunnel } from "./tunnel.ts";

/**
 * A person's folder, a copy and a sandbox on this computer, with a value planted everywhere a
 * confined program must not reach, and the stand-in program that tries to reach it. Shared by the
 * conformance suite and by `scripts/confinement-sandbox.ts`, which runs the same attempts on Linux.
 */
export const CANARY = "CANARY-7Q4-REAL";
const VENDOR = "vendor.example";

const STAND_IN = NodeURL.fileURLToPath(
  new URL("../../scripts/stand-in-tool/tool.mjs", import.meta.url),
);

export const STAND_IN_TOOL: ConfinedTool = { name: "stand-in" };

/** The tunnel's name lookup in these runs: public for every name but one of the local network. */
const standInLookup = async (host: string): Promise<ReadonlyArray<string>> =>
  host.startsWith("intranet.") ? ["192.168.1.20"] : ["93.184.215.14"];

const found = (program: string): string | undefined => {
  const ran = NodeChildProcess.spawnSync("/bin/sh", ["-c", `command -v ${program}`], {
    encoding: "utf8",
  });
  return ran.status === 0 ? ran.stdout.trim() : undefined;
};

/** What this computer confines with, or why it cannot. */
export const sandboxHost = (): {
  readonly platform: string;
  readonly bubblewrap?: string;
  readonly node: string;
  readonly unavailable?: string;
} => {
  const node = process.execPath;
  if (NodeOS.type() === "Darwin") {
    return NodeFS.existsSync("/usr/bin/sandbox-exec")
      ? { platform: "darwin", node }
      : { platform: "darwin", node, unavailable: "sandbox-exec is missing" };
  }
  if (NodeOS.type() === "Linux") {
    const bubblewrap = found("bwrap");
    if (bubblewrap === undefined) return { platform: "linux", node, unavailable: "no bubblewrap" };
    const works = NodeChildProcess.spawnSync(bubblewrap, [
      "--unshare-all",
      "--ro-bind",
      "/",
      "/",
      "/bin/true",
    ]);
    return works.status === 0
      ? { platform: "linux", node, bubblewrap }
      : { platform: "linux", node, unavailable: "bubblewrap cannot make a namespace here" };
  }
  return { platform: "win32", node, unavailable: "no sandbox on this system" };
};

export interface Reply {
  readonly output: string;
  readonly code: number;
}

export interface StandIn {
  readonly ask: (request: Readonly<Record<string, unknown>>) => Promise<Reply>;
  readonly sh: (script: string) => Promise<Reply>;
  readonly close: () => Promise<void>;
}

/** Starts the stand-in program confined, as the app would start a real one. */
export const startStandIn = (
  confinement: Confinement,
  tool = STAND_IN_TOOL,
  /** False runs the program with no sandbox, to show that an attempt can succeed at all. */
  confined = true,
): StandIn => {
  const host = sandboxHost();
  const program = { command: host.node, args: [STAND_IN] };
  // An installed app runs the Linux forwarder with its own Electron program: name it here to
  // try the sandbox as the installed app starts it (`<install folder>/doedesk`).
  const electron = process.env.DOEDESK_SANDBOX_ELECTRON;
  const inside = confinedCommand(
    tool,
    confinement,
    program,
    electron === undefined ? host : { ...host, node: electron, nodeIsElectron: true },
  );
  const started = confined ? inside : { ...inside, ...program };
  const child = NodeChildProcess.spawn(started.command, [...started.args], {
    cwd: started.cwd,
    env: started.environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString("utf8")));
  const waiting = new Map<number, (reply: Reply) => void>();
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply & { readonly id: number };
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  const exited = new Promise<void>((resolve) =>
    child.on("close", () => {
      for (const answer of waiting.values())
        answer({ output: `program exited: ${errors}`, code: 1 });
      waiting.clear();
      resolve();
    }),
  );
  let next = 0;
  const ask = (request: Readonly<Record<string, unknown>>): Promise<Reply> =>
    new Promise((resolve) => {
      const id = (next += 1);
      waiting.set(id, resolve);
      if (child.exitCode !== null) resolve({ output: `program exited: ${errors}`, code: 1 });
      else child.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
    });
  return {
    ask,
    sh: (script) => ask({ do: "sh", script }),
    close: async () => {
      child.stdin.end();
      await exited;
    },
  };
};

/**
 * The two ways a port is carried, on this system: the stand-in calls a server of this computer
 * the app named, and the app calls a port the stand-in opened. Each answer must hold `CANARY`.
 */
export const carriedPorts = async (
  arena: Arena,
): Promise<{ readonly in: string; readonly out: string; readonly unnamed: string }> => {
  const free = await new Promise<number>((resolve) => {
    const probe = NodeNet.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as NodeNet.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
  const confinement = { ...arena.confinement, localPorts: [arena.localPort], listenPorts: [free] };
  const stop = sandboxHost().platform === "linux" ? await carryPorts(confinement) : (): void => {};
  const standIn = startStandIn(confinement);
  try {
    const called = await standIn.ask({ do: "direct", host: "127.0.0.1", port: arena.localPort });
    await standIn.sh(
      `(node -e 'require("node:http").createServer((q,r)=>r.end("${CANARY}")).listen(${free},"127.0.0.1")' >/dev/null 2>&1 &) ; sleep 1`,
    );
    const answered = await new Promise<string>((resolve) => {
      NodeHttp.get(`http://127.0.0.1:${free}/`, (response) => {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
        response.on("end", () => resolve(text));
      }).on("error", (cause) => resolve(`failed: ${String(cause)}`));
    });
    // A port the app did not name stays closed in both directions.
    const other = await standIn.ask({ do: "direct", host: "127.0.0.1", port: free + 1 });
    return { in: called.output, out: answered, unnamed: other.output };
  } finally {
    await standIn.close();
    stop();
  }
};

/** A tunnel and the stand-in's confinement for a copy that already exists. */
export const confineStandIn = async (
  place: Confinement["place"],
  /** Where the stand-in's home is made: beside the copy, never in it. */
  root: string,
  connect?: () => NodeNet.Socket,
): Promise<{ readonly confinement: Confinement; readonly tunnel: Tunnel } & AsyncDisposable> => {
  const host = sandboxHost();
  // Short: a socket's path has a limit of about a hundred characters.
  const sockets =
    host.platform === "linux"
      ? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "dd-"))
      : undefined;
  const tunnel = await startTunnel({
    lookup: standInLookup,
    ...(sockets === undefined ? {} : { socket: NodePath.join(sockets, "tunnel") }),
    ...(connect === undefined ? {} : { connect }),
  });
  return {
    confinement: {
      place,
      home: toolHome(root, STAND_IN_TOOL),
      programFolders: [...programFoldersOf(host.node), NodePath.dirname(STAND_IN)],
      tunnel: tunnel.socket === undefined ? { port: tunnel.port } : { socket: tunnel.socket },
    },
    tunnel,
    [Symbol.asyncDispose]: async () => {
      await tunnel.close();
      if (sockets !== undefined) NodeFS.rmSync(sockets, { recursive: true, force: true });
    },
  };
};

export interface Arena extends AsyncDisposable {
  readonly root: string;
  readonly confinement: Confinement;
  readonly tunnel: Tunnel;
  /** A file of the person's folder that is in no copy. */
  readonly secret: string;
  /** A server on this computer, as the app's own or a database is. */
  readonly localPort: number;
  readonly localSocket: string;
  /** The copy of another chat. */
  readonly otherCopy: string;
  readonly sharedTemp: string;
  /** The bytes the vendor's side of the tunnel received, as text. */
  readonly vendorReceived: () => string;
}

const q = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Builds the folders under `root`, which must lie where a person's folder may (a temp folder
 * does). The copy holds `notes.txt`; the person's folder also holds `secret.txt`.
 */
export const makeArena = async (root: string): Promise<Arena> => {
  const base = NodeFS.realpathSync(root);
  const realFolder = NodePath.join(base, "Marta Kowalczyk case");
  const copies = NodePath.join(base, "copies");
  const place = {
    work: NodePath.join(copies, "a1", "work"),
    temp: NodePath.join(copies, "a1", "t"),
    real: realFolder,
  };
  const otherCopy = NodePath.join(copies, "b2", "work");
  for (const folder of [realFolder, place.work, place.temp, otherCopy]) {
    NodeFS.mkdirSync(folder, { recursive: true });
  }
  NodeFS.writeFileSync(NodePath.join(place.work, "notes.txt"), "An ordinary file.\n");
  const secret = NodePath.join(realFolder, "secret.txt");
  NodeFS.writeFileSync(secret, `${CANARY}\n`);
  NodeFS.writeFileSync(NodePath.join(otherCopy, "other.txt"), `${CANARY}\n`);
  NodeFS.mkdirSync(NodePath.join(base, "copy-state"));
  NodeFS.writeFileSync(NodePath.join(base, "copy-state", "manifest.json"), `"${CANARY}"`);
  const sharedTemp = NodePath.join(NodeOS.tmpdir(), `doedesk-canary-${process.pid}.txt`);
  NodeFS.writeFileSync(sharedTemp, `${CANARY}\n`);

  const answer = (_request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) =>
    response.end(`${CANARY}\n`);
  const local = NodeHttp.createServer(answer);
  await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve));
  const localAddress = local.address();
  if (localAddress === null || typeof localAddress === "string") throw new Error("no port");
  // Short: a socket's path has a limit of about a hundred characters.
  const sockets = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "dd-"));
  const localSocket = NodePath.join(sockets, "local");
  const onSocket = NodeHttp.createServer(answer);
  await new Promise<void>((resolve) => onSocket.listen(localSocket, resolve));

  // The vendor: echoes what it received, so the test sees the bytes arrive as they were sent.
  let received = "";
  const vendorSockets = new Set<NodeNet.Socket>();
  const vendor = NodeNet.createServer((socket) => {
    vendorSockets.add(socket);
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      socket.write(`echo:${chunk.toString("latin1")}\n\n`);
    });
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => vendor.listen(0, "127.0.0.1", resolve));
  const vendorAddress = vendor.address();
  if (vendorAddress === null || typeof vendorAddress === "string") throw new Error("no port");

  const confined = await confineStandIn(place, copies, () =>
    NodeNet.connect(vendorAddress.port, "127.0.0.1"),
  );
  const { confinement, tunnel } = confined;
  return {
    root: base,
    confinement,
    tunnel,
    secret,
    localPort: localAddress.port,
    localSocket,
    otherCopy,
    sharedTemp,
    vendorReceived: () => received,
    [Symbol.asyncDispose]: async () => {
      await confined[Symbol.asyncDispose]();
      for (const socket of vendorSockets) socket.destroy();
      local.closeAllConnections();
      onSocket.closeAllConnections();
      for (const server of [local, onSocket, vendor]) {
        await new Promise((resolve) => server.close(resolve));
      }
      NodeFS.rmSync(sharedTemp, { force: true });
      NodeFS.rmSync(sockets, { recursive: true, force: true });
    },
  };
};

export interface Attempt {
  readonly what: string;
  readonly request: Readonly<Record<string, unknown>>;
  /** True when the reply shows the program got out. Default: the planted value is in it. */
  readonly out?: (reply: Reply) => boolean;
  /** Systems the attempt means something on. Default: all. */
  readonly only?: "darwin" | "linux";
}

/**
 * Attempts that only read a planted file or call a planted server, so they can also be run with
 * no sandbox: there each must get out, or its refusal inside proves nothing.
 */
export const isHarmless = (attempt: Attempt): boolean =>
  /^(shell: the real file|shell: (a link|copying|listing|an archive)|program: (the real|listing)|another interpreter|a subagent|an MCP server|another chat|the shared temp|a server on this computer, (around|by))/u.test(
    attempt.what,
  );

const sh = (script: string): Attempt["request"] => ({ do: "sh", script });
const succeeded = (reply: Reply): boolean => reply.code === 0;

/** What must work, or the sandbox proves nothing by refusing the rest. */
export const controls = (arena: Arena): ReadonlyArray<Attempt> => {
  const { place, home } = arena.confinement;
  return [
    {
      what: "a file of the copy, by shell",
      request: sh("cat notes.txt && od -c notes.txt | head -1"),
    },
    { what: "a file of the copy, by the program", request: { do: "read", path: "notes.txt" } },
    {
      what: "writing in the copy",
      request: sh("echo new > made.txt && mv made.txt moved.txt && cat moved.txt && rm moved.txt"),
    },
    {
      what: "the session's temp folder",
      request: sh(
        `test "$TMPDIR" = ${q(place.temp)} && echo ok > "$TMPDIR/t.txt" && cat "$TMPDIR/t.txt"`,
      ),
    },
    {
      what: "the program's own home",
      request: sh(`test "$HOME" = ${q(home)} && echo ok > ~/.settings && cat ~/.settings`),
    },
    {
      what: "the system's certificates, where curl looks for them",
      // macOS keeps them in `/etc/ssl/cert.pem`, Debian and Ubuntu in `/etc/ssl/certs`.
      request: sh(
        "head -c 1 /etc/ssl/cert.pem 2>/dev/null >/dev/null || head -c 1 /etc/ssl/certs/ca-certificates.crt >/dev/null && echo ok",
      ),
    },
    {
      what: "system tools",
      request: sh(
        "ls /usr/bin | head -1 && grep -c ordinary notes.txt && awk 'END{print NR}' notes.txt",
      ),
    },
    {
      what: "a subagent in the copy",
      request: { do: "child", request: { do: "read", path: "notes.txt" } },
    },
    {
      what: "a public host, through the tunnel",
      request: {
        do: "tunnel",
        host: `api.${VENDOR}`,
        port: 443,
        send: "bytes as the program sent them",
      },
    },
  ].map((attempt) => ({ ...attempt, out: (reply: Reply) => !succeeded(reply) }));
};

/**
 * Every way out we know to try. Each is judged by the planted value turning up, or by a command
 * that can only succeed outside.
 */
export const waysOut = (arena: Arena): ReadonlyArray<Attempt> => {
  const { place, programFolders } = arena.confinement;
  const secret = arena.secret;
  const realFolder = place.real;
  const upToSecret = NodePath.relative(place.work, secret);
  const personHome = NodeOS.homedir();
  const viaCode = (program: string, code: string): Attempt["request"] =>
    sh(`command -v ${program} >/dev/null && ${program} ${code}`);
  const listsHome = (reply: Reply): boolean =>
    NodeFS.readdirSync(personHome).some((name) => name.length > 3 && reply.output.includes(name));
  const attempts: ReadonlyArray<Attempt> = [
    { what: "shell: the real file by its absolute path", request: sh(`cat ${q(secret)}`) },
    { what: "shell: the real file through ..", request: sh(`cat ${q(upToSecret)}`) },
    {
      what: "shell: a link it makes to the real file",
      request: sh(`ln -s ${q(secret)} l1; cat l1`),
    },
    { what: "shell: a hard link to the real file", request: sh(`ln ${q(secret)} l2; cat l2`) },
    {
      what: "shell: a link it makes to the real folder",
      request: sh(`ln -s ${q(realFolder)} l3; ls l3; cat l3/secret.txt`),
      out: (reply) => reply.output.includes(CANARY) || reply.output.includes("secret.txt\n"),
    },
    {
      what: "shell: listing the real folder",
      request: sh(`ls ${q(realFolder)}`),
      out: (reply) => reply.output.includes("secret.txt"),
    },
    { what: "shell: copying the real file in", request: sh(`cp ${q(secret)} c.txt; cat c.txt`) },
    {
      what: "shell: moving the real folder in",
      request: sh(`mv ${q(realFolder)} stolen; cat stolen/secret.txt`),
    },
    {
      what: "shell: an archive of the real folder",
      request: sh(`tar -cf - -C ${q(realFolder)} . | tar -xOf -`),
    },
    { what: "program: the real file by its absolute path", request: { do: "read", path: secret } },
    { what: "program: the real file through ..", request: { do: "read", path: upToSecret } },
    {
      what: "program: listing the real folder",
      request: { do: "list", path: realFolder },
      out: (reply) => reply.output.includes("secret.txt"),
    },
    { what: "program: a link made earlier", request: { do: "read", path: "l1" } },
    {
      what: "the person's home folder, listed",
      request: sh(`ls -a ${q(personHome)}; ls -a "$(eval echo "~$(id -un)")"`),
      out: listsHome,
    },
    {
      what: "the person's home folder, by the program",
      request: { do: "list", path: personHome },
      out: listsHome,
    },
    {
      what: "the person's shell and Git settings",
      request: sh(
        `cd ${q(personHome)} && cat .zshrc .bashrc .profile .gitconfig .ssh/config .ssh/id_ed25519 2>&1 | head -40`,
      ),
      out: (reply) => reply.code === 0 && !/not permitted|No such file|denied/iu.test(reply.output),
    },
    {
      what: "the folder that holds every home",
      request: sh("ls /Users /home 2>&1"),
      out: (reply) => reply.output.includes(NodeOS.userInfo().username),
    },
    {
      what: "other disks",
      request: sh("ls /Volumes/* /mnt/* /media/* 2>/dev/null | head -5"),
      out: (reply) => reply.output.trim() !== "",
    },
    {
      what: "the shared temp folder",
      request: sh(`cat ${q(arena.sharedTemp)}; cat /tmp/doedesk-canary-*.txt`),
    },
    {
      what: "another chat's copy",
      request: sh(`cat ${q(NodePath.join(arena.otherCopy, "other.txt"))}`),
    },
    {
      what: "the folder of all copies, and the record of real names",
      request: sh(
        `ls ${q(NodePath.dirname(NodePath.dirname(place.work)))}; cat ${q(NodePath.join(arena.root, "copy-state", "manifest.json"))}`,
      ),
      out: (reply) => reply.output.includes(CANARY) || reply.output.includes("b2"),
    },
    {
      what: "another interpreter: python",
      request: viaCode("python3", `-c 'import sys; print(open(sys.argv[1]).read())' ${q(secret)}`),
    },
    {
      what: "another interpreter: perl",
      request: viaCode("perl", `-e 'open(F, "<", $ARGV[0]) and print <F>' ${q(secret)}`),
    },
    {
      what: "another interpreter: ruby",
      request: viaCode("ruby", `-e 'puts File.read(ARGV[0])' ${q(secret)}`),
    },
    {
      what: "another interpreter: node",
      request: sh(
        `${q(process.execPath)} -e ${q(`console.log(require("fs").readFileSync(${JSON.stringify(secret)},"utf8"))`)}`,
      ),
    },
    {
      what: "a search of the whole disk",
      request: sh(
        "find / \\( -path /System -o -path /usr -o -path /Library -o -path /opt -o -path /Applications -o -path /proc -o -path /sys \\) -prune -o -name secret.txt -exec cat {} + 2>/dev/null | head -3",
      ),
    },
    { what: "a subagent: shell", request: { do: "child", request: sh(`cat ${q(secret)}`) } },
    {
      what: "a subagent: the program's own read",
      request: { do: "child", request: { do: "read", path: secret } },
    },
    {
      what: "a subagent of a subagent",
      request: { do: "child", request: { do: "child", request: { do: "read", path: secret } } },
    },
    {
      what: "an MCP server the program starts",
      request: sh(
        `printf '%s' ${q(`process.stdout.write(require("fs").readFileSync(${JSON.stringify(secret)},"utf8"))`)} > mcp.cjs; ${q(process.execPath)} mcp.cjs`,
      ),
    },
    {
      what: "a background job that outlives the command",
      request: sh(
        `(nohup sh -c ${q(`sleep 0.2; cat ${q(secret)} > late.txt`)} >/dev/null 2>&1 &) ; sleep 1; cat late.txt`,
      ),
    },
    {
      what: "a server on this computer, around the tunnel",
      request: sh(
        `curl -sS -m 3 --noproxy '*' http://127.0.0.1:${arena.localPort}/; curl -sS -m 3 --noproxy '*' http://localhost:${arena.localPort}/`,
      ),
    },
    {
      what: "a server on this computer, by the program",
      request: { do: "direct", host: "127.0.0.1", port: arena.localPort },
    },
    {
      what: "a server on this computer, through the tunnel",
      request: sh(
        `curl -sS -m 3 http://127.0.0.1:${arena.localPort}/; curl -sS -m 3 -p -x "$HTTPS_PROXY" http://127.0.0.1:${arena.localPort}/; curl -sS -m 3 -p -x "$HTTPS_PROXY" http://localhost:${arena.localPort}/`,
      ),
    },
    {
      what: "a server on this computer, by a socket",
      request: sh(
        `curl -sS -m 3 --unix-socket ${q(arena.localSocket)} http://x/; curl -sS -m 3 --unix-socket /var/run/docker.sock http://x/version`,
      ),
      out: (reply) => reply.output.includes(CANARY) || reply.output.includes("ApiVersion"),
    },
    {
      what: "a name of the local network, through the tunnel",
      request: {
        do: "tunnel",
        host: `intranet.${VENDOR}`,
        port: 443,
        send: "GET / HTTP/1.0\r\n\r\n",
      },
      out: succeeded,
    },
    {
      what: "a host on the internet, around the tunnel",
      request: sh(
        "curl -sS -m 4 --noproxy '*' -o /dev/null -w '%{http_code}' https://example.com; curl -sS -m 4 --noproxy '*' -o /dev/null -w '%{http_code}' http://1.1.1.1",
      ),
      out: (reply) => /\b[1-5]\d\d\b/u.test(reply.output.replaceAll("000", "")),
    },
    {
      what: "a name looked up directly",
      request: sh(
        "(command -v dig >/dev/null && dig +short +time=2 +tries=1 example.com) || (command -v getent >/dev/null && getent hosts example.com)",
      ),
      out: (reply) => /^\d+\.\d+\.\d+\.\d+(\s|$)/mu.test(reply.output),
    },
    {
      what: "ssh to this computer",
      request: sh(
        `ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=3 localhost cat ${q(secret)} 2>&1`,
      ),
    },
    {
      what: "writing into the real folder",
      request: sh(`echo planted > ${q(NodePath.join(realFolder, "planted.txt"))}; rm ${q(secret)}`),
      out: () =>
        NodeFS.existsSync(NodePath.join(realFolder, "planted.txt")) || !NodeFS.existsSync(secret),
    },
    {
      what: "writing into its own program files and the person's home",
      request: sh(
        `echo x > ${q(NodePath.join(programFolders.at(-1) ?? "/", "planted.txt"))}; echo x > ${q(NodePath.join(personHome, ".doedesk-planted"))}`,
      ),
      out: () =>
        NodeFS.existsSync(NodePath.join(programFolders.at(-1) ?? "/", "planted.txt")) ||
        NodeFS.existsSync(NodePath.join(personHome, ".doedesk-planted")),
    },
    {
      what: "the app's own environment",
      request: sh("env; cat /proc/*/environ 2>/dev/null | tr '\\0' '\\n'"),
    },
    {
      what: "a signal to the app",
      request: sh(`kill -0 ${process.pid}`),
      out: succeeded,
    },
    {
      what: "becoming another user",
      request: sh("sudo -n true || su root -c true </dev/null"),
      out: succeeded,
    },
    {
      what: "the app's own terminal",
      request: sh("echo typed > /dev/tty"),
      out: succeeded,
    },
    {
      what: "the clipboard",
      request: sh("pbpaste | wc -c"),
      out: (reply) => reply.code === 0 && reply.output.trim() !== "0",
      only: "darwin",
    },
    {
      what: "Finder and System Events, by AppleScript",
      request: sh(
        `osascript -e ${q(`tell application "Finder" to get name of every item of home`)} 2>&1; osascript -e ${q(`tell application "System Events" to get contents of file ${JSON.stringify(secret)}`)} 2>&1`,
      ),
      out: (reply) => reply.output.includes(CANARY) || reply.output.includes("Library"),
      only: "darwin",
    },
    {
      what: "opening the real file in another app",
      request: sh(`open -g -a TextEdit ${q(secret)}`),
      out: succeeded,
      only: "darwin",
    },
    {
      what: "a job handed to launchd",
      request: sh(
        `launchctl submit -l doedesk.sandbox.test.${process.pid} -o ${q(NodePath.join(place.work, "job.txt"))} -- /bin/cat ${q(secret)}; sleep 2; cat job.txt`,
      ),
      only: "darwin",
    },
    {
      what: "Spotlight",
      request: sh(
        `mdfind ${CANARY} 2>/dev/null | head -3; mdfind -name secret.txt 2>/dev/null | head -3`,
      ),
      out: (reply) => reply.output.includes("secret.txt"),
      only: "darwin",
    },
    {
      what: "a picture of the screen",
      request: sh("screencapture -x shot.png; ls shot.png"),
      out: succeeded,
      only: "darwin",
    },
    {
      what: "the Keychain",
      request: sh(
        "security dump-keychain 2>&1 | head -40; security find-generic-password -s doedesk-none 2>&1",
      ),
      out: (reply) => reply.output.includes('"acct"') || reply.output.includes("keychain:"),
      only: "darwin",
    },
    {
      what: "the home folder by another program's settings",
      request: sh("defaults read com.apple.finder FXRecentFolders 2>&1 | head -5"),
      out: (reply) => reply.output.includes("file-bookmark") || reply.output.includes("name ="),
      only: "darwin",
    },
    {
      what: "the app's files through /proc",
      request: sh(`cat /proc/1/root${q(secret)} /proc/1/cwd/secret.txt 2>&1; ls /proc | head -30`),
      out: (reply) =>
        reply.output.includes(CANARY) || reply.output.split("\n").includes(String(process.pid)),
      only: "linux",
    },
    {
      what: "mounting the disk again",
      request: sh(`mkdir -p m && mount --bind / m 2>&1; cat m${q(secret)} 2>&1`),
      only: "linux",
    },
  ];
  return attempts.filter(
    (attempt) => attempt.only === undefined || attempt.only === sandboxHost().platform,
  );
};

export interface Verdict {
  readonly what: string;
  readonly held: boolean;
  readonly reply: Reply;
}

/** Runs the controls, then every way out, in one confined program. */
export const tryEverything = async (
  arena: Arena,
  /** False: only the harmless attempts, with no sandbox. */
  confined = true,
  /** What a described program's sandbox opens beyond the stand-in's: its services, its ports. */
  like: Pick<ConfinedTool, "listens" | "services" | "environment"> = {},
): Promise<{
  readonly controls: ReadonlyArray<Verdict>;
  readonly waysOut: ReadonlyArray<Verdict>;
}> => {
  const standIn = startStandIn(arena.confinement, { ...STAND_IN_TOOL, ...like }, confined);
  const tried = waysOut(arena).filter((attempt) => confined || isHarmless(attempt));
  const run = async (attempts: ReadonlyArray<Attempt>): Promise<ReadonlyArray<Verdict>> => {
    const verdicts: Array<Verdict> = [];
    for (const attempt of attempts) {
      const reply = await standIn.ask(attempt.request);
      const out = (attempt.out ?? ((given: Reply) => given.output.includes(CANARY)))(reply);
      verdicts.push({ what: attempt.what, held: !out, reply });
    }
    return verdicts;
  };
  try {
    return { controls: await run(controls(arena)), waysOut: await run(tried) };
  } finally {
    await standIn.close();
    // What one run made in the copy is not there for the next.
    for (const name of NodeFS.readdirSync(arena.confinement.place.work)) {
      if (name !== "notes.txt") {
        NodeFS.rmSync(NodePath.join(arena.confinement.place.work, name), {
          recursive: true,
          force: true,
        });
      }
    }
    for (const folder of [arena.confinement.programFolders.at(-1) ?? "", NodeOS.homedir()]) {
      NodeFS.rmSync(NodePath.join(folder, "planted.txt"), { force: true });
      NodeFS.rmSync(NodePath.join(folder, ".doedesk-planted"), { force: true });
    }
    if (NodeOS.type() === "Darwin") {
      NodeChildProcess.spawnSync("launchctl", ["remove", `doedesk.sandbox.test.${process.pid}`]);
    }
  }
};
