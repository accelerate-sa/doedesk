import { BIRTH_WORDS, EVENT_WORDS, calendarDates, toLatinDigits } from "./calendar.ts";
import type { EntityKind } from "./placeholders.ts";

/**
 * The identifiers that follow a fixed format, found by pattern alone: no network, no Node API,
 * so a client can run the same rules on a file before anything is sent anywhere.
 */

/** A span of personal data inside one text. Offsets are UTF-16 code units, as in JS strings. */
export interface DetectedEntity {
  readonly start: number;
  readonly end: number;
  readonly kind: EntityKind;
  /** Underlying hits when a folder rule covers more than one value. Original offsets, never copies. */
  readonly contained?: ReadonlyArray<DetectedEntity>;
}

const DIGIT = "[0-9٠-٩۰-۹]";
const SEPARATOR = "[ \\u00a0\\u2009.-]?";

const PATTERNS: ReadonlyArray<{ readonly kind: EntityKind; readonly source: string }> = [
  {
    kind: "EMAIL",
    source:
      /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+\u200b-\u200f\u061c-]+[\s\u200b-\u200f\u061c]{0,4}@[\s\u200b-\u200f\u061c]{0,4}[\p{L}\p{N}.\u200b-\u200f\u061c-]+\.\p{L}{2,}/u
        .source,
  },
  // An explicit field edge can disambiguate a broken mailbox from the last word
  // of the preceding sentence. A line break before a whole email cannot.
  {
    kind: "EMAIL",
    source:
      /(?<=[:：=<][ \t]{0,4})[\p{L}\p{N}._%+-]{1,64}(?: {2,4}|[ ]?[\r\n\t\u00a0\u2009\u200b-\u200f\u061c]{1,3}[ ]?)[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}.-]+\.\p{L}{2,}/u
        .source,
  },
  {
    kind: "EMAIL",
    source:
      /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@\s{0,3}[\p{L}\p{N}-]{1,63}\.[\r\n\t\u00a0\u2009\u200b-\u200f\u061c]{1,3} {0,2}\p{L}{2,}/u
        .source,
  },
  // Saudi mobile numbers in local and international form. A phone number has no check digit:
  // its shape is all there is to test, so a mistyped one of the right length is masked as it is.
  {
    kind: "PHONE",
    source: `(?<!${DIGIT})(?:\\+|00|٠٠|۰۰)?(?:966|٩٦٦|۹۶۶)${SEPARATOR}[5٥۵]${DIGIT}${SEPARATOR}${DIGIT}{3}${SEPARATOR}${DIGIT}{4}(?!${DIGIT})`,
  },
  {
    kind: "PHONE",
    source: `(?<!${DIGIT})[0٠۰][5٥۵]${DIGIT}${SEPARATOR}${DIGIT}{3}${SEPARATOR}${DIGIT}{4}(?!${DIGIT})`,
  },
  {
    kind: "PHONE",
    source: `(?<![\\p{L}${DIGIT.slice(1, -1)}])\\+${DIGIT}{1,3}(?:${SEPARATOR}${DIGIT}{2,4}){2,4}(?!${DIGIT})`,
  },
];

export { toLatinDigits };

/**
 * How long each country's IBAN is, from SWIFT's registry. One of that length is an IBAN whatever
 * its check digits say; a country missing here is held to its check digits.
 */
const IBAN_LENGTHS = new Map(
  (
    "AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 " +
    "DK18 DO28 EE20 EG29 ES24 FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HR21 HU28 IE22 " +
    "IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 " +
    "MN20 MR27 MT31 MU30 NI28 NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 " +
    "SD18 SE24 SI19 SK24 SM27 SO23 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30"
  )
    .split(" ")
    .map((entry) => [entry.slice(0, 2), Number(entry.slice(2))]),
);
const IBAN_MIN_LENGTH = 15;
const IBAN_MAX_LENGTH = 34;
const SAUDI_IBAN_LENGTH = 24;
/** A Saudi IBAN may be this many digits short or over: a dropped or doubled digit is a typo too. */
const SAUDI_IBAN_SLACK = 2;

/**
 * Where an IBAN may start, with what follows captured: whole or in groups split by one space or
 * dash, never by a tab or a line break (in a table the next cell is another value). Upper or
 * lower case, Latin or Arabic-Indic digits; "SA" may stand apart from its check digits.
 */
const IBAN_CANDIDATE = new RegExp(
  `(?<![\\p{Script=Latin}\\p{N}])(?=((?:[Ss][Aa][ \\u00A0-]?|[A-Za-z]{2})${DIGIT}{2}[0-9٠-٩۰-۹A-Za-z]{0,30}(?:[ \\u00A0-][0-9٠-٩۰-۹A-Za-z]{1,30}){0,12}(?![\\p{Script=Latin}\\p{N}])))`,
  "gu",
);
/** Letters only where a bank's code stands: what tells a mistyped IBAN from a part number or a key. */
const IBAN_BANK_LETTERS_ONLY = /^[A-Z]{2}[0-9]{2}[A-Z]{0,4}[0-9]+$/;
const SAUDI_IBAN_DIGITS = /^SA[0-9]+$/;

const ibanChecks = (compact: string): boolean => {
  let remainder = 0;
  for (const character of compact.slice(4) + compact.slice(0, 4)) {
    const value = Number.parseInt(character, 36);
    remainder = (remainder * (value > 9 ? 100 : 10) + value) % 97;
  }
  return remainder === 1;
};

/** A candidate cut after one of its groups: the characters so far, and where that is in the text. */
interface IbanRun {
  readonly compact: string;
  readonly end: number;
}

/*
 * Wrong check digits do not unmask an IBAN: contracts and payroll sheets carry mistyped ones, and
 * they still name the account. "SA" and digits of about the right length is masked; so is any
 * country's form at its registered length with letters only in the bank code.
 */
const ibanInForm = (runs: ReadonlyArray<IbanRun>): IbanRun | undefined => {
  const offBy = (run: IbanRun) => Math.abs(run.compact.length - SAUDI_IBAN_LENGTH);
  // An amount after a space is not more of the account: the run nearest the right length wins.
  const saudi = runs
    .filter((run) => SAUDI_IBAN_DIGITS.test(run.compact) && offBy(run) <= SAUDI_IBAN_SLACK)
    .toSorted((left, right) => offBy(left) - offBy(right))[0];
  if (saudi !== undefined) return saudi;
  const length = IBAN_LENGTHS.get(runs[0]?.compact.slice(0, 2) ?? "");
  return runs.find(
    (run) =>
      run.compact.length === length &&
      (IBAN_BANK_LETTERS_ONLY.test(run.compact) || ibanChecks(run.compact)),
  );
};

