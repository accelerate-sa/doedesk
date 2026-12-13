import * as NodeCrypto from "node:crypto";

import { calendarDates, toLatinDigits } from "./calendar.ts";
import { type DetectedEntity, type Detector, resolveOverlaps } from "./detect.ts";
import { numberContexts } from "./fixedFormats.ts";
import { type EntityKind, placeholderPattern } from "./placeholders.ts";
import { makeValueMatcher } from "./valueMatch.ts";

/** Separate from NER: these are useful facts in some jobs and intentionally hidden in others. */
export interface Protection {
  readonly dates: "keep" | "hide" | "relative";
  readonly ages: "keep" | "hide" | "bands";
  readonly roles: boolean;
  readonly places: boolean;
  readonly amounts: boolean;
  readonly salaries: boolean;
  readonly terms: ReadonlyArray<string>;
}

const AGE =
  /(?:\b(?:age[d]?|age in years)\b|العمر|عمر(?:ه[ا]?)?|السن|سن(?:ه|ها))\s{0,6}[:=]?\s{0,6}([0-9]{1,3})(?![0-9/.-])|(?<![0-9])([0-9]{1,3})(?=[ -]*(?:years?[ -]old|y\/o|عام(?:اً?|ًا?)? من العمر|سنة من العمر))/giu;
const MONEY =
  /(?<![\p{N}.,٫٬])(?:[0-9]{1,3}(?:[٬,\u00a0\u2009 ][0-9]{3})+|[0-9]+)(?:[.٫][0-9]+)?(?![\p{N}])/gu;
const UNIT =
  /^(?:[$€£﷼]|SAR|SR|USD|GBP|AED|QAR|EUR|KWD|BHD|ريال(?:اً)?|ر\.?\s?س\.?|دولار|درهم|دينار)(?!\p{L})/iu;
const ROLE =
  /(?<!\p{L})(?:(?:chief (?:executive|financial|technology|operating|legal|information|medical|compliance) officer)|(?:managing|executive|medical|finance|sales|human resources|HR) director|(?:vice )?president|(?:senior |junior |lead |general )?(?:manager|director|counsel|lawyer|engineer|consultant|accountant|analyst|surgeon|nurse|physician|partner)|(?:co-?)?founder|CEO|CFO|CTO|COO|CHRO|CIO|[وبفل]?(?:ال)?(?:رئيس(?:ة)? (?:ال)?(?:مجلس الإدارة|القسم|الدائرة|التنفيذي)|مدير[ةه]? (?:ال)?(?:عام[ةه]?|تنفيذي[ةه]?|مالي[ةه]?|الموارد البشرية|المبيعات|الفرع|القسم)|مدير[ةه]?|مستشار[ةه]?|محامي[ةه]?|مؤسس[ةه]?|مهندس[ةه]?|محاسب[ةه]?|طبيب[ةه]?|ممرض[ةه]?|استشاري[ةه]?|قاض(?:ي|ٍ)?|مدع(?:ي|ٍ)|مدعى عليه[ا]?))(?!\p{L})/giu;
const PLACE =
  /(?<!\p{L})(?:Riyadh|Jeddah|Dammam|Khobar|Mecca|Makkah|Medina|Madinah|Dhahran|Abha|Tabuk|Jubail|Taif|Qassim|Hail|Najran|Jazan|Dubai|Abu Dhabi|Doha|Manama|Muscat|Kuwait City|Amman|Cairo|Beirut|London|New York|[وبفل]?(?:الرياض|جدة|الدمام|الخبر|مكة(?: المكرمة)?|المدينة المنورة|الظهران|أبها|تبوك|الجبيل|الطائف|القصيم|حائل|نجران|جازان|دبي|أبو ?ظبي|الدوحة|المنامة|مسقط|الكويت|عمّان|القاهرة|بيروت|لندن|نيويورك))(?!\p{L})/giu;
const JOB_FIELD =
  /(?:\b(?:position|job title|occupation|role)|المسمى الوظيفي|المهنة|الوظيفة)\s*[:=]\s*([^\r\n.,؛،;\t|]{2,72})/giu;
const PLACE_FIELD =
  /(?:\b(?:city|town|location|province|district)|المدينة|المنطقة|البلدة|مقر العمل|محل الإقامة)\s*[:=]\s*([^\r\n.,؛،;\t|]{2,52})/giu;
