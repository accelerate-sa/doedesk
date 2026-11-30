import * as NodeDnsPromises from "node:dns/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

/**
 * A confined program's only way out: any public host, never this computer or the local network,
 * whose servers can hand out real files. The connection goes to the address that was checked.
 * It holds no certificate: TLS runs end to end. Plain HTTP is forwarded under the same check.
 */
export interface Tunnel {
  /** The port, or the socket's path when one was asked for. */
  readonly port: number;
  readonly socket: string | undefined;
  /** Hosts connected to, and hosts refused, as `host:port`. */
  readonly connected: ReadonlyArray<string>;
  readonly refused: ReadonlyArray<string>;
  readonly close: () => Promise<void>;
}

export interface TunnelOptions {
  /** Listen on this socket path, for a sandbox that has no network of the computer's. */
  readonly socket?: string;
  /** Where a checked address is connected to. Tests point it at a server of their own. */
  readonly connect?: (address: string, port: number) => NodeNet.Socket;
  /** How a name is looked up. Tests answer with addresses of their own. */
  readonly lookup?: (host: string) => Promise<ReadonlyArray<string>>;
}

const v4 = (address: string): ReadonlyArray<number> => address.split(".").map(Number);

const LOCAL_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
];

const v4Number = (address: string): number =>
  v4(address).reduce((sum, part) => sum * 256 + part, 0);

const inV4 = (address: string, [network, bits]: readonly [string, number]): boolean =>
  Math.floor(v4Number(address) / 2 ** (32 - bits)) ===
  Math.floor(v4Number(network) / 2 ** (32 - bits));

