/**
 * Datetime normalization — ported from @svartz/vault datetime.ts.
 */

import { accessKeyOf, yesOrNo, type ResolvedFrontmatterConfig } from "@svartz/core";
import moment from "moment";
import { hasImpossibleDay } from "./calendar";

/** A day written out, and how a time may follow it. */
const DAYS = ["D MMMM YYYY", "DD MMMM YYYY", "D MMM YYYY", "DD MMM YYYY", "MMMM D, YYYY", "MMMM DD, YYYY", "MMM D, YYYY", "MMM DD, YYYY"];
const TIMES = ["", " H:mm", " HH:mm", " H:mm:ss", " HH:mm:ss", " h:mm A", " hh:mm A", " h:mm:ss A", " hh:mm:ss A"];
const WRITTEN_OUT = DAYS.flatMap((day) => TIMES.map((time) => day + time));

/**
 * The date `text` gives without a doubt, in the vault's `dateFormat`, as ISO writes a day, or written out. Strict, so a
 * day the calendar doesn't have is none, and neither is `02/03/26`, which people read as two different days.
 */
function certainDate(text: string, dateFormat: string | undefined): Date | undefined {
  // The vault's own goes first: with YYYY-DD-MM, 2026-03-04 is a day in April.
  const own = dateFormat ? moment.utc(text, dateFormat, true) : undefined;
  if (own?.isValid()) return own.toDate();
  const iso = moment.utc(text, moment.ISO_8601, true);
  // ISO also writes a month, a week or a year alone.
  if (iso.isValid() && String(iso.creationData().format).startsWith("YYYY-MM-DD")) return iso.toDate();
  const written = moment.utc(text, WRITTEN_OUT, "en", true);
  return written.isValid() ? written.toDate() : undefined;
}

/**
 * What a publication field holds: a yes, a date, or neither. `undefined` for a no and a blank value. This decides whether
 * a page is public, so it never asks a parser that guesses, as {@link normalizeDateTime} does for the dates a page shows.
 */
function readPublication(value: unknown, dateFormat: string | undefined): true | Date | "unclear" | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "unclear" : normalizeDateToUTC(value);
  const answer = yesOrNo(value);
  if (answer !== "unclear") return answer || undefined;
  const date = typeof value === "string" ? certainDate(value.trim(), dateFormat) : undefined;
  return date ? normalizeDateToUTC(date) : "unclear";
}

/**
 * What publishes a note its `draft` or the vault's patterns would hold back: `true`, or the date it gives. The first of
 * `published_at` and the vault's own field that isn't blank or a no decides. Anything that is neither a yes nor surely a
 * date publishes nothing, and is what this answers as `unclear`.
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
