import { localeDirection, prefersArabicLanguage } from "@t3tools/client-runtime/locales";
import { getLocale, getMessages, onLocaleChange, setLocale } from "gt-react";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
} from "../hooks/useSettings";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, resolveWebLocaleSelection } from "./locales";
import { setActiveLocale } from "./messages";

/** Mirrored for the inline boot script in `index.html`, which runs before IPC hydration. */
const LANGUAGE_BOOT_STORAGE_KEY = "t3code:language";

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

const listeners = new Set<() => void>();
let formattingLocale: string | undefined;
let requested: ReturnType<typeof resolveWebLocaleSelection> | undefined;
let pending = Promise.resolve();
let started = false;

async function activate(selection: ReturnType<typeof resolveWebLocaleSelection>): Promise<void> {
  let next = selection.formattingLocale;
  try {
    await setLocale(selection.catalogLocale);
  } catch (error) {
    if (requested !== selection) return;
    console.warn("Could not load language", selection.catalogLocale, error);
    // A failed switch keeps the working catalog. On startup a stale cookie isn't a loaded catalog.
    if (started) return;
    await setLocale(DEFAULT_LOCALE);
    next = undefined;
  }
  if (requested !== selection) return;
  const messages = await getMessages();
  if (requested !== selection) return;
  applyDocumentLocale(getLocale());
  setActiveLocale(getLocale(), messages);
  started = true;
  applyFormatting(next);
}

function applyFormatting(next: string | undefined) {
  if (formattingLocale === next) return;
  formattingLocale = next;
  for (const listener of listeners) listener();
}

function applyLanguageSetting(): void {
  const settings = getClientSettings();
  const selection = resolveActiveLocale();
  if (isClientSettingsHydrated()) {
    const isFreshSetup =
      settings.onboardingCompletedAt === null && settings.onboardingProgress?.locale == null;
    if (!isFreshSetup || settings.language !== DEFAULT_LOCALE) {
      mirrorBootLanguage(settings.language);
    }
  }
  if (
    requested?.catalogLocale === selection.catalogLocale &&
    requested.formattingLocale === selection.formattingLocale
  )
    return;
  requested = selection;
  pending = activate(selection);
}

export function startI18n(): void {
  // GT notifies the provider before setLocale resolves; the same catalog can also change region without notifying.
  onLocaleChange((locale) => {
    applyDocumentLocale(locale);
    if (requested?.catalogLocale === locale) applyFormatting(requested.formattingLocale);
  });
  subscribeClientSettings(applyLanguageSetting);
  window.addEventListener("languagechange", applyLanguageSetting);
  applyLanguageSetting();
}

export async function whenLocaleReady(): Promise<void> {
  // Settings hydration can supersede the initial selection while its catalog loads.
  await ensureClientSettingsHydrated();
  let current;
  do {
    current = pending;
    await current;
  } while (current !== pending);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFormattingLocale(): string | undefined {
  return formattingLocale;
}
