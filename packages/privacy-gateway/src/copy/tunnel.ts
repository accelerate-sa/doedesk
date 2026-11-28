import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

/**
 * The only way to the network for a confined program: it connects to a host on its list and
 * passes bytes both ways untouched. It holds no certificate, so the program's own TLS runs end
 * to end. Any other host, plain HTTP, and an address in place of a name are refused.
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
  /** Host names. A name also allows its subdomains. */
  readonly hosts: ReadonlyArray<string>;
  /** Listen on this socket path, for a sandbox that has no network of the computer's. */
  readonly socket?: string;
  /** Where a host is connected to. Tests point it at a server of their own. */
  readonly connect?: (host: string, port: number) => NodeNet.Socket;
}

export const isAllowedHost = (hosts: ReadonlyArray<string>, host: string): boolean => {
  const name = host.toLowerCase().replace(/\.$/u, "");
  // An address names no vendor, and may be this computer or one on the office network.
  if (NodeNet.isIP(name.replace(/^\[|\]$/gu, "")) !== 0) return false;
  return hosts.some((allowed) => name === allowed || name.endsWith(`.${allowed}`));
};

export const startTunnel = async (options: TunnelOptions): Promise<Tunnel> => {
  const connected: Array<string> = [];
  const refused: Array<string> = [];
  const open = new Set<NodeNet.Socket>();
  const server = NodeHttp.createServer((request, response) => {
    // Plain HTTP would pass through here in the clear, and is no part of a vendor's API.
    refused.push(request.url ?? "");
    response.writeHead(405).end();
  });
  server.on("clientError", (_cause, socket) => socket.destroy());
  server.on("connect", (request, client: NodeNet.Socket, head: Buffer) => {
    // A program that drops a refused connection must not take the tunnel down with it.
    client.on("error", () => client.destroy());
    const target = request.url ?? "";
    const at = target.lastIndexOf(":");
    const host = target.slice(0, at);
    const port = Number(target.slice(at + 1));
    if (at === -1 || port !== 443 || !isAllowedHost(options.hosts, host)) {
      refused.push(target);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = options.connect?.(host, port) ?? NodeNet.connect(port, host);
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
