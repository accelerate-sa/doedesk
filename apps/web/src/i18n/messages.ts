import type { M, Msg } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

import { setUnnamedThreadTitle } from "@t3tools/client-runtime/state/models";
import { mSource, msg } from "gt-react";

let activeLocale = "en";
let currentMessages = mSource;

export function setActiveLocale(locale: string, messages: M = mSource): void {
  activeLocale = locale;
  currentMessages = messages;
}

export function getActiveLocale(): string {
  return activeLocale;
}

// DoeDesk's synchronous notifications cannot await a language change.
export const m = ((message, values) => currentMessages(message, values)) as M;
setUnnamedThreadTitle(() => m(msg`New chat`));
