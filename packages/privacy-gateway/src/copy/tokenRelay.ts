import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

/**
 * The relay a confined program's token command calls (`ConfinedTool.tokenCommand`): a socket in
 * the chat's own folder that answers each call with a fresh token from the app's token service,
 * which lies outside the sandbox. The program holds a token for as long as it uses it, never
 * what renews it. It speaks HTTP so that `curl`, on every Mac, can be the caller inside.
 */

/** The longest the token service may take: its own lock, a renewal and a start (`COMMAND_TIMEOUT_MS`). */
const BROKER_TIMEOUT = 80_000;
const MAX_RESPONSE = 64 * 1024;

const askBroker = (broker: string, request: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = NodeNet.createConnection(broker);
    let bytes = Buffer.alloc(0);
    const timer = setTimeout(
      () => fail(new Error("The token service did not answer.")),
      BROKER_TIMEOUT,
    );
    const fail = (cause: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(cause);
    };
    socket.once("connect", () => socket.write(`${request}\n`));
    socket.on("data", (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > MAX_RESPONSE)
        return fail(new Error("The token service's answer is too long."));
      const end = bytes.indexOf(10);
      if (end < 0) return;
      clearTimeout(timer);
      socket.destroy();
      try {
        const token = (JSON.parse(bytes.subarray(0, end).toString("utf8")) as { token?: unknown })
          .token;
        if (typeof token === "string" && token !== "") resolve(token);
        else reject(new Error("The token service gave no token."));
      } catch (cause) {
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });
    socket.once("error", fail);
    socket.once("close", () => fail(new Error("The token service closed the connection.")));
  });

const answer = (socket: NodeNet.Socket, status: string, body: string): void => {
  socket.end(
    `HTTP/1.0 ${status}\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
};

/** Listens on `socket` until the returned function is called. */
export const startTokenRelay = async (
  socket: string,
  broker: string,
  request: string,
): Promise<() => void> => {
  NodeFS.rmSync(socket, { force: true });
  const open = new Set<NodeNet.Socket>();
  const server = NodeNet.createServer((caller) => {
    open.add(caller);
    caller.on("error", () => {}).once("close", () => open.delete(caller));
    // The caller's request is read only for its arrival: every call asks for the one token.
    caller.once("data", () => {
      askBroker(broker, request).then(
        (token) => answer(caller, "200 OK", token),
        () => answer(caller, "502 Bad Gateway", ""),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  NodeFS.chmodSync(socket, 0o600);
  return () => {
    server.close();
    for (const caller of open) caller.destroy();
    NodeFS.rmSync(socket, { force: true });
  };
};

/**
 * The caller inside the Linux sandbox, for `node -e <this> <socket>`: Linux has no `curl` on every
 * computer, and the sandbox always holds the Node.js its forwarder runs with. Prints the token.
 */
export const TOKEN_CLIENT = `
"use strict";
const request = require("node:http").get(
  { socketPath: process.argv[1], path: "/token", timeout: ${BROKER_TIMEOUT + 5_000} },
  (response) => {
    if (response.statusCode !== 200) process.exit(1);
    response.pipe(process.stdout);
  },
);
request.on("error", () => process.exit(1));
request.on("timeout", () => process.exit(1));
`;
