import { stringify } from "yaml";

/** A note's frontmatter block. Strings are quoted, since YAML would read a title such as `2026-11-15` as a date. */
export const frontmatter = (properties: Record<string, unknown>): string => {
  const set = Object.fromEntries(Object.entries(properties)
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0)));
  if (Object.keys(set).length === 0) return "";
  return `---\n${stringify(set, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN", lineWidth: 0 })}---\n`;
};
