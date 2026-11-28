/**
 * Runs inside the Linux sandbox, whose network is its own loopback, then runs the program:
 * `node sandboxForwarder.mjs <what to carry, as JSON> <program> [arguments]`. `tunnel` and `in`
 * are loopback ports here passed to sockets the app holds; `out` is the other way round.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

const [carriedText, program, ...args] = process.argv.slice(2);
if (carriedText === undefined || program === undefined) {
  console.error("usage: sandboxForwarder.mjs <what to carry, as JSON> <program> [arguments]");
  process.exit(2);
}
const carried = JSON.parse(carriedText);

const pass = (from, connect) => {
  const to = connect();
  from.pipe(to);
  to.pipe(from);
  const end = () => {
    from.destroy();
    to.destroy();
  };
  from.on("error", end).on("close", end);
  to.on("error", end).on("close", end);
};

const listening = (server, ...where) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(...where, resolve);
  });

await Promise.all([
  ...[carried.tunnel, ...carried.in].map(({ port, socket }) =>
    listening(
      NodeNet.createServer((inside) => pass(inside, () => NodeNet.connect(socket))),
      port,
      "127.0.0.1",
    ),
  ),
  ...carried.out.map(({ port, socket }) => {
    NodeFS.rmSync(socket, { force: true });
    return listening(
      NodeNet.createServer((outside) => pass(outside, () => NodeNet.connect(port, "127.0.0.1"))),
      socket,
    );
  }),
]);

const child = NodeChildProcess.spawn(program, args, { stdio: "inherit" });
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("error", (cause) => {
  console.error(String(cause));
  process.exit(127);
});
child.on("exit", (code, signal) => process.exit(signal === null ? (code ?? 1) : 1));
