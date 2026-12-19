import { setUnnamedThreadTitle } from "@t3tools/client-runtime/state/models";
import { mSource, msg, type M } from "gt-react-native";

import { DEFAULT_LOCALE } from "./locales";

export type MessageResolver = M;

let activeLocale = DEFAULT_LOCALE;

/** I18nProvider calls this with the language on screen. */
export function setActiveLocale(locale: string, resolve: M): void {
  activeLocale = locale;
  activeMessages = resolve;
}

/** The app's language, for naming a weekday or a month outside React. */
export function getActiveLocale(): string {
  return activeLocale;
}

/**
 * Resolves a `msg()` message in the language on screen, at call time. For code outside React
 * (alerts, stores, notifications). Components use `useMessages()` so they re-render on a switch.
 * English when no I18nProvider is mounted, which is also all a unit test without one gets.
 */
let activeMessages: M = mSource;
export const m = ((message, values) => activeMessages(message, values)) as M;

// The server's "New chat" on a chat with no name yet is said in the app's language.
setUnnamedThreadTitle(() => m(msg("New chat")));
