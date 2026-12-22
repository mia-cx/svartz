/**
 * Datetime normalization — ported from @svartz/vault datetime.ts.
 */

import { accessKeyOf, yesOrNo, type ResolvedFrontmatterConfig } from "@svartz/core";
import moment from "moment";
import { hasImpossibleDay, rolledOver } from "./calendar";

/** How a date somebody means as one starts. `Date` also finds one in "maybe 2027". */
const DATE_START = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(?:\d|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b)/i;

/** What a publication field holds: a yes, a date, or neither. `undefined` for a no and a blank value. */
function readPublication(value: unknown, dateFormat: string | undefined): true | Date | "unclear" | undefined {
  const answer = value instanceof Date ? "unclear" : yesOrNo(value);
  if (answer !== "unclear") return answer || undefined;
  if (typeof value !== "string") return validDate(normalizeDateTime(value)) ?? "unclear";
  if (dateFormat && moment.utc(value, dateFormat, true).isValid()) return normalizeDateTime(value, dateFormat) ?? "unclear";
  const date = DATE_START.test(value.trim()) ? validDate(normalizeDateTime(value)) : undefined;
  return date && !rolledOver(value.trim(), date) ? date : "unclear";
}

const validDate = (date: Date | null): Date | undefined => (date && !Number.isNaN(date.getTime()) ? date : undefined);

/**
 * What publishes a note its `draft` or the vault's patterns would hold back: `true`, or the date it gives. The first of
 * `published_at` and the vault's own field that isn't blank or a no decides. Anything that is neither a yes nor a date
 * publishes nothing, and is what this answers as `unclear`.
 */
export function publicationOverride(
  frontmatter: Readonly<Record<string, unknown>> | undefined,
  { publishedField, dateFormat }: Pick<ResolvedFrontmatterConfig, "publishedField" | "dateFormat">,
): { readonly date?: true | Date; readonly unclear?: { readonly field: string; readonly value: unknown } } {
  const key = publishedField ? accessKeyOf(publishedField) : undefined;
  const read = (field: string) => ({ field, value: frontmatter?.[field], says: readPublication(frontmatter?.[field], dateFormat) });
  const standard = read("published_at");
  // A vault may take its dates from `publish`. The other properties that say who may see a page never publish one: with
  // `draft` here, every draft would release itself.
  const own = publishedField && (key === undefined || key === "publish") ? read(publishedField) : undefined;
  // A `publish` nobody can read keeps the page out, whatever date stands beside it.
  const decides = key === "publish" && own?.says === "unclear" ? own : [standard, own].find((candidate) => candidate?.says !== undefined);
  if (!decides || decides.says === undefined) return {};
  return decides.says === "unclear" ? { unclear: { field: decides.field, value: decides.value } } : { date: decides.says };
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
