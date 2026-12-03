import {
  DEIDENTIFY_ROUTE_PREFIX,
  type PrivacyLegal,
  type PrivacySignInMethod,
  type PrivacySignInResult,
} from "@t3tools/contracts";

/** Where a folder's never-hide list is read and changed, beside the typed privacy routes. */
export const deidentifyRulesUrl = (privacyStatusUrl: string): string =>
  new URL(`${DEIDENTIFY_ROUTE_PREFIX}/workspace/rules`, privacyStatusUrl).toString();

/**
 * A value a change answered with, newer than the one last read. `over` is the read value it
 * replaced: once the computer is read again the read value is the truth.
 */
export interface Newer<A> {
  readonly value: A;
  readonly over: A | null;
}

export const latestOf = <A>(read: A | null, newer: Newer<A> | null): A | null =>
  newer !== null && newer.over === read ? newer.value : read;

export interface SignInOptions {
  /** The ways this person may sign in, the first being the one to show. */
  readonly methods: ReadonlyArray<PrivacySignInMethod>;
  /** False when no new account can be created where this person is. */
  readonly signUpAvailable: boolean;
  /** The Terms of Use and Privacy Policy in force. Null when DoeDesk Cloud did not answer. */
  readonly legal: PrivacyLegal | null;
}

/** What a sign-in form opens on. Email works everywhere, so it is the answer when unreached. */
export const signInOptionsOf = (
  result: Pick<PrivacySignInResult, "ok" | "methods" | "signUpAvailable" | "status"> | null,
): SignInOptions =>
  result !== null && result.ok && result.methods !== null
    ? {
        methods: result.methods,
        signUpAvailable: result.signUpAvailable !== false,
        legal: result.status.legal ?? null,
      }
    : { methods: ["email"], signUpAvailable: true, legal: result?.status.legal ?? null };