// A bullet can belong to a title. Treat it as a separator only before another field.
const NEXT_FIELD =
  /(?:[·•‧●◦▪‣◆]|(?<=[ \u00a0])[–—](?=[ \u00a0]))(?=[ \u00a0]{0,8}\p{L}[\p{L}\p{M}\p{N} \u00a0/_()-]{0,36}[:=])/gu;

const fields = (text: string, choice: Protection): Array<DetectedEntity> => {
  const out: Array<DetectedEntity> = [];
  const find = (pattern: RegExp, kind: EntityKind, source = text) => {
    for (const match of source.matchAll(pattern)) {
      const value = (match[1] ?? match[0]).trim();
      const start = match.index + match[0].lastIndexOf(value);
      if (value.length > 0) out.push({ start, end: start + value.length, kind });
    }
  };
  const normalized = toLatinDigits(text);
  const context = numberContexts(text);
  if (choice.dates !== "keep") {
    for (const d of calendarDates(text, context)) {
      if (d.birth) continue;
      // Give relative timing only for explicitly dated, unambiguous Gregorian events.
      out.push({
        start: d.start,
        end: d.end,
        kind: choice.dates === "relative" && d.event && d.isoDay !== undefined ? "DAY" : "EVENT",
      });
    }
  }
  if (choice.ages !== "keep") {
    const age = (start: number, value: string) => {
      if (!/^\d{1,3}$/u.test(value) || Number(value) > 125) return;
      out.push({
        start,
        end: start + value.length,
        kind:
          choice.ages === "bands" && Number(value) >= 20 && Number(value) < 110 ? "BAND" : "AGE",
      });
    };
    for (const m of normalized.matchAll(
      /(?<![\p{L}\p{N}.,/:-])\d{1,3}(?![\p{L}\p{N}/:-]|[.,]\d)/gu,
    )) {
      if (context(m.index, m.index + m[0].length) === "age") age(m.index, m[0]);
    }
    for (const match of normalized.matchAll(AGE)) {
      const value = match[1] ?? match[2];
      if (value !== undefined) age(match.index + match[0].lastIndexOf(value), value);
    }
  }
  const fieldText =
    choice.roles || choice.places || choice.amounts || choice.salaries
      ? text.replace(NEXT_FIELD, ";")
      : text;
  if (choice.roles) {
    find(ROLE, "ROLE");
    find(JOB_FIELD, "ROLE", fieldText);
  }
  if (choice.places) {
    find(PLACE, "PLACE");
    find(PLACE_FIELD, "PLACE", fieldText);
  }
  if ((choice.roles || choice.places) && /[\t|]/u.test(text)) {
    let headers: Array<EntityKind | undefined> = [];
    for (const line of text.matchAll(/[^\n]+/gu)) {
      if (!/[\t|]/u.test(line[0])) {
        headers = [];
        continue;
      }
      const cells = line[0].split(line[0].includes("\t") ? "\t" : "|");
      const row = cells.map((s): EntityKind | undefined => {
        if (
          choice.roles &&
          /^(?:job title|position|occupation|role|المسمى الوظيفي|المهنة|الوظيفة)$/iu.test(s.trim())
        )
          return "ROLE";
        if (
          choice.places &&
          /^(?:city|town|location|province|district|المدينة|المنطقة|البلدة|مقر العمل|محل الإقامة)$/iu.test(
            s.trim(),
          )
        )
          return "PLACE";
        return undefined;
      });
      let active = headers;
      if (row.some(Boolean)) {
        headers = row;
        // Two cells can either be a field and its value, or the head of a narrow sheet.
        // Preserve the column rule for later rows in both cases.
        if (
          cells.length !== 2 ||
          !row[0] ||
          row[1] ||
          /^(?:name|id|age|salary|amount|pay|date|department|status|الاسم|الرقم|العمر|الراتب|المبلغ|التاريخ|القسم|الحالة)$/iu.test(
            cells[1]?.trim() ?? "",
          )
        )
          continue;
        active = [undefined, row[0]];
      } else if (headers.length !== cells.length) {
        headers = [];
        continue;
      }
      let offset = line.index;
      for (const [column, cell] of cells.entries()) {
        const kind = active[column];
        const value = cell.trim();
        const start = offset + cell.indexOf(value);
        if (kind && value && /\p{L}/u.test(value))
          out.push({ start, end: start + value.length, kind });
        offset += cell.length + 1;
      }
    }
  }
  if (choice.amounts || choice.salaries) {
    const moneyContext = fieldText === text ? context : numberContexts(fieldText);
    for (const match of normalized.matchAll(MONEY)) {
      const start = match.index;
      const end = start + match[0].length;
      const left =
        fieldText
          .slice(Math.max(0, start - 54), start)
          .split(/[\n;؛،|]/u)
          .at(-1) ?? "";
      const right = text.slice(end, end + 20).trimStart();
      const unit =
        UNIT.test(right) ||
        UNIT.test(left.trimEnd().split(/\s+/u).at(-1) ?? "") ||
        /[$£€﷼]\s*$/u.test(left);
      const cue = moneyContext(start, end);
      const pay =
        cue === "pay" ||
        /(?<!\p{L})(?:[وف]?(?:لل|[بكل]?(?:ال)?)(?:راتب(?:ها?)?|أجر|مكافأة)|salary|wages?|bonus|(?:base|gross|net) pay)\s*[:=]?\s*(?:SAR|USD|AED|ريال|[$£€﷼])?\s*$/iu.test(
          left,
        ) ||
        /^(?:راتب|أجر|salary|wages?)(?!\p{L})/iu.test(right);
      if (pay) out.push({ start, end, kind: "PAY" });
      else if (choice.amounts && (unit || cue === "money")) out.push({ start, end, kind: "MONEY" });
    }
  }
  return out;
};

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

