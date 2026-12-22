/**
 * Datetime normalization — ported from @svartz/vault datetime.ts.
 */

import { yesOrNo, type ResolvedFrontmatterConfig } from "@svartz/core";
import moment from "moment";
import { hasImpossibleDay, rolledOver } from "./calendar";

/** How a date somebody means as one starts. `Date` also finds one in "maybe 2027". */
const DATE_START = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(?:\d|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b)/i;

/**
 * What publishes a note its `draft` or the vault's patterns would hold back: `true`, or the date it gives. The first of
 * `published_at` and the vault's own field that isn't blank or a no decides. Anything that is neither a yes nor a date
 * publishes nothing, and is what this answers as `unclear`.
 */
export function publicationOverride(
  frontmatter: Readonly<Record<string, unknown>> | undefined,
  { publishedField, dateFormat }: Pick<ResolvedFrontmatterConfig, "publishedField" | "dateFormat">,
): { readonly date?: true | Date; readonly unclear?: { readonly field: string; readonly value: unknown } } {
  for (const field of ["published_at", publishedField]) {
    const value = frontmatter?.[field];
    const answer = value instanceof Date ? "unclear" : yesOrNo(value);
    if (answer === undefined || answer === false) continue;
    if (answer === true) return { date: true };
    const meant = typeof value !== "string" || DATE_START.test(value.trim()) || (dateFormat !== undefined && moment.utc(value, dateFormat, true).isValid());
    const date = meant ? normalizeDateTime(value, dateFormat) : null;
    return date && !Number.isNaN(date.getTime()) && !(typeof value === "string" && rolledOver(value, date)) ? { date } : { unclear: { field, value } };
  }
  return {};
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
