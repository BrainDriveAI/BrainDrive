export const CLIENT_TIME_ZONE_HEADER = "x-braindrive-time-zone";

export function formatCalendarDate(instant = new Date(), timeZone?: unknown): string {
  const date = Number.isNaN(instant.getTime()) ? new Date() : instant;
  if (typeof timeZone === "string" && /^[A-Za-z][A-Za-z0-9_+/-]{0,127}$/u.test(timeZone)) {
    try {
      const formatter = new Intl.DateTimeFormat("en-CA", {
        calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit", timeZone,
      });
      const parts = formatter.formatToParts(date);
      const year = parts.find(({ type }) => type === "year")!.value.padStart(4, "0");
      const month = parts.find(({ type }) => type === "month")!.value;
      const day = parts.find(({ type }) => type === "day")!.value;
      return `${year}-${month}-${day}`;
    } catch (error) {
      // An unsupported client zone falls back to the runtime's local calendar.
      if (!(error instanceof RangeError)) throw error;
    }
  }

  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