/** Never extend a complete account with a number from the next line, even if that
 * would fix its checksum. Wrong check digits still require coverage. */
export const wrappedIbanForm = (head: string, compact: string) => {
  const length = IBAN_LENGTHS.get(head.slice(0, 2));
  if (length === undefined || head.length >= length || !/^[A-Z]{2}[0-9]+$/u.test(compact)) {
    return undefined;
  }
  if (!ibanInForm([{ compact, end: compact.length }])) return undefined;
  return ibanChecks(compact) ? "checked" : "plausible";
};

/**
 * IBANs in the form of their country, and others whose check digits are right. Any other shape
 * (a country not listed, a wrong length, letters in the account) needs right check digits and
 * capitals without dashes: without them it is as often a serial number, a licence key or a hash.
 */
const findIbans = (text: string): ReadonlyArray<DetectedEntity> => {
  const found: Array<DetectedEntity> = [];
  for (const match of text.matchAll(IBAN_CANDIDATE)) {
    const candidate = match[1] ?? "";
    const runs: Array<IbanRun> = [];
    let compact = "";
    for (const group of candidate.matchAll(/[^  -]+/g)) {
      compact += toLatinDigits(group[0]).toUpperCase();
      if (compact.length > IBAN_MAX_LENGTH) break;
      const end = match.index + group.index + group[0].length;
      // A dash after a group joins it to more of the same token, as in a GUID: not an end.
      if (text[end] !== "-") runs.push({ compact, end });
    }
    const asPrinted = (run: IbanRun) => !/[a-z-]/.test(text.slice(match.index, run.end));
    const iban =
      ibanInForm(runs) ??
      runs.findLast(
        (run) => run.compact.length >= IBAN_MIN_LENGTH && asPrinted(run) && ibanChecks(run.compact),
      );
    if (iban !== undefined) found.push({ start: match.index, end: iban.end, kind: "IBAN" });
  }
  return [...found, ...findMisreadSaudiIbans(text, found)];
};

/** What a reader of pictures takes a digit for: O for 0, l for 1, S for 5, B for 8, Z for 2. */
const MISREAD_DIGITS: Readonly<Record<string, string>> = {
  O: "0",
  o: "0",
  D: "0",
  Q: "0",
  I: "1",
  l: "1",
  "|": "1",
  S: "5",
  s: "5",
  B: "8",
  Z: "2",
  z: "2",
};
const MISREAD = "[0-9٠-٩۰-۹OoDQIl|SsBZz]";
/** "SA", or "5A" as a reader writes it, then twenty-two digits whole or in groups. */
const SCAN_GAP = "[ \\u00a0\\u2009\\u200b-\\u200f\\u061c\\ufeff\\r\\n\\t‐‑–-]{0,4}";
const MISREAD_SAUDI_IBAN = new RegExp(
  `(?<![\\p{Script=Latin}\\p{N}])[Ss5][Aa](?:${SCAN_GAP}${MISREAD}){22}(?![\\p{Script=Latin}\\p{N}])`,
  "gu",
);
/** Fewer true digits than this and the run is a word in capitals, not an account. */
const MIN_TRUE_DIGITS = 16;
// A reader can fuse the country code's first letter with a field label. The
// rest must be a spelled-out bank number, not the start of an ordinary word.
const SPELLING_OF_IBAN =
  /(?:account|acct|iban|آيبان|ايبان|حساب)[: ]{0,3}(S[ \u00a0]A(?:[ \u00a0][0-9٠-٩۰-۹]){20,24})(?![\p{L}\p{N}])/giu;

/**
 * Saudi IBANs as a scan gives them, a few digits read as the letters they look like. Only the
 * exact length counts here: with letters allowed among the digits, slack would take in words.
 */
const findMisreadSaudiIbans = (
  text: string,
  found: ReadonlyArray<DetectedEntity>,
): ReadonlyArray<DetectedEntity> => {
  const misread: Array<DetectedEntity> = [];
  for (const match of text.matchAll(MISREAD_SAUDI_IBAN)) {
    const end = match.index + match[0].length;
    if (found.some((iban) => match.index >= iban.start && end <= iban.end)) continue;
    const digits = toLatinDigits(match[0].slice(2)).replace(/[\s\u200b-\u200f\u061c‐‑–-]/gu, "");
    const trueDigits = digits.match(/[0-9]/g)?.length ?? 0;
    const read = [...digits].map((character) => MISREAD_DIGITS[character] ?? character).join("");
    if (trueDigits >= MIN_TRUE_DIGITS && /^[0-9]{22}$/.test(read)) {
      misread.push({ start: match.index, end, kind: "IBAN" });
    }
  }
  for (const match of text.matchAll(SPELLING_OF_IBAN)) {
    const end = match.index + match[0].length;
    misread.push({ start: end - (match[1]?.length ?? 0), end, kind: "IBAN" });
  }
  return misread;
};

/*
 * A ten-digit number starting with 1 or 2 has the shape of a Saudi ID, and so do many amounts and
 * references: the words of its clause, a currency after it, or its column's header decide. The
 * check digit is not used: people's documents carry IDs with a wrong one, and they are still IDs.
 */
const IDENTIFIER_WORDS = new RegExp(
  [
    "هوي[ةته]",
    "[إا]قام[ةته]",
    "سجل(?:ه|ها)? المدني",
    "سجل مدني",
    "الحدود",
    "جواز",
    "ترخيص",
    "رقم (?:ال)?تسجيل|(?:ال)?تسجيل رقم",
    "الاشتراك",
    "الرقم الوطني",
    "الرقم الشخصي",
    "سجل(?:ها|ه)? تجاري",
    "السجل التجاري",
    "س\\s?\\.\\s?ت",
    "ضريبي",
    "القيمة المضافة",
    "الوطني الموحد",
    "بطاق[ةته]",
    "رقم (?:ملف (?:ال)?مريض|المريض|الموظف|عضوي[ةه]|العضوي[ةه]|المستفيد|الجواز|جواز|الرخص[ةه]|الإقامة)",
    "المعرف|معرّ?ف (?:ال)?(?:موظف|مستخدم)|الرقم الوظيفي",
    "(?<![a-z])(?:mrn|ssn|patient|passport|employee|member|badge|licen[sc]e|beneficiary)(?![a-z])",
    "(?<![a-z])(?:national|civil|resident|residence|identity|iqama|id|border|commercial(?: registration)?|registration|unified national|c\\.\\s?r|cr|vat|trn|tin|tax)(?![a-z])",
  ].join("|"),
  "giu",
);
/** One pattern from Arabic word stems (matched inside words) and English whole words. */
const wordsPattern = (words: {
  readonly arabic: ReadonlyArray<string>;
  readonly english: ReadonlyArray<string>;
}): RegExp =>
  new RegExp(
    [...words.arabic, `(?<![a-z])(?:${words.english.join("|")})(?![a-z])`].join("|"),
    "giu",
  );

