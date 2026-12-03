import { describe, expect, it } from "vite-plus/test";

import { cloudSessionEnded, createCloudAccountClient } from "./cloudAccount.ts";

interface Call {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

const cloud = (answers: ReadonlyArray<{ readonly status?: number; readonly body: unknown }>) => {
  const calls: Array<Call> = [];
  let next = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: headers.get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const answer = answers[next++];
    if (answer === undefined) throw new Error("offline");
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
  return {
    calls,
    client: createCloudAccountClient({
      client: "web",
      device: "DoeDesk in a browser",
      cloudUrl: "https://cloud.test/",
      fetch: fetchImpl,
    }),
  };
};

describe("createCloudAccountClient", () => {
  it("signs in with a phone code and names this device to DoeDesk Cloud", async () => {
    const { calls, client } = cloud([
      { body: { requestId: "req-1", resendIn: 30 } },
      { body: { token: "session-1", account: { id: "acct-1", phone: "+9665•••••12" } } },
    ]);
    expect(await client.startPhone({ phone: "+966500000012" })).toEqual({
      ok: true,
      value: { requestId: "req-1", resendIn: 30 },
    });
    expect(await client.verifyPhone({ requestId: "req-1", code: "123456" })).toEqual({
      ok: true,
      value: { token: "session-1", accountId: "acct-1", label: "+9665•••••12" },
    });
    expect(calls).toEqual([
      {
        url: "https://cloud.test/v1/auth/phone/start",
        method: "POST",
        authorization: null,
        body: { phone: "+966500000012", client: "web", device: "DoeDesk in a browser" },
      },
      {
        url: "https://cloud.test/v1/auth/phone/verify",
        method: "POST",
        authorization: null,
        body: { requestId: "req-1", code: "123456" },
      },
    ]);
  });

  it("waits on an emailed link until it is opened", async () => {
    const { client } = cloud([
      { body: { requestId: "req-2", pollSecret: "secret" } },
      { body: { status: "pending" } },
      {
        body: {
          status: "approved",
          token: "session-2",
          account: { id: "acct-2", email: "a@b.sa" },
        },
      },
    ]);
    const started = await client.startEmail({ email: "a@b.sa", locale: "ar" });
    expect(started).toEqual({ ok: true, value: { requestId: "req-2", pollSecret: "secret" } });
    const wait = { requestId: "req-2", pollSecret: "secret" };
    expect(await client.pollEmail(wait)).toEqual({ ok: true, value: null });
    expect(await client.pollEmail(wait)).toEqual({
      ok: true,
      value: { token: "session-2", accountId: "acct-2", label: "a@b.sa" },
    });
  });

  it("mints a relay token with the session and reads when it expires", async () => {
    const { calls, client } = cloud([{ body: { token: "jwt", expiresAt: 1_800_000_300 } }]);
    expect(await client.relayToken("session-1")).toEqual({
      ok: true,
      value: { token: "jwt", expiresAtMillis: 1_800_000_300_000 },
    });
    expect(calls[0]).toEqual({
      url: "https://cloud.test/v1/auth/token",
      method: "POST",
      authorization: "Bearer session-1",
      body: { audience: "doedesk-relay" },
    });
  });

  it("tells an ended session from an unreachable DoeDesk Cloud", async () => {
    const ended = cloud([
      { status: 401, body: { error: { code: "unauthenticated", message: "Sign in again." } } },
    ]);
    const refused = await ended.client.relayToken("stale");
    expect(refused).toEqual({
      ok: false,
      code: "unauthenticated",
      status: 401,
      message: "Sign in again.",
    });
    expect(refused.ok === false && cloudSessionEnded(refused)).toBe(true);

    const offline = await cloud([]).client.relayToken("session-1");
    expect(offline.ok === false && cloudSessionEnded(offline)).toBe(false);
    expect(offline).toMatchObject({ ok: false, status: null });
  });

  it("refuses a sign-in answer that carries no session or account", async () => {
    const { client } = cloud([{ body: { account: { id: "acct-1" } } }]);
    expect(await client.verifyPhone({ requestId: "req-1", code: "1" })).toMatchObject({
      ok: false,
      message: "DoeDesk Cloud sent an unexpected answer.",
    });
  });

  it("puts the method DoeDesk Cloud prefers first", async () => {
    const { client } = cloud([
      {
        body: {
          methods: ["email", "phone", "passkey"],
          default: "phone",
          signUp: { available: false },
        },
      },
    ]);
    expect(await client.signInOptions()).toEqual({
      ok: true,
      value: { methods: ["phone", "email"], signUpAvailable: false },
    });
  });
});
