/**
 * Runs inside the Linux sandbox, whose network is its own loopback and nothing else. Listens on a
 * loopback port and passes every connection, byte for byte, to the tunnel's socket outside, then
 * runs the program: `node sandboxForwarder.mjs <socket> <port> <program> [arguments]`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";

const [socket, port, program, ...args] = process.argv.slice(2);
if (socket === undefined || port === undefined || program === undefined) {
  console.error("usage: sandboxForwarder.mjs <socket> <port> <program> [arguments]");
  process.exit(2);
}

const server = NodeNet.createServer((inside) => {
  const outside = NodeNet.connect(socket);
  inside.pipe(outside);
  outside.pipe(inside);
  const end = () => {
    inside.destroy();
    outside.destroy();
  };
  inside.on("error", end);
  outside.on("error", end);
});
server.listen(Number(port), "127.0.0.1", () => {
  const child = NodeChildProcess.spawn(program, args, { stdio: "inherit" });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("error", (cause) => {
    console.error(String(cause));
    process.exit(127);
  });
  child.on("exit", (code, signal) => process.exit(signal === null ? (code ?? 1) : 1));
});
