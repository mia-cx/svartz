const DAY = /^(\d{4})-(\d\d?)-(\d\d?)(?!\d)/;

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
/** Where a date names its day: 2026-02-30, 02/30/2026, 30 Feb 2026 and February 30, 2026. */
const NAMED_DAY = [
  /^\d{4}\D\d\d?\D(\d\d?)(?!\d)/,
  /^\d\d?\D(\d\d?)\D\d{4}/,
  new RegExp(`(?<!\\d)(\\d\\d?)(?:st|nd|rd|th)?[\\s-]+${MONTH}`, "i"),
  new RegExp(`${MONTH}\\s+(\\d\\d?)(?!\\d)`, "i"),
];

/**
 * Whether `date` isn't on the day `text` names, as when February 30 rolls over to March 2. Its time zone may have moved
 * it by one.
 */
export function rolledOver(text: string, date: Date): boolean {
  const named = NAMED_DAY.map((pattern) => pattern.exec(text)?.[1]).find((day) => day !== undefined);
  return named !== undefined && ![-1, 0, 1].some((shift) => new Date(date.getTime() + shift * 86_400_000).getUTCDate() === Number(named));
}

/**
 * Whether `text` starts with a year, month and day that the calendar doesn't have, such as 2026-02-30. JavaScript's
 * `Date`, and YAML's with it, rolls that over to March 2, so check before you build one. Browser-safe.
 */
export function hasImpossibleDay(text: string): boolean {
  const [, year, month, day] = (DAY.exec(text) ?? []).map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day;
}
