import type { TurnPrivacyHeadline } from "@t3tools/client-runtime/state/thread-privacy";
import type { ChatPrivacyMode } from "@t3tools/contracts";

import type { AppSymbolName } from "../../components/ui/AppSymbol";

export const LOCK_SYMBOL: AppSymbolName = { ios: "lock", android: "lock" };

export const CHAT_MODE_SYMBOLS: Readonly<Record<ChatPrivacyMode, AppSymbolName>> = {
  masked: LOCK_SYMBOL,
  redacted: "eye.slash",
  unmasked: "eye",
};

export const TURN_HEADLINE_SYMBOLS: Readonly<Record<TurnPrivacyHeadline["kind"], AppSymbolName>> = {
  replaced: LOCK_SYMBOL,
  redacted: "eye.slash",
  nothingFound: LOCK_SYMBOL,
  notSent: "exclamationmark.shield",
  copy: LOCK_SYMBOL,
  unmasked: "eye",
};
