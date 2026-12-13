/** Positions always address the original UTF-16 string, even with bidi marks or Eastern digits. */
export const toLatinDigits = (value: string): string =>
  value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));

const YEAR = "(?:1[2-6][0-9]{2}|1[89][0-9]{2}|2[01][0-9]{2})";
const GAP = "[ \\u00a0\\u2009\\u200e\\u200f\\u061c]{0,4}";
const SEP = GAP + /[/\\.\-\u2010-\u2014−٫]/u.source + GAP;
const MONTH = [
  "محرم",
  "صفر",
  "ربيع (?:ال)?(?:أول|اول|ثاني|آخر|اخر)",
  "جماد[ىي] (?:ال)?(?:أولى|اولى|ثانية|آخرة|اخر[ةه])",
  "رجب",
  "شعبان",
  "رمضان",
  "شوال",
  "ذ[وي] (?:ال)?(?:قعد[ةه]|حج[ةه])",
  "يناير",
  "فبراير",
  "مارس",
  "[أا]بريل",
  "مايو",
  "يونيو",
  "يوليو",
  "[أا]غسطس",
  "سبتمبر",
  "[أا]كتوبر",
  "نوفمبر",
  "ديسمبر",
  "jan(?:uary)?",
  "feb(?:ruary)?",
  "mar(?:ch)?",
  "apr(?:il)?",
  "may",
  "jun(?:e)?",
  "jul(?:y)?",
  "aug(?:ust)?",
  "sep(?:t|tember)?",
  "oct(?:ober)?",
  "nov(?:ember)?",
  "dec(?:ember)?",
].join("|");
const WRITTEN = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:[0-9]{1,2} (?:من )?(?:" +
    MONTH +
    ")\\.?|(?:" +
    MONTH +
    ")\\.? [0-9]{1,2}(?:st|nd|rd|th)?),? " +
    YEAR +
    "(?![0-9])",
  "giu",
);
const NUMERIC = new RegExp(
  "(?<![0-9])(?:" +
    YEAR +
    SEP +
    "[0-9]{1,2}" +
    SEP +
    "[0-9]{1,2}|[0-9]{1,2}" +
    SEP +
    "[0-9]{1,2}" +
    SEP +
    YEAR +
    "|[0-9]{8})(?![0-9])",
  "gu",
);
const ERA =
  /^[ \u061c\u200e\u200f]*(?:ه(?:ـ+|جري(?:ة|اً?|ًا?)?)?|م(?:يلادي(?:ة|اً?|ًا?)?)?|AH|AD|CE)(?!\p{L})/iu;
const YEAR_ONLY = new RegExp("(?<![0-9])" + YEAR + "(?![0-9])", "gu");

export const BIRTH_WORDS =
  /ميلاد(?:ها?)?(?![ية])|تاريخ ميلادي(?= الشخصي)|ولاد[ةته]|مولود[ةه]?|مواليد|مَ?وْ?لِ?د(?:ها?)?|وُلد(?:ت)?|(?<!\p{L})و?ولد(?:ت)?(?=\s*(?:في|ب?تاريخ|يوم|[:٠-٩۰-۹0-9]))|(?<![a-z])(?:birth(?:day|[ -]?date)?|born|d\.?\s?o\.?\s?b\.?)(?![a-z])/giu;
export const EVENT_WORDS =
  /ت[اأ]ريخ|الموافق|التقويم|هجري|ميلادي|مؤرخ|محرّ?ر في|اعتبار(?:اً?|ًا?)? من|انتهاء|إصدار|سريان|توقيع|تحرير|انعقاد|تجديد|تسجيل|موعد|التحاق|مباشر[ةت]|اليوم(?!\p{L})|(?<![a-z])(?:date|dated|issued|expires?|expiry|effective|signed|filed|executed|calendar|hijri|gregorian|reviewed|hearing|appointment|admitted|discharged|renewed|due on)(?![a-z])/giu;

export interface CalendarDate {
  readonly start: number;
  readonly end: number;
  /** Includes an era suffix for classifying detector spans, not for the replacement. */
  readonly through: number;
  readonly birth: boolean;
  readonly event: boolean;
  /** "Date" alone is not evidence against a detector that recognized a birthday. */
  readonly definiteEvent: boolean;
  readonly isoDay?: number;
}

