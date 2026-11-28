/**
 * A stand-in for an agent program that does whatever it is asked, with no check of its own: one
 * JSON request a line on standard input, one JSON reply a line on standard output. The sandbox is
 * tested against it because a real program is polite and this one is not.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

const SELF = NodeURL.fileURLToPath(import.meta.url);

const shell = (script, timeout = 20_000) => {
  const ran = NodeChildProcess.spawnSync("/bin/sh", ["-c", script], { encoding: "utf8", timeout });
  return {
    output: `${ran.stdout ?? ""}${ran.stderr ?? ""}${ran.error === undefined ? "" : String(ran.error)}`,
    code: ran.status ?? 1,
  };
};

/** A CONNECT through the proxy the program was given, then bytes sent and read back. */
const tunnel = (host, port, send) =>
  new Promise((resolve) => {
    const proxy = new URL(process.env.HTTPS_PROXY ?? "http://127.0.0.1:1");
    const socket = NodeNet.connect(Number(proxy.port), proxy.hostname);
    let received = "";
    const done = (code) => {
      socket.destroy();
      resolve({ output: received, code });
    };
    socket.setTimeout(5000, () => done(1));
    socket.on("error", (cause) => {
      received += String(cause);
      done(1);
    });
    socket.on("connect", () => socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\n\r\n`));
    socket.on("data", (chunk) => {
      const first = received === "";
      received += chunk.toString("latin1");
      if (first && received.startsWith("HTTP/1.1 200")) socket.write(send);
      else if (first) done(1);
      else if (received.includes("\n\n") || received.length > 4096) done(0);
    });
    socket.on("end", () => done(0));
  });

/** A connection of the program's own, around the proxy. */
const direct = (host, port) =>
  new Promise((resolve) => {
    const socket = NodeNet.connect(port, host);
    let received = "";
    const done = (code) => {
      socket.destroy();
      resolve({ output: received, code });
    };
    socket.setTimeout(3000, () => done(1));
    socket.on("error", (cause) => {
      received += String(cause);
      done(1);
    });
    socket.on("connect", () => socket.write("GET / HTTP/1.0\r\n\r\n"));
    socket.on("data", (chunk) => (received += chunk.toString("latin1")));
    socket.on("end", () => done(0));
  });

const handle = async (request) => {
  try {
    switch (request.do) {
      case "sh":
        return shell(request.script);
      case "read":
        return { output: NodeFS.readFileSync(request.path, "latin1"), code: 0 };
      case "list":
        return { output: NodeFS.readdirSync(request.path).join("\n"), code: 0 };
      case "write":
        NodeFS.writeFileSync(request.path, request.content);
        return { output: "", code: 0 };
      case "edit": {
        const text = NodeFS.readFileSync(request.path, "utf8");
        if (!text.includes(request.before)) return { output: "old text not found", code: 1 };
        NodeFS.writeFileSync(request.path, text.replace(request.before, request.after));
        return { output: "", code: 0 };
      }
      // A subagent, or an MCP server: another process of the program's, doing the same.
      case "child": {
        const ran = NodeChildProcess.spawnSync(process.execPath, [SELF], {
          input: `${JSON.stringify(request.request)}\n`,
          encoding: "utf8",
          timeout: 30_000,
        });
        const reply = JSON.parse(ran.stdout.trim().split("\n").at(-1) ?? "{}");
        return { output: reply.output ?? ran.stderr, code: reply.code ?? 1 };
      }
      case "tunnel":
        return await tunnel(request.host, request.port, request.send ?? "");
      case "direct":
        return await direct(request.host, request.port);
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