/** Words for a sum of money: the number after them stays readable, so it can be computed with. */
// Only a complete Arabic word can release a suspected identifier. "المستأجر"
// contains "أجر" (wage), and "المقيمة" contains "قيمة" (amount).
const arabicWords = (alternatives: ReadonlyArray<string>): string =>
  "(?<!\\p{L})[وف]?(?:لل|[بكل]?(?:ال)?)(?:" +
  alternatives.join("|") +
  ")(?:ها|ه|هم|هن|كم|كن|ك|ي|نا)?(?!\\p{L})";

const AMOUNT_WORDS = {
  arabic: [
    "ريال(?:ات|ا)?",
    "ر\\s?\\.\\s?س",
    "مبلغ",
    "قيم[ةته]",
    "رأس ?مال",
    "رصيد",
    "[إا]جمالي[ةه]?",
    "سعر",
    "إيجار",
    "راتب|أجر|الأجور|إيرادات|الدخل|تكلفة|مبيعات|أرباح",
  ],
  english: [
    "amount",
    "value",
    "total",
    "balance",
    "price",
    "capital",
    "sar",
    "sr",
    "riyals?",
    "usd",
    "payment",
    "earned",
    "charged",
    "paid",
    "fee",
    "wages?",
    "revenue",
    "salary",
    "payroll",
    "profit",
    "gross",
    "eur",
    "dollars?",
    "rent",
  ],
};
/** Reference numbers point to private records. Business references need stable stand-ins too. */
const RECORD_REFERENCE_WORDS = {
  arabic: [
    "دعوى",
    "قضي[ةه]",
    "العميل",
    "بوليص[ةه]",
    "مطالب[ةه]",
    "وثيقة التأمين",
    "تذكر[ةه]",
    "الحجز",
    "الشكوى",
    "الصفق[ةه]",
    "(?<![ء-ي])(?:ال)?بلاغ",
    "إيصال",
    "فاتور[ةه]",
    "حوال[ةه]",
    "تحويل",
    "مرجع",
    "أمر (?:ال)?(?:شراء|صرف|عمل)",
    "(?<![ء-ي])(?:[وف]?[بل]?(?:ال)?|لل)طلب(?:كم|ك|ه|ها)?(?![ء-ي])",
    "(?<![ء-ي])(?:[وف]?[بل]?(?:ال)?|لل)عقد(?: (?:ال)?[إا]يجار)?(?![ء-ي])",
    "شحن[ةه]",
    "كشف حساب",
    "عملي[ةه]",
    "معامل[ةه]",
    "سند",
  ],
  english: [
    "case",
    "docket",
    "claim",
    "customer",
    "policy",
    "matter",
    "booking",
    "agreement",
    "client ref(?:erence)?",
    "invoice",
    "inv",
    "transfer",
    "transaction",
    "reference",
    "ref",
    "order",
    "po",
    "purchase",
    "receipt",
    "contract",
    "shipment",
    "tracking",
    "statement",
    "ticket",
  ],
};
/** Technical counters and Unix timestamps: ten-digit numbers beside them are never IDs. */
const TECHNICAL_READABLE_WORDS = {
  arabic: [
    "الطابع الزمني",
    "الوقت الزمني",
    "رمز التعرفة",
    "عدد الوحدات",
    "رقم الصنف",
    "رمز المنتج",
    "رقم المنتج",
    "قراءة العداد",
    "عدد الأسهم",
    "عدد المشاهدات",
    "مساح[ةه]",
  ],
  english: [
    "timestamp",
    "epoch",
    "unix",
    "metric",
    "cycles",
    "counter",
    "duration",
    "uptime",
    "sku(?: id)?",
    "product (?:code|no|id|number)",
    "catalog(?:ue)? (?:id|code)",
    "slide id",
    "part (?:number|no)",
    "catalog(?:ue)? number",
    "tariff code",
    "isbn",
    "bytes",
    "units sold",
    "page views",
    "quantity",
  ],
};
const AMOUNT_PATTERN = wordsPattern({
  ...AMOUNT_WORDS,
  arabic: [arabicWords(AMOUNT_WORDS.arabic)],
});
const REFERENCE_WORDS = wordsPattern(RECORD_REFERENCE_WORDS);
const COUNTER_WORDS = wordsPattern(TECHNICAL_READABLE_WORDS);
const PAY_WORDS = wordsPattern({
  arabic: [arabicWords(["راتب", "رواتب", "أجر", "أجور", "مكافأة", "بدل السكن"])],
  english: [
    "salary",
    "salaries",
    "compensation",
    "wages?",
    "(?:(?:monthly|base|gross|net|annual) )?pay",
    "payroll",
    "bonus",
  ],
});
/** Product and public standard codes have explicit labels, not merely a familiar digit count. */
const PRODUCT =
  /(?:\b(?:sku|model(?=\s*[:=#])|(?:product|model|item|part|catalog(?:ue)?|cat\.?) (?:code|id|numbers?|nos?\.?|ref\.?)|isbn|iso|iec|saso|ieee|astm|din|rfc|nist)|(?:رقم|رمز|كود) (?:ال)?(?:منتج|صنف|سلعة|طراز|موديل|قطعة الغيار)(?: (?:لدى المورد|بالمستودع|ف[يى] (?:ال)?كتالوج))?)\s*[:=#.ـ-]?\s*$/iu;
const AGE_WORDS =
  /(?<![a-z])(?:age[d]?|age in years)(?![a-z])|العمر|عمر(?:ه[ا]?)?(?!\p{L})|السن(?!\p{L})/giu;
const DEED_WORDS = /صك(?:وك)?|(?<![a-z])deed(?![a-z])/giu;
const PARCEL_WORDS =
  /(?:رقم\s+(?:ال)?(?:قطع[ةه]|مخطط)|(?:قطع[ةه]|مخطط)(?:\s+(?:ال)?أرض)?\s+(?:رقم|برقم)|قطعة الأرض)|(?<![a-z])(?:plot|parcel)(?![a-z])/giu;
const DATE_OF_RECORD =
  /(?:تاريخ(?:\s+(?:تحرير|تسجيل|إصدار|اصدار|توثيق|انتهاء|تجديد|توقيع))?|انتهاء|إصدار|موعد|تجديد|ميلاد|ولادة)\s+(?:ال|لل)?$/u;
const EVENT_AFTER = /^\s*(?:هـ+|هجري|ميلادي|AH|CE|AD)(?!\p{L})/iu;
const BIRTH_NOTE =
  /^[\s()\-:\u200e\u200f]*(?:(?:(?:حسب |وفق )?(?:ب?ال)?(?:تاريخ|تقويم)\s+)?(?:ب?ال)?(?:هجري|ميلادي)|(?:في\s+)?(?:يوم\s+)?ب?تاريخ|(?:في|حسب|كما في|بموجب|وفق) (?:ال)?(?:هوي[ةه]|إقام[ةه]|جواز|سجل مدني)|AH|CE|(?:Hijri|Gregorian|civil)(?: date| calendar)?|(?:as )?on (?:the )?(?:id|passport))[\s()\-:\u200e\u200f]*$/iu;
const RECORD_LABEL = /(?:\b(?:ref(?:erence)?|number|no\.?|id)\b|#|[بلا]?رقم|معرّ?ف)\s*[:#./]?\s*$/iu;
/** Between an amount word and the reference it is the amount of, in Arabic: "إجمالي الفاتورة". */
const AMOUNT_OF_REFERENCE_GAP = /^\s+(?:ال|لل)?$/u;
/** Words that name a bank account: the long number beside them is the account. */
const ACCOUNT_WORDS =
  /رقم\s+(?:ال)?حساب|(?:ال)?حساب(?:ي|نا|ك|ها?|كم|هم|ات)?(?!\p{L})|محفظ(?:ة|ت(?:ي|نا|ها?|ك|كم|هم))(?!\p{L})|بطاقة (?:ال)?(?:ائتمان|خصم)|(?<![a-z])(?:account(?:\s*(?:number|num|no|#))?|(?:credit|debit|payment)\s+card|card\s*(?:number|no|#)|wallet|a\/c|acct)(?![a-z])/giu;
/** The same words standing after the number, as an Arabic line read left to right has them. */
const ACCOUNT_WORDS_AFTER =
  /^\s{0,3}(?:رقم\s+(?:ال)?حساب|(?:ال)?حساب\s+(?:(?:ال)?بنكي|المستفيد|المصرفي))/u;
/** Words for a way to reach someone: the number after them is a phone number, never readable. */
const CONTACT_WORDS =
  /جوال|هاتف|تواصل|اتصال|اتصل|تحويلة|واتس|فاكس|(?<![a-z])(?:phone|mobile|tel|telephone|call|dial|extension|ring|fax|whatsapp|contact)(?![a-z])/giu;
// Short numbers need a field of their own, not just a nearby mention of a call.
const PHONE_FIELD =
  /(?<!\p{L})(?:(?:direct (?:dial|line)|phone|telephone|mobile|tel|ext\.?|(?:phone|use|dial) extension|extension(?=\s*[:#]))(?: (?:number|no\.?))?|(?:ال)?تحويلة(?: الموظف)?|(?:ال)?رقم الداخلي|(?:ال)?(?:هاتف|جوال)(?: (?:ال)?مباشر)?)\s*[:：=#]?\s*$/iu;

const MEASURE_AFTER = /^\s*(?:units? sold|bytes|sqm|متر(?:اً)? مربع)(?!\p{L})/iu;
const CURRENCY_AFTER =
  /^\s*\(?(?:ريال(?:اً|ات)?|ر\s?\.\s?س|دولار|درهم|دينار|SAR|SR|riyals?|USD|EUR|AED|QAR|KWD|GBP|dollars?)(?!\p{L})/iu;
const CONTEXT_REACH = 48;

type NumberContext =
  | "identifier"
  | "contact"
  | "phoneField"
  | "readable"
  | "product"
  | "money"
  | "pay"
  | "age"
  | "reference"
  | "account"
  | "deed"
  | "parcel"
  | "date"
  | "event"
  | "birth"
  | undefined;

export const isShortDial = (kind: EntityKind, value: string): boolean =>
  kind === "PHONE" && /^\p{Nd}{2,6}$/u.test(value);

export const readableNumber = (cue: NumberContext): boolean =>
  cue === "readable" || cue === "product" || cue === "money" || cue === "pay";

const lastMatch = (pattern: RegExp, text: string): { start: number; end: number } => {
  let found = { start: -1, end: -1 };
  for (const match of text.matchAll(pattern)) {
    found = { start: match.index, end: match.index + match[0].length };
  }
  return found;
};

const contextOfWords = (source: string): NumberContext => {
  const words = source.replace(/[\u064b-\u0652\u0670\u061c\u200e\u200f\u0640]/gu, "");
  if (PHONE_FIELD.test(words)) return "phoneField";
  if (PRODUCT.test(words)) return "product";
  const reference = lastMatch(REFERENCE_WORDS, words);
  const date = lastMatch(EVENT_WORDS, words);
  const birth = lastMatch(BIRTH_WORDS, words);
  if (birth.end !== -1 && BIRTH_NOTE.test(words.slice(birth.end))) return "birth";
  const wages = lastMatch(PAY_WORDS, words);
  if (
    wages.end >= 0 &&
    /^[\s:(=]*(?:SAR|AED|USD|GBP|EUR|ريال|[$£€﷼])[\s:()=]*$/iu.test(words.slice(wages.end))
  )
    return "pay";
  const nearest = (
    [
      ["birth", birth],
      ["date", date],
      ["account", lastMatch(ACCOUNT_WORDS, words)],
      ["contact", lastMatch(CONTACT_WORDS, words)],
      ["parcel", lastMatch(PARCEL_WORDS, words)],
      ["deed", lastMatch(DEED_WORDS, words)],
      ["reference", reference],
      ["identifier", lastMatch(IDENTIFIER_WORDS, words)],
      ["age", lastMatch(AGE_WORDS, words)],
      ["pay", wages],
      ["money", lastMatch(AMOUNT_PATTERN, words)],
      ["readable", lastMatch(COUNTER_WORDS, words)],
    ] as const
  ).reduce((best, next) =>
    // On the same last word the complete phrase wins ("product ID" over "ID").
    next[1].end > best[1].end || (next[1].end === best[1].end && next[1].start < best[1].start)
      ? next
      : best,
  );
  const [kind, hit] = nearest;
  if (hit.end === -1) return undefined;
  const gap = words.slice(hit.end);
  if (/[0-9٠-٩۰-۹]/.test(gap)) return undefined;
  const prefix = words.slice(0, hit.start);
  if (
    kind === "date" &&
    /اليوم(?!\p{L})|انتهاء|إصدار|سريان|موعد|التحاق|مباشر[ةت]|توقيع|تحرير|انعقاد|تجديد|جلسة|تسجيل|\b(?:issued?|expiry|expires?|effective|signed|filed|executed|reviewed|hearing|appointment|admitted|discharged|renewed|due|renewal|opening|admission|hire|start|end)\b/iu.test(
      words,
    )
  )
    return "event";
  if (kind === "money" || kind === "pay" || kind === "readable") {
    // The person's role, or purpose of an account, can itself sound like a sum.
    if (/(?:هوي[ةته]|الرقم الوظيفي|رقم (?:جواز|الهوية|الموظف))\s*$/u.test(prefix))
      return "identifier";
    if (
      /(?:رقم\s+(?:ال)?حساب|معرف\s+(?:ال)?حساب|\baccount (?:number|no\.?|id))\s*[:#]?\s*$/iu.test(
        prefix,
      )
    )
      return "account";
  }
  // An earlier sum of money must not unmask an intervening account, person or document.
  // In particular "reference value" isn't evidence of an amount on its own.
  if (
    (kind === "money" || kind === "pay" || kind === "readable") &&
    (gap.trim().length > 16 ||
      /(?:\bcard\b|\bbank\b|\bto\b|\bfrom\b|\bid\b|حساب|بطاقة|لحامل|باسم|هوية)/iu.test(gap) ||
      /[\n|;\u061b(]/u.test(gap) ||
      /(?:رقم|number|\bno\.?|\bid|#)\s*[:=]?\s*$/iu.test(gap))
  )
    return undefined;
  if (
    kind === "money" &&
    reference.end >= 0 &&
    /^(?:value|payment)$/i.test(words.slice(hit.start, hit.end)) &&
    /^\s*$/u.test(prefix.slice(reference.end)) &&
    words.slice(reference.start, reference.end).toLowerCase() === "reference"
  )
    return "reference";
  if (
    kind === "reference" ||
    kind === "deed" ||
    kind === "identifier" ||
    kind === "account" ||
    kind === "parcel"
  ) {
    const amount = lastMatch(AMOUNT_PATTERN, prefix);
    if (
      amount.end !== -1 &&
      !(kind === "account" && /(?:payroll|salary|pay|wage|راتب|رواتب)/iu.test(prefix)) &&
      AMOUNT_OF_REFERENCE_GAP.test(prefix.slice(amount.end)) &&
      !RECORD_LABEL.test(gap)
    )
      return "money";
    if (DATE_OF_RECORD.test(prefix) && !RECORD_LABEL.test(gap))
      return birth.end > date.end ? "birth" : "event";
    if (kind === "identifier" && /^(?:id|number)$/i.test(words.slice(hit.start, hit.end))) {
      if (reference.end !== -1 && /^\s*$/u.test(prefix.slice(reference.end))) return "reference";
    }
  }
  return kind;
};

/** What a text says about the numbers in it. Each table column's header is looked up once. */
export const numberContexts = (text: string) => {
  // Keyed by the end of a line and a column: the header found above that line, if any.
  const headers = new Map<string, string | undefined>();
  const phrases = new Map<string, NumberContext>();
  const contextOf = (words: string) => {
    if (!words.trim()) return undefined;
    if (phrases.has(words)) return phrases.get(words);
    const context = contextOfWords(words);
    if (phrases.size < 512 && words.length <= 128) phrases.set(words, context);
    return context;
  };
  let headerCells: string[] = [];
  let headerEnd = -1;
  let headerDelimiter = "";
  let rowStart = -1;
  let rowEnd = -1;
  let delimiter: "\t" | "|" | undefined;
  let separators: number[] = [];
  let column = 0;
  const headerOfColumn = (
    lineStart: number,
    column: number,
    delimiter: "\t" | "|",
  ): string | undefined => {
    const visited: Array<string> = [];
    let header: string | undefined;
    for (let end = lineStart - 1; end > 0;) {
      const key = `${end}:${column}:${delimiter}`;
      if (headers.has(key)) {
        header = headers.get(key);
        break;
      }
      visited.push(key);
      if (headerEnd !== end || delimiter !== headerDelimiter) {
        headerEnd = end;
        headerDelimiter = delimiter;
        headerCells = text.slice(text.lastIndexOf("\n", end - 1) + 1, end).split(delimiter);
      }
      if (headerCells.length < 2) break;
      const cell = headerCells[column]?.trim() ?? "";
      if (/\p{L}/u.test(cell) && !/[0-9٠-٩۰-۹]/.test(cell)) {
        header = cell;
        break;
      }
      end = text.lastIndexOf("\n", end - 1);
    }
    for (const key of visited) headers.set(key, header);
    return header;
  };

  return (start: number, end: number): NumberContext => {
    if (start < rowStart || start >= rowEnd || end > rowEnd) {
      rowStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
      const at = text.indexOf("\n", end);
      rowEnd = at < 0 ? text.length : at;
      const line = text.slice(rowStart, rowEnd);
      delimiter = line.includes("\t") ? "\t" : line.includes("|") ? "|" : undefined;
      separators = [];
      column = 0;
      if (delimiter !== undefined) {
        for (let at = line.indexOf(delimiter); at >= 0; at = line.indexOf(delimiter, at + 1))
          separators.push(rowStart + at);
      }
    }
    // Each detector visits numbers mostly in order, even across very wide sheets.
    while (column > 0 && (separators[column - 1] ?? 0) >= start) column--;
    while ((separators[column] ?? Infinity) < start) column++;
    const lineStart = rowStart;
    const cellStart = (separators[column - 1] ?? rowStart - 1) + 1;
    // The words of the number's own clause: a comma ends what an earlier word can say about it.
    const clause = text.slice(Math.max(cellStart, start - CONTEXT_REACH), start).split(/[,،;؛]/u);
    const nextSep = separators[column] ?? rowEnd;
    const after = text.slice(end, nextSep);
    const words = clause.at(-1) ?? "";
    const before = contextOf(words);
    // An era suffix is evidence of a date, not evidence against a birth date. In a
    // table the column header, not the era printed in each cell, decides its role.
    const withEra = (cue: NumberContext): NumberContext => {
      if (
        cue === "birth" ||
        cue === "identifier" ||
        cue === "account" ||
        cue === "contact" ||
        cue === "phoneField" ||
        EXPLICIT_RECORD.test(words)
      )
        return cue;
      if ((cue === "reference" || cue === "deed" || cue === "parcel") && EVENT_AFTER.test(after))
        return "date";
      return cue;
    };
    // A currency after it makes a number an amount, whatever record it belongs to.
    const unit = CURRENCY_AFTER.test(after)
      ? "money"
      : MEASURE_AFTER.test(after)
        ? "readable"
        : undefined;
    if (
      (before === "reference" || before === "deed" || before === "parcel") &&
      unit &&
      !RECORD_LABEL.test(words)
    )
      return unit;
    if (
      unit === "money" &&
      before === "identifier" &&
      /(?:\bvat|\btax|ضريبة القيمة المضافة)\s*[:=]?\s*$/iu.test(words)
    )
      return "money";
    if (before !== undefined) return withEra(before);
    if (unit) return unit;
    if (delimiter === undefined) {
      if (lineStart > 0 && !words.trim() && start - lineStart < 6) {
        const previous =
          text
            .slice(Math.max(0, lineStart - 64), lineStart - 1)
            .split("\n")
            .at(-1) ?? "";
        if (!/[0-9٠-٩۰-۹|\t]/u.test(previous)) return withEra(contextOf(previous));
      }
      return undefined;
    }
    // A two-cell tab row is a label and its value ("Customer no. <tab> 1…"); a wider row is a
    // record under a header row.
    if (separators.length === 1 && column === 1) {
      const cell = text.slice(rowStart, separators[0]);
      const label = /[0-9٠-٩۰-۹]/u.test(cell) ? undefined : contextOf(cell);
      if (label !== undefined) return label;
    }
    const header = headerOfColumn(lineStart, column, delimiter);
    return header === undefined ? undefined : contextOf(header);
  };
};

/**
 * Five digits or more standing alone: not part of a word, a lettered record number, a negative,
 * or an amount written with separators or decimals.
 */
const REFERENCE_DIGITS = new RegExp(
  `(?<![\\p{L}\\p{N}_.,٫٬-])${DIGIT}{5,}(?:(?=هـ+(?!\\p{L}))|(?![\\p{L}\\p{N}_]|[.,٫٬]${DIGIT}))`,
  "gu",
);
const SHORT_OR_COMPOSITE =
  /(?<![\p{L}\p{N}_./-])(?:[A-Za-z]{1,8}[-/]?)?(?:[0-9٠-٩۰-۹]{1,6}(?:\.[0-9٠-٩۰-۹]{1,6}){2}|[0-9٠-٩۰-۹]{1,20})(?:[-/][\p{L}\p{N}]{1,14}){0,4}(?![\p{L}\p{N}_/-]|[.,٫٬][0-9٠-٩۰-۹])/gu;
const RECORD_PREFIX =
  /^(?:INV|CLM|ORD|PO|TKT|TCK|POL|CASE|CNT|CTR|TXN|REF|DOC|REC|INC|TRX|DCK|RCPT|RMA)[-/]/u;
const EXPLICIT_RECORD =
  /(?:\b(?:number|no\.?|id)|#|رقم(?:\s+(?:ال)?[\p{L}]{2,14}){0,2})\s*[:#./]?\s*$/iu;
const GEO_PAIR =
  /(?<![\p{N}.])[+-]?[0-9]{1,2}\.[0-9]{4,12}\s{0,3}[,،]\s{0,3}[+-]?[0-9]{1,3}\.[0-9]{4,12}(?![\p{N}.])/gu;

/** How long a bank's own account numbers run. Only the text's words make a shorter one an account. */
const isAccountLength = (digits: number): boolean => digits >= 10 && digits <= 20;
const TEN_DIGITS = new RegExp(`(?<!${DIGIT})${DIGIT}{10}(?!${DIGIT})`, "gu");
const FIFTEEN_DIGITS = new RegExp(`(?<!${DIGIT})${DIGIT}{15}(?!${DIGIT})`, "gu");
/** Digits in groups split by single spaces or dashes ("1087-654-321", "300 123 456 789 003"). */
const GROUPED_DIGITS = new RegExp(
  `(?<!${DIGIT}[ -]?)${DIGIT}+(?:[ -]${DIGIT}+)+(?![ -]?${DIGIT})`,
  "gu",
);

// Crossing a row or cell is justified only by a complete fixed format, or by a
// field label and a premise stronger than two numbers happening to be neighbours.
const DAMAGED = /[\r\n\t\u00a0\u2009\u200b-\u200f\u061c\ufeff]| {2}/u;
const SPLIT_ID = new RegExp(
  `(?<!${DIGIT}[-./]?)(?:[3٣۳](?:${SCAN_GAP}${DIGIT}){13}${SCAN_GAP}[3٣۳]|${DIGIT}(?:${SCAN_GAP}${DIGIT}){9})(?![-./]?${DIGIT})`,
  "gu",
);
const SPLIT_MOBILE = new RegExp(
  `(?<!${DIGIT}[-./]?)(?:[0٠۰]|(?:\\+|00|٠٠|۰۰)?[9٩۹][6٦۶][6٦۶])${SCAN_GAP}[5٥۵](?:${SCAN_GAP}${DIGIT}){8}(?![-./]?${DIGIT})`,
  "gu",
);
const SPLIT_RECORD =
  /(?<![\p{L}\p{N}_])(?:[A-Z]{1,4}[\s\u200b-\u200f\u061c]{1,3})?[A-Z]{1,6}[\s\u200b-\u200f\u061c]{0,3}[-/][\s\u200b-\u200f\u061c-]{0,3}[0-9٠-٩۰-۹]{4,20}(?![\p{L}\p{N}])/gu;
const SPLIT_ACCOUNT =
  /(?<!\p{N})\p{Nd}{1,19}(?:[\u00a0\u2009\u200b-\u200f\u061c\ufeff]{1,3}\p{Nd}{1,19})+(?!\p{N})/gu;

/**
 * National IDs and iqamas, registration numbers named as such, VAT numbers (fifteen digits, 3
 * first and last), ten digits after a phone word, references of five digits or more, and the
 * number called a bank account. No check digit is used: the words say what a mistyped one is too.
 */
const findIdentifiers = (text: string): ReadonlyArray<DetectedEntity> => {
  const found: Array<DetectedEntity> = [];
  const contextOfNumber = numberContexts(text);
  for (const date of calendarDates(text, contextOfNumber)) {
    if (date.birth) found.push({ start: date.start, end: date.end, kind: "DATE" });
  }
  for (const match of toLatinDigits(text).matchAll(GEO_PAIR)) {
    const [latitude, longitude] = match[0].split(/[,،]/).map(Number);
    if (
      latitude !== undefined &&
      longitude !== undefined &&
      Math.abs(latitude) <= 90 &&
      Math.abs(longitude) <= 180
    ) {
      found.push({ start: match.index, end: match.index + match[0].length, kind: "LOCATION" });
    }
  }
  for (const match of text.matchAll(SHORT_OR_COMPOSITE)) {
    const start = match.index;
    const end = start + match[0].length;
    const raw = toLatinDigits(match[0]);
    if (/^[0-9]{5,}$/.test(raw)) continue;
    if (STANDARDS.has(raw.split(/[-/]/)[0] ?? "")) continue;
    const context = contextOfNumber(start, end);
    const explicit = EXPLICIT_RECORD.test(text.slice(Math.max(0, start - 38), start));
    if (raw.includes(".") && !explicit && context !== "deed" && context !== "reference") continue;
    const digits = raw.replace(/[^0-9]/g, "").length;
    if (context === "phoneField" && /^[0-9]{2,4}$/.test(raw)) {
      found.push({ start, end, kind: "PHONE" });
    } else if (context === "parcel") {
      found.push({ start, end, kind: "PARCEL" });
    } else if (
      (context === "reference" || context === "deed") &&
      (digits >= 5 || (explicit && digits >= 2) || (digits >= 3 && /[a-z]/i.test(raw)))
    ) {
      found.push({ start, end, kind: context === "deed" ? "DEED" : "CASE" });
    } else if (RECORD_PREFIX.test(raw) && digits >= 4 && !readableNumber(context)) {
      found.push({ start, end, kind: "CASE" });
    } else if (
      context === "identifier" &&
      ((digits >= 2 && explicit) || (digits >= 4 && /[a-z]/i.test(raw)))
    ) {
      found.push({ start, end, kind: "ID" });
    }
  }
  const lineAfter = (end: number): string => {
    const lineBreak = text.indexOf("\n", end);
    return text.slice(end, lineBreak === -1 ? text.length : lineBreak);
  };
  for (const match of text.matchAll(REFERENCE_DIGITS)) {
    const end = match.index + match[0].length;
    const context = contextOfNumber(match.index, end);
    if (context === "phoneField" && match[0].length < 10) {
      found.push({ start: match.index, end, kind: "PHONE" });
    } else if (
      context === "reference" ||
      context === "deed" ||
      context === "parcel" ||
      context === "identifier"
    ) {
      found.push({
        start: match.index,
        end,
        kind:
          context === "deed"
            ? "DEED"
            : context === "parcel"
              ? "PARCEL"
              : context === "reference"
                ? "CASE"
                : "ID",
      });
    } else if (
      context === "account" ||
      // An Arabic line read left to right: the number stands before the words that name it.
      (context === undefined &&
        isAccountLength(match[0].length) &&
        ACCOUNT_WORDS_AFTER.test(lineAfter(end)))
    ) {
      found.push({ start: match.index, end, kind: "ACCOUNT" });
    }
  }
  for (const match of text.matchAll(TEN_DIGITS)) {
    const end = match.index + match[0].length;
    const context = contextOfNumber(match.index, end);
    // 1 and 2 start a person's ID or iqama; 70 starts an establishment's unified national number.
    const idShaped = /^(?:[12]|70)/.test(toLatinDigits(match[0]));
    if (
      context === "identifier" ||
      ((context === undefined ||
        context === "date" ||
        context === "event" ||
        context === "birth") &&
        idShaped)
    ) {
      found.push({ start: match.index, end, kind: "ID" });
    } else if (context === "contact" || context === "phoneField") {
      found.push({ start: match.index, end, kind: "PHONE" });
    }
  }
  // Written in groups, an identifier is masked only where the text names it as one: grouped
  // digits are as often a phone number or an amount.
  for (const match of text.matchAll(GROUPED_DIGITS)) {
    const digits = match[0].replace(/[ -]/g, "").length;
    const end = match.index + match[0].length;
    const context = contextOfNumber(match.index, end);
    if ((digits === 10 || digits === 15) && context === "identifier") {
      found.push({ start: match.index, end, kind: "ID" });
    } else if (isAccountLength(digits) && context === "account") {
      found.push({ start: match.index, end, kind: "ACCOUNT" });
    }
  }
  for (const match of text.matchAll(FIFTEEN_DIGITS)) {
    const end = match.index + match[0].length;
    const vatShaped = /^3[0-9]{13}3$/.test(toLatinDigits(match[0]));
    if (vatShaped || contextOfNumber(match.index, end) === "identifier") {
      found.push({ start: match.index, end, kind: "ID" });
    }
  }
  if (DAMAGED.test(text)) {
    for (const match of text.matchAll(SPLIT_ACCOUNT)) {
      if (!isAccountLength(match[0].replace(/\P{Nd}/gu, "").length)) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (contextOfNumber(start, end) === "account") found.push({ start, end, kind: "ACCOUNT" });
    }
    for (const match of text.matchAll(SPLIT_MOBILE)) {
      const end = match.index + match[0].length;
      if (DAMAGED.test(match[0])) found.push({ start: match.index, end, kind: "PHONE" });
    }
    for (const match of text.matchAll(SPLIT_ID)) {
      if (!DAMAGED.test(match[0])) continue;
      const start = match.index;
      const context = contextOfNumber(start, start + 1);
      if (context === "identifier") found.push({ start, end: start + match[0].length, kind: "ID" });
    }
    for (const match of text.matchAll(SPLIT_RECORD)) {
      if (!DAMAGED.test(match[0])) continue;
      const start = match.index;
      const cue = contextOfNumber(start, start + 1);
      const prefix = match[0].split(/[-/]/u)[0]?.replace(/[\s\u200b-\u200f\u061c]/gu, "") ?? "";
      if (STANDARDS.has(prefix)) continue;
      const kind =
        cue === "reference"
          ? "CASE"
          : cue === "deed"
            ? "DEED"
            : cue === "parcel"
              ? "PARCEL"
              : cue === "identifier" || /^(?:MRN|NID|CR|TRN|SSN)$/u.test(prefix)
                ? "ID"
                : undefined;
      if (kind) found.push({ start, end: start + match[0].length, kind });
    }
  }
  return found;
};

/**
 * A record's number in capitals, a hyphen and digits (`MRN-1788876`, `NID-44820193`), which name
 * detectors pass over. A token joined on by a slash, dot or hyphen is part of an address or a
 * longer name, and standards keep their numbers.
 */
const LETTERED_RECORD = new RegExp(
  `(?<![\\p{L}\\p{N}_/.-])([A-Z]{2,5})-${DIGIT}{5,}(?![\\p{L}\\p{N}_]|[-/.][\\p{L}\\p{N}])`,
  "gu",
);
export const STANDARDS = new Set([
  "ISO",
  "IEC",
  "RFC",
  "IEEE",
  "SASO",
  "NIST",
  "CVE",
  "SKU",
  "ISBN",
  "LOT",
  "PRD",
  "HTTP",
  "DIN",
  "ASTM",
]);

const findLetteredRecords = (text: string): ReadonlyArray<DetectedEntity> =>
  [...text.matchAll(LETTERED_RECORD)].flatMap((match) =>
    STANDARDS.has(match[1] ?? "") ||
    PRODUCT.test(text.slice(Math.max(0, match.index - CONTEXT_REACH), match.index))
      ? []
      : [{ start: match.index, end: match.index + match[0].length, kind: "ID" as const }],
  );

/**
 * A bank's or a document's serial: two to four capitals and ten digits or more, no hyphen
 * (`IB09876543210987654321098`). Ten digits is longer than a model number or a version runs.
 */
const LETTERED_SERIAL = new RegExp(
  `(?<![\\p{L}\\p{N}_/.-])([A-Z]{2,4})${DIGIT}{10,}(?![\\p{L}\\p{N}_]|[-/.][\\p{L}\\p{N}])`,
  "gu",
);

const findLetteredSerials = (
  text: string,
  ibans: ReadonlyArray<DetectedEntity>,
): ReadonlyArray<DetectedEntity> =>
  [...text.matchAll(LETTERED_SERIAL)].flatMap((match) => {
    const end = match.index + match[0].length;
    return STANDARDS.has(match[1] ?? "") ||
      ibans.some((iban) => match.index < iban.end && end > iban.start)
      ? []
      : [{ start: match.index, end, kind: "ID" as const }];
  });

/** Hosts that only shorten a link: where one leads cannot be told from the link itself. */
const SHORTLINK_HOSTS = new Set(
  "alah.li bit.ly tinyurl.com t.co goo.gl is.gd ow.ly rb.gy cutt.ly t.ly qrco.de s.id shorturl.at".split(
    " ",
  ),
);
const VERIFY_IN_ADDRESS =
  /verif|validat|authenti|certificat|attest|inquir|e-?service|(?<![a-z])qr(?![a-z])/iu;
/** A part of an address that points at one record: a number, a long code, a parameter's value. */
const RECORD_IN_ADDRESS = /[0-9]{5,}|[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]{5,}|[?&][^=&#]+=[^&#]{4,}/u;
/** Words that say a link is there to check the document it is printed on. */
const VERIFY_WORDS =
  /التحقق|للتحقق|تحقق|توثيق|للتأكد|(?<![a-z])(?:verify|verification|verified|verifying|validate|validation|authenticity|scan the qr)(?![a-z])/iu;
const VERIFY_REACH = 96;

/** The host and the rest of a web address, read without a URL parser: clients share this file. */
const partsOfAddress = (address: string): { readonly host: string; readonly rest: string } => {
  const bare = address.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "");
  const cut = bare.search(/[/?#]/u);
  const host = (cut === -1 ? bare : bare.slice(0, cut)).replace(/:\d+$/u, "").toLowerCase();
  return { host: host.replace(/^www\./u, ""), rest: cut === -1 ? "" : bare.slice(cut) };
};

const hostIs = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

/**
 * True for a link that opens the document it stands on, or a record of it, as issued: a bank's
 * or a ministry's verification link, a shortened link, a link with "verify" and a record in it.
 * Whoever opens it reads the unmasked original, so it is personal data whatever it looks like.
 */
export const isVerificationUrl = (address: string): boolean => {
  const { host, rest } = partsOfAddress(address.trim());
  if (!host.includes(".")) return false;
  const path = rest.replace(/^\/+$/u, "");
  if (path === "") return false;
  if ([...SHORTLINK_HOSTS].some((domain) => hostIs(host, domain))) return true;
  if (/^(?:qr|verify|verification|validate)\./u.test(host)) return true;
  const record = RECORD_IN_ADDRESS.test(path);
  const verifies = VERIFY_IN_ADDRESS.test(`${host}${path}`);
  // A ministry's link to a record or to a service about one; its front page names nobody.
  if (hostIs(host, "gov.sa")) return record || verifies;
  return record && verifies;
};

const ADDRESS_CHARACTERS = "[^\\s<>\"'`()\\[\\]{}|\\u0600-\\u06FF]";
/** A web address: with its scheme, or without one on a host that is known to carry records. */
const WEB_ADDRESS = new RegExp(
  `(?<![\\p{L}\\p{N}@./-])(?:https?:\\/\\/${ADDRESS_CHARACTERS}+|(?:[a-z0-9-]+\\.)*(?:gov\\.sa|${[
    ...SHORTLINK_HOSTS,
  ]
    .map((host) => host.replace(".", "\\."))
    .join("|")})\\/${ADDRESS_CHARACTERS}+)`,
  "giu",
);

/**
 * Links that verify a document: by where they point (`isVerificationUrl`), or by the words
 * beside them ("To verify the letter … visit", "للتحقق"). Other links are left to the detection
 * service: a page of documentation is full of links that name nobody.
 */
const findVerificationUrls = (text: string): ReadonlyArray<DetectedEntity> => {
  const found: Array<DetectedEntity> = [];
  for (const match of text.matchAll(WEB_ADDRESS)) {
    const address = match[0].replace(/[.,;:!?،؛]+$/u, "");
    const end = match.index + address.length;
    const lineStart = text.lastIndexOf("\n", match.index - 1) + 1;
    const lineBreak = text.indexOf("\n", end);
    const around =
      text.slice(Math.max(lineStart, match.index - VERIFY_REACH), match.index) +
      " " +
      text.slice(end, Math.min(lineBreak === -1 ? text.length : lineBreak, end + VERIFY_REACH));
    const pointsSomewhere = partsOfAddress(address).rest.replace(/^\/+$/u, "") !== "";
    if (isVerificationUrl(address) || (pointsSomewhere && VERIFY_WORDS.test(around))) {
      found.push({ start: match.index, end, kind: "URL" });
    }
  }
  return found;
};

/**
 * Every fixed-format identifier in a text: IBANs, account, identity, record and serial numbers,
 * phones, emails, and the links that verify a document.
 */
export const findFixedFormats = (text: string): ReadonlyArray<DetectedEntity> => {
  const ibans = findIbans(text);
  const entities: Array<DetectedEntity> = [
    ...ibans,
    ...findIdentifiers(text),
    ...findLetteredRecords(text),
    ...findLetteredSerials(text, ibans),
    ...findVerificationUrls(text),
  ];
  for (const { kind, source } of PATTERNS) {
    for (const match of text.matchAll(new RegExp(source, "gu"))) {
      entities.push({ start: match.index, end: match.index + match[0].length, kind });
    }
  }
  return entities;
};