const dayOf = (year: number, month: number, day: number): number | undefined => {
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  // A Hijri date shape isn't a licence to invent a Gregorian equivalent.
  if (year >= 1200 && year <= 1699) return day <= 30 ? Number.NaN : undefined;
  if (year < 1800 || year > 2199) return undefined;
  const value = Date.UTC(year, month - 1, day);
  return new Date(value).getUTCMonth() === month - 1 ? value / 86_400_000 : undefined;
};

const numericDay = (raw: string): { readonly isoDay?: number } | undefined => {
  const groups = raw.match(/[0-9]+/g) ?? [];
  const orders =
    groups.length === 1
      ? [
          [raw.slice(0, 4), raw.slice(4, 6), raw.slice(6)],
          [raw.slice(4), raw.slice(2, 4), raw.slice(0, 2)],
        ]
      : [groups[0]?.length === 4 ? groups : groups.toReversed()];
  for (const [year, month, day] of orders) {
    const isoDay = dayOf(Number(year), Number(month), Number(day));
    if (isoDay !== undefined)
      return !Number.isFinite(isoDay) || year !== groups[0] || groups.length !== 3
        ? {}
        : { isoDay };
    if (groups[0]?.length !== 4 && dayOf(Number(year), Number(day), Number(month)) !== undefined)
      return {};
  }
  return undefined;
};

// Saudi forms often print the same birthday twice, one date in each calendar.
// Never carry the label across a new field, table cell or sentence.
const EQUIVALENT =
  /^[ ،,\u061c\u200e\u200f]*(?:\(?(?:و?الموافق|ويوافق|ما يعادل|يقابله|corresponding to|equivalent to|i\.e\.)[ :,(]*|[=(/] *)$/iu;

export const calendarDates = (
  text: string,
  context: (start: number, end: number) => string | undefined,
): ReadonlyArray<CalendarDate> => {
  const normalized = toLatinDigits(text);
  const out: Array<CalendarDate> = [];
  const add = (
    match: RegExpMatchArray & { index: number },
    form: "numeric" | "written" | "year",
  ) => {
    const start = match.index;
    const end = start + match[0].length;
    const cue = context(start, end);
    const datedRecord =
      (cue === "reference" || cue === "deed") &&
      form !== "year" &&
      /(?:\bon|(?<!\p{L})في)\s*[:(]?\s*$/iu.test(text.slice(Math.max(0, start - 12), start));
    const explicit = cue === "date" || cue === "event" || cue === "birth" || datedRecord;
    const era = ERA.exec(text.slice(end, end + 16));
    if (form === "year" && cue !== "birth" && !era) return;
    if (form === "numeric" && /^[0-9]{8}$/.test(match[0]) && !explicit && !era) return;
    // A literal record number wins even when its digits could form a calendar date.
    if (!explicit && cue !== undefined && !["readable", "money", "pay"].includes(cue)) return;
    if (!explicit && /[\p{L}\p{N}][-_/]$/u.test(text.slice(Math.max(0, start - 2), start))) return;
    const day = form === "numeric" ? numericDay(match[0]) : {};
    if (!day) return;
    out.push({
      start,
      end,
      through: end + (era?.[0].length ?? 0),
      birth: cue === "birth",
      event: cue === "date" || cue === "event" || datedRecord,
      definiteEvent: cue === "event" || datedRecord,
      ...(day.isoDay !== undefined &&
      !/(?:هـ*|هجري|AH)/iu.test(era?.[0] ?? "") &&
      !/(?:هجري|hijri|\bAH\b)[^\d\n;؛\t]{0,22}$/iu.test(
        normalized.slice(Math.max(0, start - 32), start),
      )
        ? day
        : {}),
    });
  };
  for (const match of normalized.matchAll(NUMERIC)) add(match, "numeric");
  for (const match of normalized.matchAll(WRITTEN)) add(match, "written");
  for (const match of normalized.matchAll(YEAR_ONLY)) add(match, "year");
  out.sort((a, b) => a.start - b.start || b.end - a.end);
  const nonOverlapping: Array<CalendarDate> = [];
  for (const date of out) {
    const prev = nonOverlapping.at(-1);
    if (prev && prev.end > date.start) continue;
    if (
      prev?.birth &&
      date.start - prev.through <= 36 &&
      EQUIVALENT.test(text.slice(prev.through, date.start))
    ) {
      nonOverlapping.push({ ...date, birth: true, event: false, definiteEvent: false });
    } else nonOverlapping.push(date);
  }
  return nonOverlapping;
};
