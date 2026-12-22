const DAY = /^(\d{4})-(\d\d?)-(\d\d?)(?!\d)/;

/**
 * Whether `date` rolled over from the day `text` names, as February 30 does to March 2. Only a day from the 29th on can.
 * Its time zone may have moved it by one.
 */
export function rolledOver(text: string, date: Date): boolean {
  const day = Number(/(?<![\d:+-])(?:29|30|31)(?![\d:])/.exec(text)?.[0]);
  return !Number.isNaN(day) && ![-1, 0, 1].some((shift) => new Date(date.getTime() + shift * 86_400_000).getUTCDate() === day);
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
