import { DEIDENTIFY_REDACTED_LABEL } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

/**
 * What a person reads where a value is redacted. The copy itself, and what the AI gets, say
 * `DEIDENTIFY_REDACTED_LABEL` in every language.
 */
export const REDACTED_SHOWN = msg("[REDACTED]", {
  $context: "label shown over a redacted value in a file preview",
});

/**
 * Text from the AI, a tool or a file as a person reads it: the redaction marker in the
 * interface's language. Nothing sent or stored changes; a language without its own wording
 * keeps the text as it is.
 */
export const redactedAsShown = (text: string, resolve: MessageResolver): string => {
  if (!text.includes(DEIDENTIFY_REDACTED_LABEL)) return text;
  const shown = resolve(REDACTED_SHOWN);
  return shown === DEIDENTIFY_REDACTED_LABEL
    ? text
    : text.replaceAll(DEIDENTIFY_REDACTED_LABEL, shown);
};
