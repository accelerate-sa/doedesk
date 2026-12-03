/**
 * The words a person agrees to: fixed text, never run through the interface translations. They
 * are the web app's (`apps/web/src/doedesk/consentWords.ts`) letter for letter, under the same
 * wording identifiers, which DoeDesk Cloud records. See docs/operations/consent-and-rights.md.
 */
import type { PrivacyLegal, PrivacyLocale } from "@t3tools/contracts";

/** The notice at collection, the checkbox and the button on the sign-in form. */
export const SIGNUP_WORDING_ID = "signup-2026-11-19";
/** The sheet shown to a signed-in account that has not accepted the Terms required now. */
export const TERMS_SHEET_WORDING_ID = "terms-sheet-2026-11";
/** The row and switch in Settings, under Privacy. */
export const USAGE_DATA_SETTINGS_WORDING_ID = "usage-data-settings-2026-11";

export type ConsentDocument = "terms" | "privacy";

/** A sentence in pieces, so that a document's name can be a link inside it. */
export type ConsentPart = string | { readonly link: ConsentDocument; readonly words: string };

interface ConsentWords {
  /** The language's own name, for the control that switches to it. */
  readonly languageName: string;
  readonly notice: ReadonlyArray<ConsentPart>;
  readonly checkbox: ReadonlyArray<ConsentPart>;
  readonly sendCode: string;
  readonly sendLink: string;
  readonly tickFirst: string;
  readonly sheetFirstName: string;
  readonly sheetFirstLead: string;
  readonly sheetUpdatedName: string;
  readonly sheetUpdatedLead: string;
  readonly agreeAndContinue: string;
  readonly signOut: string;
  readonly usageSwitch: string;
  readonly usageSettings: string;
  readonly installationIdentifier: string;
}

export const CONSENT_WORDS: Readonly<Record<PrivacyLocale, ConsentWords>> = {
  en: {
    languageName: "English",
    notice: [
      "We use your number or email to create your account and sign you in. We record how much your account uses the service each day. Text and files sent for checking are processed on our own server in Saudi Arabia and are not stored. We do not sell your data. ",
      { link: "privacy", words: "Privacy Policy" },
    ],
    checkbox: [
      "I am 18 or older and I use DoeDesk for my work. I agree to the ",
      { link: "terms", words: "Terms of Use" },
      " and I have read the ",
      { link: "privacy", words: "Privacy Policy" },
      ".",
    ],
    sendCode: "Agree and send code",
    sendLink: "Agree and send link",
    tickFirst: "Tick the box to continue.",
    sheetFirstName: "Terms and privacy",
    sheetFirstLead:
      "DoeDesk now has Terms of Use and a Privacy Policy. Please read and accept them to keep using DoeDesk Cloud.",
    sheetUpdatedName: "Updated Terms of Use",
    sheetUpdatedLead:
      "The Terms of Use have changed. Please read and accept the new version to keep using DoeDesk Cloud.",
    agreeAndContinue: "Agree and continue",
    signOut: "Sign out",
    usageSwitch: "Send usage data",
    usageSettings:
      "Which features are used. Never names, files or conversations. Not linked to your account.",
    installationIdentifier: "Installation identifier, for privacy requests",
  },
  ar: {
    languageName: "العربية",
    notice: [
      "نستخدم رقمك أو بريدك لإنشاء حسابك وتسجيل دخولك. ونسجّل مقدار استخدام حسابك للخدمة في كل يوم. والنصوص والملفات المرسلة للفحص نعالجها على خادمنا داخل المملكة، ولا نخزّنها. ولا نبيع بياناتك. ",
      { link: "privacy", words: "سياسة الخصوصية" },
    ],
    checkbox: [
      "عمري 18 عامًا أو أكثر، وأستخدم DoeDesk في عملي. أوافق على ",
      { link: "terms", words: "شروط الاستخدام" },
      "، وقد اطّلعت على ",
      { link: "privacy", words: "سياسة الخصوصية" },
      ".",
    ],
    sendCode: "موافق، أرسل الرمز",
    sendLink: "موافق، أرسل الرابط",
    tickFirst: "وافق على الشروط أولًا.",
    sheetFirstName: "الشروط والخصوصية",
    sheetFirstLead:
      "أصبح لـDoeDesk شروط استخدام وسياسة خصوصية. نرجو قراءتها وقبولها لمواصلة استخدام DoeDesk Cloud.",
    sheetUpdatedName: "تحديث شروط الاستخدام",
    sheetUpdatedLead:
      "تغيّرت شروط الاستخدام. نرجو قراءة النسخة الجديدة وقبولها لمواصلة استخدام DoeDesk Cloud.",
    agreeAndContinue: "موافق، متابعة",
    signOut: "تسجيل الخروج",
    usageSwitch: "إرسال بيانات الاستخدام",
    usageSettings: "الخصائص المستخدمة. لا الأسماء ولا الملفات ولا المحادثات. ولا ترتبط بحسابك.",
    installationIdentifier: "معرّف النسخة، لطلبات الخصوصية",
  },
};

/** The language the consent texts open in: Arabic when the app is in Arabic, English otherwise. */
export const consentLocaleOf = (appLocale: string): PrivacyLocale =>
  appLocale.toLowerCase().split(/[-_]/u)[0] === "ar" ? "ar" : "en";

/**
 * Where the two documents are published, for when DoeDesk Cloud has not been asked. A form a
 * person agrees on does not use these: it links to the addresses sent with the versions in force.
 */
const PUBLISHED: PrivacyLegal = {
  terms: {
    version: "",
    url: { en: "https://doedesk.com/terms", ar: "https://doedesk.com/ar/terms" },
  },
  privacy: {
    version: "",
    url: { en: "https://doedesk.com/privacy", ar: "https://doedesk.com/ar/privacy" },
  },
};

export const legalDocumentUrl = (
  legal: PrivacyLegal | null | undefined,
  document: ConsentDocument,
  locale: PrivacyLocale,
): string => (legal ?? PUBLISHED)[document].url[locale];
