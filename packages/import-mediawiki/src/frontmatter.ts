import { extractFrontmatter } from "@svartz/plugins/routes";
import { stringify } from "yaml";

/** Says which page of which wiki a note came from, so a later import knows it again. */
export const ORIGIN_FIELD = "imported-from";

/** A note's frontmatter as the build reads it; empty when it has none, or none that parses. */
export const readFrontmatter = (note: string): Readonly<Record<string, unknown>> => {
  try {
    return extractFrontmatter(note).frontmatter ?? {};
  } catch {
    return {};
  }
};

/** A note's frontmatter block. Strings are quoted, since YAML would read a title such as `2026-11-15` as a date. */
export const frontmatter = (properties: Record<string, unknown>): string => {
  const set = Object.fromEntries(Object.entries(properties)
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0)));
  if (Object.keys(set).length === 0) return "";
  return `---\n${stringify(set, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN", lineWidth: 0 })}---\n`;
};
