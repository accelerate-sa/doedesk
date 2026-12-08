import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

/**
 * The names the built-in model catalogs give their options. The server sends them in English;
 * a name that is not here, such as a custom model's, is shown as sent.
 */
const KNOWN_OPTION_LABELS: Readonly<Record<string, string | Msg>> = {
  Reasoning: msg({ context: "model option: how much the model thinks" })`Reasoning`,
  "Service Tier": msg({ context: "model option: speed of the service" })`Service Tier`,
  "Cyber Access": msg({ context: "model option: a security research program" })`Cyber Access`,
  None: msg({ context: "reasoning level" })`None`,
  Minimal: msg({ context: "reasoning level" })`Minimal`,
  Low: msg({ context: "reasoning level" })`Low`,
  Medium: msg({ context: "reasoning level" })`Medium`,
  High: msg({ context: "reasoning level" })`High`,
  "Extra High": msg({ context: "reasoning level" })`Extra High`,
  Max: msg({ context: "reasoning level" })`Max`,
  Ultra: msg({ context: "reasoning level" })`Ultra`,
  Standard: msg({ context: "model option: the usual service speed or program" })`Standard`,
  Fast: msg({ context: "model option: a faster service speed" })`Fast`,
};

const localized = (label: string, resolve: MessageResolver): string => {
  const known = Object.hasOwn(KNOWN_OPTION_LABELS, label) ? KNOWN_OPTION_LABELS[label] : undefined;
  return known === undefined ? label : resolve(known);
};

export function localizeProviderOptionDescriptor(
  descriptor: ProviderOptionDescriptor,
  resolve: MessageResolver,
): ProviderOptionDescriptor {
  const label = localized(descriptor.label, resolve);
  return descriptor.type === "select"
    ? {
        ...descriptor,
        label,
        options: descriptor.options.map((option) => ({
          ...option,
          label: localized(option.label, resolve),
        })),
      }
    : { ...descriptor, label };
}
