import { describe, expect, it } from "vitest";
import { formatCalendarDate } from "./calendar-date.js";

describe("calendar date", () => {
  it.each([
    ["Pacific evening", "2026-12-17T02:20:00Z", "America/Los_Angeles", "2026-12-16"],
    ["Pacific before midnight", "2026-12-17T07:59:59Z", "America/Los_Angeles", "2026-12-16"],
    ["Pacific after midnight", "2026-12-17T08:00:00Z", "America/Los_Angeles", "2026-12-17"],
    ["Tokyo before midnight", "2026-12-16T14:59:59Z", "Asia/Tokyo", "2026-12-16"],
    ["Tokyo after midnight", "2026-12-16T15:00:00Z", "Asia/Tokyo", "2026-12-17"],
    ["Pacific midnight before DST starts", "2026-03-08T07:59:59Z", "America/Los_Angeles", "2026-03-07"],
    ["Pacific before clocks spring forward", "2026-03-08T09:59:59Z", "America/Los_Angeles", "2026-03-08"],
    ["Pacific after clocks spring forward", "2026-03-08T10:00:00Z", "America/Los_Angeles", "2026-03-08"],
    ["Pacific midnight after DST starts", "2026-03-09T07:00:00Z", "America/Los_Angeles", "2026-03-09"],
  ])("uses the supplied zone for %s", (_name, instant, timeZone, expected) => {
    expect(formatCalendarDate(new Date(instant), timeZone)).toBe(expected);
  });

  it.each([undefined, "Mars/Olympus", ["UTC", "Asia/Tokyo"], "UTC, Asia/Tokyo", "x".repeat(129)]
    .map((timeZone) => ({ timeZone })))(
    "uses the host local date when the client zone is missing or invalid ($timeZone)", ({ timeZone }) => {
      expect(formatCalendarDate(new Date(2026, 11, 16, 23, 59), timeZone)).toBe("2026-12-16");
    },
  );
});
