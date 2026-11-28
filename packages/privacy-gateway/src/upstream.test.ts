import { expect, it } from "vite-plus/test";

import { makeProxy } from "./proxy.testkit.ts";
import { fetchThrough, ProxyError, readHostNetwork } from "./upstream.ts";

it("reads the person's proxy, and the hosts they keep off it", () => {
  const network = readHostNetwork({
    https_proxy: "http://ada:s%40cret@proxy.corp:3128",
    HTTP_PROXY: "proxy.corp:8080",
    NO_PROXY: "localhost, .internal.corp,build.corp:8443,10.0.0.5",
  });
  expect(network.proxyFor("api.anthropic.com", 443, true)?.href).toBe(
    "http://ada:s%40cret@proxy.corp:3128/",
  );
  expect(network.proxyFor("example.com", 80, false)?.href).toBe("http://proxy.corp:8080/");
  const direct: ReadonlyArray<readonly [string, number]> = [
    ["localhost", 3000],
    ["wiki.internal.corp", 443],
    ["internal.corp", 443],
    ["build.corp", 8443],
    ["10.0.0.5", 443],
  ];
  for (const [host, port] of direct) {
    expect(network.proxyFor(host, port, true), host).toBeUndefined();
  }
  // Another port of an exempted `host:port`, and a name that only ends the same way.
  expect(network.proxyFor("build.corp", 443, true)).toBeDefined();
  expect(network.proxyFor("notinternal.corp", 443, true)).toBeDefined();

  expect(readHostNetwork({}).proxyFor("example.com", 443, true)).toBeUndefined();
  expect(readHostNetwork({ ALL_PROXY: "socks5://127.0.0.1:1080" }).proxyFor("a.b", 443, true)).toBe(
    undefined,
  );
  expect(
    readHostNetwork({ HTTPS_PROXY: "http://p:1", NO_PROXY: "*" }).proxyFor("a.b", 443, true),
  ).toBeUndefined();
});

it("says in plain words what the person's proxy did when it turns a call away", async () => {
  await using signIn = await makeProxy({ answer: 407, credentials: "" });
  const asks = fetchThrough(readHostNetwork({ HTTPS_PROXY: `http://127.0.0.1:${signIn.port}` }));
  const refused = await asks("https://detect.test/v1/detect").catch((cause: unknown) => cause);
  expect(refused).toBeInstanceOf(ProxyError);
  expect(refused).toMatchObject({
    kind: "signIn",
    message: `The proxy this computer is set to use (127.0.0.1:${signIn.port}) asks for a user name and password, and DoeDesk was given none. Put them in the proxy address, as in http://name:password@127.0.0.1:${signIn.port}, and start DoeDesk again.`,
  });

  await using forbids = await makeProxy({ answer: 403 });
  const blocked = await fetchThrough(readHostNetwork({ HTTPS_PROXY: forbids.url.href }))(
    "https://detect.test/v1/detect",
  ).catch((cause: unknown) => cause);
  expect(blocked).toMatchObject({
    kind: "refused",
    message: `The proxy this computer is set to use (127.0.0.1:${forbids.port}) refused the connection to detect.test (it answered 403).`,
  });
});
