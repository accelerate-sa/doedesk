import { isOfferedProviderDriver } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/**
 * Words for how DoeDesk connects to each AI company. Kept in one place so that the chat, Settings
 * and the provider warnings say the same thing. The copy rule: each sentence says who does what
 * to what.
 */
export interface ProviderWords {
  // Each may be a `msg()` string; resolve with `resolveProviderWords` before showing one.
  /** What the user picks in the app: "Claude". */
  readonly name: string;
  /** The company's own program DoeDesk runs: "Claude Code". */
  readonly tool: string;
  /** Who receives the requests: "Anthropic". Named in full, so a sentence can start with it. */
  readonly company: string;
}

const KNOWN: Readonly<Record<string, ProviderWords>> = {
  claudeAgent: { name: "Claude", tool: "Claude Code", company: "Anthropic" },
  codex: { name: "Codex", tool: "Codex", company: "OpenAI" },
  // The registry is a list of agents made by others, not a program that sends anything itself.
  acpRegistry: {
    name: msg("ACP Registry agents"),
    tool: msg("an agent from the ACP Registry"),
    company: msg("the AI company that agent uses"),
  },
};

/**
 * A provider DoeDesk has no company name for is described by what it does: its program sends
 * requests to an AI company, which the sentence names as exactly that.
 */
export const providerWords = (driver: string, label: string): ProviderWords =>
  KNOWN[driver] ?? {
    name: label,
    tool: label,
    company: msg("the AI company {label} uses", { label }),
  };

/** The words in the UI language. Names such as "Anthropic" are not in a catalog and stay. */
export const resolveProviderWords = (
  words: ProviderWords,
  resolve: MessageResolver = m,
): ProviderWords => ({
  name: resolve(words.name),
  tool: resolve(words.tool),
  company: resolve(words.company),
});

/** Said at the point where the person chooses to send a chat unmasked. */
export const stopMaskingWarning = (words: ProviderWords, resolve: MessageResolver = m): string => {
  const { tool, company } = resolveProviderWords(words, resolve);
  return resolve(
    msg(
      "DoeDesk will send your requests to {company} exactly as {tool} writes them. Names and other personal details in your messages and files will reach {company}.",
      { company, tool },
    ),
  );
};

/**
 * Providers that sign in to a consumer plan outside the plan owner's own program. They are
 * offered only in Developer mode, and carry this warning wherever they are set up. Pi is no
 * longer offered in any mode; its warning stays for a Pi provider added before that.
 */
const CONSUMER_LOGIN_WARNINGS: Readonly<Record<string, string>> = {
  antigravity: msg(
    "Google has said that using an Antigravity sign-in with tools other than its own breaks its terms, and Google has suspended accounts for it. DoeDesk cannot make this safe. Use an API key if the Google account matters to you.",
  ),
  pi: msg(
    "pi signs in to Claude, ChatGPT, Gemini and Copilot plans as its own program. Anthropic and Google say that using a plan this way breaks their terms. An API key in pi does not have this problem.",
  ),
};

export const consumerLoginWarning = (
  driver: string,
  resolve: MessageResolver = m,
): string | undefined => {
  const warning = CONSUMER_LOGIN_WARNINGS[driver];
  return warning === undefined ? undefined : resolve(warning);
};

/**
 * Whether the provider is offered when adding one: it is one of DoeDesk's tools, and its sign-in
 * is not one kept for Developer mode. A provider already added stays visible.
 */
export const isProviderOffered = (driver: string, developerMode: boolean): boolean =>
  isOfferedProviderDriver(driver) &&
  (developerMode || CONSUMER_LOGIN_WARNINGS[driver] === undefined);
