const DAY = /^(\d{4})-(\d\d?)-(\d\d?)(?!\d)/;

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
