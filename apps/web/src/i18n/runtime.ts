import { localeDirection, prefersArabicLanguage } from "@t3tools/client-runtime/locales";
import { getTranslationsSnapshot } from "gt-react";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
} from "../hooks/useSettings";
import { initializeI18n } from "./initializeI18n";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, resolveWebLocaleSelection } from "./locales";
import { setActiveLocale } from "./messages";

/** Mirrored for the inline boot script in `index.html`, which runs before IPC hydration. */
const LANGUAGE_BOOT_STORAGE_KEY = "t3code:language";

export interface I18nSnapshot {
  readonly locale: string;
  readonly formattingLocale: string | undefined;
}

const listeners = new Set<() => void>();
let snapshot: I18nSnapshot = { locale: DEFAULT_LOCALE, formattingLocale: undefined };
let requestedLocale: ReturnType<typeof resolveWebLocaleSelection> = {
  catalogLocale: DEFAULT_LOCALE,
  formattingLocale: undefined,
};

function readMirroredBootLanguage(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LANGUAGE_BOOT_STORAGE_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

function mirrorBootLanguage(language: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LANGUAGE_BOOT_STORAGE_KEY, language);
  } catch {
    // Ignore storage quota or privacy-mode failures; client settings remain authoritative.
  }
}

function applyDocumentLocale(locale: string): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.documentElement.dir = localeDirection(locale);
}

function resolveActiveLocale(): ReturnType<typeof resolveWebLocaleSelection> {
  const settings = getClientSettings();
  const language = isClientSettingsHydrated()
    ? settings.language
    : (readMirroredBootLanguage() ?? settings.language);
  // Not desktopBridge.getSystemLocale(): that is the regional/time locale, not the UI language.
  const desktopLanguages = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
  const isFreshSetup =
    settings.onboardingCompletedAt === null && settings.onboardingProgress?.locale == null;
  if (
    isFreshSetup &&
    language === DEFAULT_LOCALE &&
    SUPPORTED_LOCALES.includes("ar") &&
    prefersArabicLanguage(desktopLanguages.length > 0 ? desktopLanguages : navigator.languages)
  ) {
    // Setup guessed Arabic and no language was chosen, so dates keep the computer's region.
    return { catalogLocale: "ar", formattingLocale: undefined };
  }
  return resolveWebLocaleSelection(language, navigator.languages, desktopLanguages);
}

function activateLocale(locale: string): void {
  if (requestedLocale.catalogLocale !== locale) return;
  const { formattingLocale } = requestedLocale;
  applyDocumentLocale(locale);
  if (snapshot.locale === locale && snapshot.formattingLocale === formattingLocale) return;
  snapshot = { locale, formattingLocale };
  setActiveLocale(locale);
  for (const listener of listeners) listener();
}

/** A catalog that fails to load still activates: GT renders English and warns. */
function loadRequestedLocale(): Promise<void> {
  const locale = requestedLocale.catalogLocale;
  const activate = () => activateLocale(locale);
  return getTranslationsSnapshot(locale).then(activate, activate);
}

function applyLanguageSetting(): void {
  const settings = getClientSettings();
  requestedLocale = resolveActiveLocale();
  if (isClientSettingsHydrated()) {
    const isFreshSetup =
      settings.onboardingCompletedAt === null && settings.onboardingProgress?.locale == null;
    if (!isFreshSetup || settings.language !== DEFAULT_LOCALE) {
      mirrorBootLanguage(settings.language);
    }
  }
  void loadRequestedLocale();
}

export function startI18n(): void {
  initializeI18n();
  subscribeClientSettings(applyLanguageSetting);
  window.addEventListener("languagechange", applyLanguageSetting);
  applyLanguageSetting();
}

/**
 * Resolves once client settings hydrate and the requested locale's catalog is in GT's cache;
 * immediate for English. GT's provider then renders that locale without a fallback first, so the
 * splash screen is replaced by the app and the language, dates and call-time formatting switch
 * together.
 */
export function whenLocaleReady(): Promise<void> {
  return ensureClientSettingsHydrated()
    .catch(() => undefined)
    .then(() => {
      applyLanguageSetting();
      return loadRequestedLocale();
    });
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getI18nSnapshot(): I18nSnapshot {
  return snapshot;
}

export function getFormattingLocale(): string | undefined {
  return snapshot.formattingLocale;
}
