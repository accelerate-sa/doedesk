import { describe, expect, it } from "vite-plus/test";

import { autoFieldDirection, leftToRightFieldDirection } from "./textDirection.ts";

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
