import type { PrivacyStatus } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { deidentifyRulesUrl, latestOf, signInOptionsOf } from "./privacy-model";

const status = (fields: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: null,
  endpoint: null,
  vaultSize: 0,
  problem: null,
  profileAnswered: false,
  ...fields,
});

it("shows what a change answered with until the computer is read again", () => {
  const read = status();
  const changed = status({ mode: "off", active: false });
  // A change's answer is newer than what was read before it.
  expect(latestOf(read, { value: changed, over: read })).toBe(changed);
  // Read again, the computer's own answer is the truth, whatever it says.
  const reread = status({ mode: "unconfigured", active: false });
  expect(latestOf(reread, { value: changed, over: read })).toBe(reread);
  // A change made before anything was read still shows.
  expect(latestOf(null, { value: changed, over: null })).toBe(changed);
  expect(latestOf(read, null)).toBe(read);
});

it("finds a folder's never-hide list beside the computer's typed privacy routes", () => {
  expect(deidentifyRulesUrl("https://desk.example.ts.net:8443/api/privacy/status")).toBe(
    "https://desk.example.ts.net:8443/api/privacy/deidentify/workspace/rules",
  );
  // A relay's address carries a path of its own, which the route replaces whole.
  expect(deidentifyRulesUrl("http://127.0.0.1:3773/api/privacy/status?x=1")).toBe(
    "http://127.0.0.1:3773/api/privacy/deidentify/workspace/rules",
  );
});

it("opens a sign-in form on email when DoeDesk Cloud cannot be asked", () => {
  const legal = {
    terms: {
      version: "3",
      url: { en: "https://doedesk.com/terms", ar: "https://doedesk.com/ar/terms" },
    },
    privacy: {
      version: "2",
      url: { en: "https://doedesk.com/privacy", ar: "https://doedesk.com/ar/privacy" },
    },
  };
  expect(
    signInOptionsOf({
      ok: true,
      methods: ["phone", "email"],
      signUpAvailable: false,
      status: status({ legal }),
    }),
  ).toEqual({ methods: ["phone", "email"], signUpAvailable: false, legal });
  // The computer did not answer: there is no document to agree to yet.
  expect(signInOptionsOf(null)).toEqual({ methods: ["email"], signUpAvailable: true, legal: null });
  // DoeDesk Cloud refused: the form still opens, with the documents the computer last knew.
  expect(
    signInOptionsOf({ ok: false, methods: null, signUpAvailable: null, status: status({ legal }) }),
  ).toEqual({ methods: ["email"], signUpAvailable: true, legal });
});
