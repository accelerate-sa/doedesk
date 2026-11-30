import { describe, expect, it } from "vite-plus/test";

import {
  autoFieldDirection,
  isolateLeftToRightRuns,
  leftToRightFieldDirection,
} from "./textDirection.ts";

describe("field direction under a translated placeholder", () => {
  it.each([
    { value: "", placeholder: "مفتاح API (اختياري)", ltr: undefined, auto: undefined },
    { value: "", placeholder: "~/.codex", ltr: "ltr", auto: "auto" },
    { value: "", placeholder: undefined, ltr: "ltr", auto: "auto" },
    { value: "sk-123", placeholder: "مفتاح API (اختياري)", ltr: "ltr", auto: "auto" },
  ])("$value under $placeholder", ({ value, placeholder, ltr, auto }) => {
    expect(leftToRightFieldDirection(value, placeholder)).toBe(ltr);
    expect(autoFieldDirection(value, placeholder)).toBe(auto);
  });
});

describe("left-to-right runs inside translated prose", () => {
  const I = (run: string) => `⁦${run}⁩`;
  it.each([
    {
      text: "اضغط ⌘ + Enter لعكس السلوك لرسالة واحدة.",
      expected: `اضغط ${I("⌘ + Enter")} لعكس السلوك لرسالة واحدة.`,
    },
    {
      text: "اضغط Ctrl + Shift + Enter لعكس السلوك.",
      expected: `اضغط ${I("Ctrl + Shift + Enter")} لعكس السلوك.`,
    },
    {
      text: "اتركه فارغًا لاستخدام «~/» عند فتح نافذة إضافة المجلد.",
      expected: `اتركه فارغًا لاستخدام «${I("~/")}» عند فتح نافذة إضافة المجلد.`,
    },
    {
      text: "مثبّت في /Users/me/.local/bin/t3. افتح طرفية جديدة.",
      expected: `مثبّت في ${I("/Users/me/.local/bin/t3")}. افتح طرفية جديدة.`,
    },
    {
      text: "الخادم على http://127.0.0.1:3775/، ثم أعد المحاولة.",
      expected: `الخادم على ${I("http://127.0.0.1:3775/")}، ثم أعد المحاولة.`,
    },
    { text: "إخفاء / طمس / إبقاء", expected: "إخفاء / طمس / إبقاء" },
    { text: "2 / 4 files", expected: "2 / 4 files" },
    { text: "Press Shift to select", expected: "Press Shift to select" },
  ])("$text", ({ text, expected }) => {
    expect(isolateLeftToRightRuns(text)).toBe(expected);
  });
});