/** The 128 bits of an IPv6 address as eight numbers. */
const v6 = (address: string): ReadonlyArray<number> => {
  let text = address.toLowerCase();
  const tail = /(\d+\.\d+\.\d+\.\d+)$/u.exec(text)?.[1];
  if (tail !== undefined) {
    const [a = 0, b = 0, c = 0, d = 0] = v4(tail);
    text = `${text.slice(0, -tail.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", rest] = text.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = rest === undefined || rest === "" ? [] : rest.split(":");
  const zeros =
    rest === undefined ? [] : Array.from({ length: 8 - left.length - right.length }, () => "0");
  return [...left, ...zeros, ...right].map((part) => Number.parseInt(part, 16) || 0);
};

/** An address on the public internet: not this computer, not the local network. */
export const isPublicAddress = (address: string): boolean => {
  const bare = address.replace(/^\[|\]$/gu, "");
  const kind = NodeNet.isIP(bare);
  if (kind === 4) return !LOCAL_V4.some((range) => inV4(bare, range));
  if (kind !== 6) return false;
  const words = v6(bare);
  const [first = 0] = words;
  const embedded = (from: number) =>
    `${(words[from] ?? 0) >> 8}.${(words[from] ?? 0) & 255}.${(words[from + 1] ?? 0) >> 8}.${(words[from + 1] ?? 0) & 255}`;
  // An IPv4 address written as IPv6 (`::ffff:a.b.c.d`, NAT64 `64:ff9b::a.b.c.d`) is judged as IPv4.
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
    return isPublicAddress(embedded(6));
  }
  if (first === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((word) => word === 0)) {
    return isPublicAddress(embedded(6));
  }
  if (words.every((word) => word === 0)) return false;
  if (words.slice(0, 7).every((word) => word === 0) && words[7] === 1) return false;
  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8.
  return (first & 0xfe00) !== 0xfc00 && (first & 0xffc0) !== 0xfe80 && (first & 0xff00) !== 0xff00;
};

const ownAddresses = (): ReadonlySet<string> =>
  new Set(
    Object.values(NodeOS.networkInterfaces())
      .flat()
      .flatMap((entry) => (entry === undefined ? [] : [entry.address.toLowerCase()])),
  );

const systemLookup = async (host: string): Promise<ReadonlyArray<string>> =>
  (await NodeDnsPromises.lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/**
 * The address to connect to for a host, or undefined when any address it has is this
 * computer's or the local network's.
 */
export const publicAddressOf = async (
  host: string,
  lookup: (host: string) => Promise<ReadonlyArray<string>> = systemLookup,
): Promise<string | undefined> => {
  const name = host.replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  if (
    name === "" ||
    name.toLowerCase() === "localhost" ||
    name.toLowerCase().endsWith(".localhost")
  ) {
    return undefined;
  }
  let addresses: ReadonlyArray<string>;
  try {
    addresses = NodeNet.isIP(name) === 0 ? await lookup(name) : [name];
  } catch {
    return undefined;
  }
  const own = ownAddresses();
  const usable =
    addresses.length > 0 &&
    addresses.every((address) => isPublicAddress(address) && !own.has(address.toLowerCase()));
  // IPv4 first: a computer with no IPv6 route would wait on an IPv6 address until it timed out.
  return usable
    ? (addresses.find((address) => NodeNet.isIPv4(address)) ?? addresses[0])
    : undefined;
};

const splitTarget = (target: string): { host: string; port: number } | undefined => {
  const at = target.lastIndexOf(":");
  if (at === -1) return undefined;
  const port = Number(target.slice(at + 1));
  return Number.isInteger(port) && port > 0 && port < 65536
    ? { host: target.slice(0, at), port }
    : undefined;
};

const HOP_HEADERS = ["proxy-connection", "proxy-authorization", "connection", "keep-alive"];

export const startTunnel = async (options: TunnelOptions = {}): Promise<Tunnel> => {
  const connected: Array<string> = [];
  const refused: Array<string> = [];
  const open = new Set<NodeNet.Socket>();
  const lookup = options.lookup ?? systemLookup;
  const dial = (address: string, port: number): NodeNet.Socket =>
    options.connect?.(address, port) ?? NodeNet.connect(port, address);

  const server = NodeHttp.createServer((request, response) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "");
    } catch {
      response.writeHead(400).end();
      return;
    }
    const target = `${url.hostname}:${url.port === "" ? 80 : url.port}`;
    if (url.protocol !== "http:") {
      refused.push(target);
      response.writeHead(400).end();
      return;
    }
    void publicAddressOf(url.hostname, lookup).then((address) => {
      if (address === undefined) {
        refused.push(target);
        response.writeHead(403).end("This computer and the local network are closed.\n");
        return;
      }
      const headers = { ...request.headers };
      for (const name of HOP_HEADERS) delete headers[name];
      const upstream = NodeHttp.request({
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers,
        setHost: false,
        createConnection: () => dial(address, Number(url.port === "" ? 80 : url.port)),
      });
      upstream.on("response", (answer) => {
        connected.push(target);
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      upstream.on("error", () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      request.pipe(upstream);
    });
  });
  server.on("clientError", (_cause, socket) => socket.destroy());
  server.on("connect", (request, client: NodeNet.Socket, head: Buffer) => {
    // A program that drops a refused connection must not take the tunnel down with it.
    client.on("error", () => client.destroy());
    const target = request.url ?? "";
    const split = splitTarget(target);
    void (
      split === undefined ? Promise.resolve(undefined) : publicAddressOf(split.host, lookup)
    ).then((address) => {
      if (split === undefined || address === undefined) {
        refused.push(target);
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const upstream = dial(address, split.port);
      open.add(client).add(upstream);
      const end = () => {
        client.destroy();
        upstream.destroy();
        open.delete(client);
        open.delete(upstream);
      };
      client.on("error", end).on("close", end);
      upstream.on("error", end).on("close", end);
      upstream.on("connect", () => {
        connected.push(target);
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    if (options.socket === undefined) server.listen(0, "127.0.0.1", resolve);
    else server.listen(options.socket, resolve);
  });
  const address = server.address();
  return {
    port: address !== null && typeof address !== "string" ? address.port : 0,
    socket: options.socket,
    connected,
    refused,
    close: () =>
      new Promise((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};