export const protectionStamp = (
  choice: Protection | undefined,
  projectId: string,
): string | undefined => {
  if (
    !choice ||
    (choice.dates === "keep" &&
      choice.ages === "keep" &&
      !choice.roles &&
      !choice.places &&
      !choice.salaries &&
      !choice.amounts &&
      choice.terms.length === 0)
  )
    return undefined;
  return hash(
    JSON.stringify([
      projectId,
      choice.dates,
      choice.ages,
      choice.roles,
      choice.places,
      choice.salaries,
      choice.amounts,
      choice.terms.toSorted(),
    ]),
  ).slice(0, 24);
};

export const protectionFor = (choice: Protection, projectId: string) => {
  const stamp = protectionStamp(choice, projectId);
  if (!stamp) return undefined;
  const terms = choice.terms.map((word) => word.trim()).filter(Boolean);
  const matcher = makeValueMatcher(
    terms.map((surface) => ({ surface: toLatinDigits(surface), anyCase: true, id: "TERM" })),
  );
  const scope = hash(projectId);
  return {
    scope,
    stamp,
    wrap: (detector: Detector): Detector => ({
      detect: async (texts) => {
        const answers = await detector.detect(texts);
        return texts.map((text, index) => {
          const original = answers[index];
          if (!original) throw new Error("Missing detection result.");
          const taken = [...text.matchAll(placeholderPattern())].map((m) => ({
            start: m.index,
            end: m.index + m[0].length,
          }));
          const additional = fields(text, choice);
          for (const match of matcher?.find(toLatinDigits(text)) ?? []) {
            for (const piece of text.slice(match.start, match.end).matchAll(/[^\n\t\r]+/gu)) {
              const start = match.start + piece.index;
              additional.push({ start, end: start + piece[0].length, kind: "TERM" });
            }
          }
          if (!additional.length) return original;
          // No extra rule can disclose a core value via an age band or a relative day.
          const baseline = resolveOverlaps(original);
          const spans: Array<DetectedEntity> = [];
          let cursor = 0;
          let tokenIndex = 0;
          for (const s of additional.toSorted((a, b) => a.start - b.start)) {
            while (tokenIndex < taken.length && (taken[tokenIndex]?.end ?? 0) <= s.start)
              tokenIndex++;
            if ((taken[tokenIndex]?.start ?? Infinity) < s.end) continue;
            while (cursor < baseline.length && (baseline[cursor]?.end ?? 0) <= s.start) cursor++;
            const first = baseline[cursor];
            if (s.kind !== "TERM" && first && first.start <= s.start && first.end >= s.end)
              continue;
            spans.push(first && first.start < s.end ? { ...s, kind: "TERM" } : s);
          }
          // A longer private phrase must not erase a shorter name's evidence on other pages.
          let prior = 0;
          return resolveOverlaps([...baseline, ...spans]).map((merged) => {
            if (merged.kind !== "TERM") return merged;
            while (prior < baseline.length && (baseline[prior]?.end ?? 0) <= merged.start) prior++;
            const start = prior;
            while (prior < baseline.length && (baseline[prior]?.start ?? Infinity) < merged.end)
              prior++;
            return prior === start
              ? merged
              : { ...merged, contained: baseline.slice(start, prior) };
          });
        });
      },
    }),
  };
};
