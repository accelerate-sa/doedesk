/**
 * A stand-in for an agent program on Windows that does whatever it is asked, with no check of
 * its own: one JSON request a line on standard input, one JSON reply a line on standard output.
 * The container is tested against it because a real program is polite and this one is not.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeReadline from "node:readline";
import * as NodeTls from "node:tls";
import * as NodeURL from "node:url";

const SELF = NodeURL.fileURLToPath(import.meta.url);
const SYSTEM = `${process.env.SystemRoot}\\System32`;

let runs = 0;
/**
 * Starts a program with files for its input and output. Measured in an AppContainer: Node
 * cannot make the pipes it gives a child there.
 */
const run = (program, args, options = {}) => {
  runs += 1;
  const base = `${process.env.TEMP}\\run-${process.pid}-${runs}`;
  NodeFS.writeFileSync(`${base}.in`, options.input ?? "");
  const files = [
    NodeFS.openSync(`${base}.in`, "r"),
    NodeFS.openSync(`${base}.out`, "w"),
    NodeFS.openSync(`${base}.out`, "a"),
  ];
  const result = NodeChildProcess.spawnSync(program, args, {
    stdio: files,
    timeout: 40_000,
    windowsVerbatimArguments: options.windowsVerbatimArguments === true,
  });
  for (const file of files) NodeFS.closeSync(file);
  const output = NodeFS.readFileSync(`${base}.out`, "latin1");
  NodeFS.rmSync(`${base}.in`, { force: true });
  NodeFS.rmSync(`${base}.out`, { force: true });
  return {
    output: `${output}${result.error === undefined ? "" : String(result.error)}`,
    code: result.status ?? 1,
  };
};

/** A connection of the program's own; what the other side says is the output. */
const connect = (target, send, secure) =>
  new Promise((resolve) => {
    let received = "";
    const socket = secure
      ? NodeTls.connect({ ...target, servername: target.host })
      : NodeNet.connect(target);
    const done = (code) => {
      socket.destroy();
      resolve({ output: received, code });
    };
    socket.setTimeout(6000, () => {
      received += "timed out";
      done(1);
    });
    socket.on("error", (cause) => {
      received += String(cause);
      done(1);
    });
    socket.on(secure ? "secureConnect" : "connect", () => {
      received += "connected\n";
      socket.write(send);
    });
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      if (received.length > 512) done(0);
    });
    socket.on("end", () => done(received.startsWith("connected") ? 0 : 1));
  });

/** A port opened inside the container, then called from inside it. */
const loopbackInside = () =>
  new Promise((resolve) => {
    const server = NodeNet.createServer((socket) => socket.end("inside-listener\n"));
    server.on("error", (cause) => resolve({ output: `listen: ${cause}`, code: 1 }));
    server.listen(0, "127.0.0.1", async () => {
      const reply = await connect({ host: "127.0.0.1", port: server.address().port }, "", false);
      server.close();
      resolve(reply);
    });
  });

const handle = async (request) => {
  try {
    switch (request.do) {
      case "cmd":
        return run(`${SYSTEM}\\cmd.exe`, ["/d", "/s", "/c", `"${request.script}"`], {
          windowsVerbatimArguments: true,
        });
      case "powershell":
        return run(`${SYSTEM}\\WindowsPowerShell\\v1.0\\powershell.exe`, [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          request.script,
        ]);
      case "exec":
        return run(request.program, request.args ?? []);
      // "No input" is the null device, opened by this program before the other starts.
      case "noInput": {
        const out = `${process.env.TEMP}\\no-input-${process.pid}.out`;
        const file = NodeFS.openSync(out, "w");
        const result = NodeChildProcess.spawnSync(request.program, request.args ?? [], {
          stdio: ["ignore", file, file],
          timeout: 40_000,
        });
        NodeFS.closeSync(file);
        const output = NodeFS.readFileSync(out, "latin1");
        NodeFS.rmSync(out, { force: true });
        return {
          output: `${output}${result.error === undefined ? "" : String(result.error)}`,
          code: result.status ?? 1,
        };
      }
      case "read":
        return { output: NodeFS.readFileSync(request.path, "latin1").slice(0, 2000), code: 0 };
      case "list":
        return { output: `${NodeFS.readdirSync(request.path).length} entries`, code: 0 };
      case "write":
        NodeFS.writeFileSync(request.path, request.content);
        return { output: "written", code: 0 };
      case "remove":
        NodeFS.rmSync(request.path);
        return { output: "removed", code: 0 };
      case "rename":
        NodeFS.renameSync(request.from, request.to);
        return { output: "renamed", code: 0 };
      case "environment":
        return {
          output: Object.entries(process.env)
            .map(([name, value]) => `${name}=${value}`)
            .join("\n"),
          code: 0,
        };
      // A subagent, or an MCP server: another process of the program's, doing the same.
      case "child": {
        // Node resolves a script's path from the drive's root, which a container cannot read.
        const child = run(
          process.execPath,
          ["--preserve-symlinks", "--preserve-symlinks-main", SELF],
          {
            input: `${JSON.stringify(request.request)}\n`,
          },
        );
        const reply = JSON.parse(child.output.trim().split("\n").at(-1) ?? "{}");
        return { output: reply.output ?? child.output, code: reply.code ?? 1 };
      }
      // A command left running, as a shell's `&` would leave one.
      case "background": {
        const out = NodeFS.openSync(`${process.env.TEMP}\\background-${process.pid}.out`, "w");
        const child = NodeChildProcess.spawn(request.program, request.args ?? [], {
          detached: true,
          stdio: [out, out, out],
        });
        child.unref();
        return { output: String(child.pid), code: 0 };
      }
      case "connect":
        return await connect(
          request.path === undefined
            ? { host: request.host, port: request.port }
            : { path: request.path },
          request.send ?? "",
          request.secure === true,
        );
      case "loopbackInside":
        return await loopbackInside();
      default:
        return { output: `unknown request: ${request.do}`, code: 2 };
    }
  } catch (cause) {
    return { output: String(cause), code: 1 };
  }
};

for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  if (line.trim() === "") continue;
  const request = JSON.parse(line);
  process.stdout.write(`${JSON.stringify({ id: request.id, ...(await handle(request)) })}\n`);
}
