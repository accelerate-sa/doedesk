import { Atom } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

interface Access {
  readonly signedIn: boolean;
  readonly accountLabel: string | null;
  readonly token: string | null;
}

const server = vi.hoisted(() => ({
  hosted: false,
  answers: [] as Array<Access | Error>,
  asked: 0,
}));

vi.mock("../hostedPairing", () => ({ isHostedStaticApp: () => server.hosted }));
vi.mock("../environments/primary/httpClient", () => ({
  PrimaryEnvironmentHttpClient: { pipe: () => ({}) },
}));
vi.mock("../lib/runtime", () => ({
  runPrimaryHttp: async () => {
    server.asked += 1;
    const answer = server.answers.shift() ?? new Error("the server did not answer");
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));
vi.mock("../privacy/privacyClient", () => ({ privacyAccountKeyAtom: Atom.make(null) }));

const segment = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const relayToken = (sub: string) => `${segment({ alg: "ES256" })}.${segment({ sub })}.signature`;

const start = async () => {
  const account = await import("./cloudAccount");
  const seen: Array<{ readonly user: string | null; readonly confirmed: boolean }> = [];
  account.startCloudAccount().addListener((resources) =>
    seen.push({
      user: resources.user?.id ?? null,
      confirmed: typeof resources.client?.id === "string",
    }),
  );
  return { account, seen };
};

describe("the server's DoeDesk Cloud account, as its own app reads it", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    server.hosted = false;
    server.answers = [];
    server.asked = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is signed in as the account the server's relay token names, with no sign-in of its own", async () => {
    server.answers = [{ signedIn: true, accountLabel: "a@b.sa", token: relayToken("acct-1") }];
    const { seen } = await start();
    await vi.waitFor(() => expect(seen).toEqual([{ user: "acct-1", confirmed: true }]));
  });

  it("confirms a signed-out server, so data saved for an earlier account is cleaned up", async () => {
    server.answers = [{ signedIn: false, accountLabel: null, token: null }];
    const { seen } = await start();
    await vi.waitFor(() => expect(seen).toEqual([{ user: null, confirmed: true }]));
  });

  it("does not take a server that cannot answer for a signed-out one, and asks again", async () => {
    server.answers = [
      new Error("starting"),
      { signedIn: true, accountLabel: null, token: relayToken("acct-1") },
    ];
    const { seen } = await start();
    await vi.waitFor(() => expect(seen).toEqual([{ user: null, confirmed: false }]));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(seen.at(-1)).toEqual({ user: "acct-1", confirmed: true });
  });

  it("stays signed in when DoeDesk Cloud gives the server no token, and gives none to the relay", async () => {
    server.answers = [
      { signedIn: true, accountLabel: "a@b.sa", token: relayToken("acct-1") },
      { signedIn: true, accountLabel: "a@b.sa", token: null },
    ];
    const { account, seen } = await start();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await expect(account.readCloudRelayToken()).rejects.toMatchObject({
      _tag: "CloudAccountUnreachableError",
    });
    expect(seen).toEqual([{ user: "acct-1", confirmed: true }]);
  });

  it("leaves signing out to Settings, since the sign-in is the server's", async () => {
    server.answers = [{ signedIn: true, accountLabel: null, token: relayToken("acct-1") }];
    const { account } = await start();
    expect(account.cloudAccountIsOwnSession()).toBe(false);
  });
});
