/**
 * Runs inside the Linux sandbox: `node -e <this> -- <what to carry, as JSON> <program> [args]`.
 * Text, not a file: a packaged app has no file of the server's own for a sandbox to bind.
 * `tunnel` and `in` are loopback ports passed to the app's sockets, `out` the other way round;
 * `environment` sets or removes (`null`) variables for the program alone.
 */
export const SANDBOX_FORWARDER = `
"use strict";
// doedesk-sandbox-forwarder
const NodeChildProcess = require("node:child_process");
const NodeFS = require("node:fs");
const NodeNet = require("node:net");

const [carriedText, program, ...args] = process.argv.slice(1);
if (carriedText === undefined || program === undefined) {
  console.error("usage: <what to carry, as JSON> <program> [arguments]");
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

Promise.all([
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
]).then(
  () => {
    const environment = { ...process.env };
    for (const [name, value] of Object.entries(carried.environment ?? {})) {
      if (value === null) delete environment[name];
      else environment[name] = value;
    }
    const child = NodeChildProcess.spawn(program, args, { stdio: "inherit", env: environment });
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
      process.on(signal, () => child.kill(signal));
    }
    child.on("error", (cause) => {
      console.error(String(cause));
      process.exit(127);
    });
    child.on("exit", (code, signal) => process.exit(signal === null ? (code ?? 1) : 1));
  },
  (cause) => {
    console.error(String(cause));
    process.exit(126);
  },
);
`;
