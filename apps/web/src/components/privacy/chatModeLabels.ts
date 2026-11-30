import type { ChatPrivacyMode } from "@t3tools/contracts";
import { msg } from "gt-react";

/** The three modes of a chat, in the order the control shows them. */
export const CHAT_MODES: ReadonlyArray<ChatPrivacyMode> = ["masked", "redacted", "unmasked"];

/** The name of each mode, wherever one is shown: the control, the menu, the palette, a turn. */
export const CHAT_MODE_LABELS: Readonly<Record<ChatPrivacyMode, string>> = {
  masked: msg("Masked", {
    $context: "mode of a chat: personal details are replaced with stand-ins before sending",
  }),
  redacted: msg("Redacted", {
    $context: "mode of a chat: personal details are removed before sending",
  }),
  unmasked: msg("Unmasked", {
    $context: "mode of a chat: it is sent as written, personal details included",
  }),
};

/** What each mode does, in one line under its name. */
export const CHAT_MODE_DESCRIPTIONS: Readonly<Record<ChatPrivacyMode, string>> = {
  masked: msg("Personal details are replaced with stand-ins and put back in the reply."),
  redacted: msg("Personal details are removed. Nothing is put back in the reply."),
  unmasked: msg(
    "Sent as written, personal details included. Your AI can reach your whole computer.",
  ),
};
