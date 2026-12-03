import type { PrivacyLegal, PrivacyLocale } from "@t3tools/contracts";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { CONSENT_WORDS, type ConsentPart, legalDocumentUrl } from "./consentWords";

/**
 * A sentence of the consent texts, in the language the person reads it in, with each document's
 * name as a link that opens the browser.
 */
export function ConsentSentence(props: {
  readonly parts: ReadonlyArray<ConsentPart>;
  readonly locale: PrivacyLocale;
  readonly legal: PrivacyLegal | null | undefined;
  readonly className?: string;
}) {
  return (
    <Text
      className={cn("text-sm leading-normal text-foreground", props.className)}
      style={{ writingDirection: props.locale === "ar" ? "rtl" : "ltr" }}
    >
      {props.parts.map((part) =>
        typeof part === "string" ? (
          part
        ) : (
          <Text
            key={part.link}
            accessibilityRole="link"
            className="text-sm text-primary-text underline"
            onPress={() =>
              void tryOpenExternalUrl(legalDocumentUrl(props.legal, part.link, props.locale))
            }
          >
            {part.words}
          </Text>
        ),
      )}
    </Text>
  );
}

/** The box a person ticks to agree, with the sentence they agree to beside it. */
export function ConsentCheckbox(props: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly parts: ReadonlyArray<ConsentPart>;
  readonly locale: PrivacyLocale;
  readonly legal: PrivacyLegal | null | undefined;
}) {
  return (
    <View className="flex-row items-start gap-3">
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: props.checked }}
        accessibilityLabel={props.parts
          .map((part) => (typeof part === "string" ? part : part.words))
          .join("")}
        hitSlop={10}
        onPress={() => props.onChange(!props.checked)}
        className={cn(
          "mt-0.5 size-6 items-center justify-center rounded-md border",
          props.checked ? "border-primary bg-primary" : "border-input-border bg-input",
        )}
      >
        {props.checked ? (
          <SymbolView
            name="checkmark"
            size={14}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
            weight="semibold"
          />
        ) : null}
      </Pressable>
      <View className="min-w-0 flex-1">
        <ConsentSentence parts={props.parts} locale={props.locale} legal={props.legal} />
      </View>
    </View>
  );
}

/** Switches the consent texts to the other language they are published in. */
export function ConsentLanguageSwitch(props: {
  readonly locale: PrivacyLocale;
  readonly onChange: (locale: PrivacyLocale) => void;
}) {
  const other = props.locale === "ar" ? "en" : "ar";
  return (
    <Text
      accessibilityRole="button"
      className="text-xs text-foreground-muted underline"
      onPress={() => props.onChange(other)}
    >
      {CONSENT_WORDS[other].languageName}
    </Text>
  );
}
