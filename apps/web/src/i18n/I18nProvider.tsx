import { DirectionProvider } from "@base-ui/react/direction-provider";
import { localeDirection } from "@t3tools/client-runtime/locales";
import { GTProvider, useLocale } from "gt-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { getFormattingLocale, subscribeI18n } from "./runtime";

export function useFormattingLocale(): string | undefined {
  return useSyncExternalStore(subscribeI18n, getFormattingLocale);
}

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  return (
    <GTProvider>
      <Direction>{children}</Direction>
    </GTProvider>
  );
}
function Direction({ children }: { readonly children: ReactNode }) {
  const locale = useLocale();
  return <DirectionProvider direction={localeDirection(locale)}>{children}</DirectionProvider>;
}
