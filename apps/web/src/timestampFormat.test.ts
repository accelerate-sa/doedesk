import { describe, expect, it } from "vite-plus/test";

import { setActiveLocale } from "./i18n/messages";
import {
  formatClockTimeWithSeconds,
  formatDateTimeTimestamp,
  formatDateTimeWith,
  formatDayAwareTimestamp,
  formatLongDate,
  formatShortTimestamp,
  formatTimeOfDay,
  formatUpcomingTimestamp,
} from "./timestampFormat";

describe("timestamps in an explicit time zone", () => {
  // 23:00 UTC on July 1 is 7 PM on July 1 in New York, whatever the host zone.
  const now = Date.parse("2026-07-01T23:00:00.000Z");
  const zone = "America/New_York";

  it("picks relative days from the calendar in that zone", () => {
    expect(formatUpcomingTimestamp("2026-07-02T00:30:00.000Z", "12-hour", now, zone)).not.toMatch(
      /tomorrow/,
    );
    expect(formatUpcomingTimestamp("2026-07-02T05:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^tomorrow at /,
    );
    expect(formatDayAwareTimestamp("2026-07-01T03:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^yesterday at /,
    );
  });
});

describe("timestamps when the app is in Arabic", () => {
  const inArabic = (): Disposable => {
    setActiveLocale("ar");
    return { [Symbol.dispose]: () => setActiveLocale("en") };
  };
  // 20:05 on 24 November 2026 in the computer's own zone, whichever that is.
  const evening = new Date(2026, 10, 24, 20, 5, 9).toISOString();

  it("writes ص and م with Western digits, and keeps the person's 12 or 24 hours", () => {
    using _arabic = inArabic();
    expect(formatShortTimestamp(evening, "12-hour")).toBe("8:05 م");
    expect(formatShortTimestamp(evening, "24-hour")).toBe("20:05");
    expect(formatClockTimeWithSeconds(evening, "12-hour")).toBe("8:05:09 م");
    expect(formatTimeOfDay("07:30", "12-hour")).toBe("7:30 ص");
    // A date beside the time, and a date alone, in the same digits.
    expect(formatDateTimeTimestamp(evening, "12-hour").replace(/[\u200e\u200f]/gu, "")).toBe(
      "24/11/2026، 8:05 م",
    );
    expect(formatLongDate(evening)).toBe("24 نوفمبر 2026");
    expect(
      formatDateTimeWith(new Date(evening), { weekday: "long", month: "short", day: "numeric" }),
    ).toBe("الثلاثاء، 24 نوفمبر");
  });
});
