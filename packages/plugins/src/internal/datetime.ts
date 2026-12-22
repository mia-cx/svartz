/**
 * Datetime normalization — ported from @svartz/vault datetime.ts.
 */

import moment from "moment";
import { hasImpossibleDay } from "./calendar";

/** Pick the first nonblank publication override, with false meaning absent. */
export function publicationOverride(frontmatter: Record<string, unknown> | undefined, field: string): unknown {
  return [frontmatter?.published_at, frontmatter?.[field]].find((value) =>
    value !== undefined && value !== null && value !== false &&
    (typeof value !== "string" || value.trim().length > 0));
}

export const normalizeDateTime = (
  value: unknown,
  dateFormat?: string,
): Date | null => {
  if (value instanceof Date) {
    return normalizeDateToUTC(value);
  }

  // A date without an offset is wall-clock time in UTC, so a vault dates the same on every build machine.
  if (typeof value === "string") {
    if (dateFormat) {
      const parsed = moment.utc(value, dateFormat, true);
      if (parsed.isValid()) {
        return normalizeDateToUTC(parsed.toDate());
      }
    }

    // Moment hands a spelling it doesn't know, such as 2026-2-30, to `Date`, which rolls it over to another day.
    if (hasImpossibleDay(value)) return null;

    const directParse = moment.utc(value);
    if (directParse.isValid()) {
      return normalizeDateToUTC(directParse.toDate());
    }
  }

  return null;
};

const normalizeDateToUTC = (date: Date): Date => {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = date.getUTCSeconds();
  return new Date(Date.UTC(year, month, day, hours, minutes, seconds, 0));
};
