/** Recognises what the mapping holds, by any name and in any spelling, in addresses and in text. */

/** One name of a held article or file: its own, or that of a redirect to it. */
export interface HeldName {
  readonly name: string;
  /** What it leads to, as the report names it: an article's title, or `File:Name`. */
  readonly of: string;
  /** Whether the name is a file's, which is given without its namespace. */
  readonly isFile: boolean;
}

export interface Held {
  /** What an article's name leads to, when that's held. */
  readonly article: (title: string) => string | undefined;
  /** The held article or file that an address names anywhere: as its page, in a query, or as a thumbnail. */
  readonly inAddress: (url: string) => string | undefined;
  readonly isNamedIn: (text: string) => boolean;
  /** `text` without the names of held files. */
  readonly withoutFiles: (text: string) => string;
}

/** A pattern for names however a text spells them: with spaces, underscores or `%20`. */
const spellings = (names: readonly string[]): string =>
  names.map((name) => name.split(/[ _]+/).map((word) =>
    `(?:${word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}|${encodeURIComponent(word).replace(/[.*()]/g, "\\$&")})`).join("(?:[ _+]|%20)+")).join("|");

const decode = (url: string): string => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};
const normal = (name: string) => name.replace(/[\s_+]+/g, " ").trim().toLowerCase();

export function recogniseHeld(names: readonly HeldName[]): Held {
  const byName = new Map(names.map(({ name, of }) => [normal(name), of]));
  const articles = new Map(names.filter(({ isFile }) => !isFile).map(({ name, of }) => [normal(name), of]));
  const files = names.filter(({ isFile }) => isFile).map(({ name }) => name);
  const anywhere = names.length > 0 ? new RegExp(spellings(names.map(({ name }) => name)), "iu") : undefined;
  const fileNames = files.length > 0 ? new RegExp(spellings(files), "giu") : undefined;
  // A whole part of the address: `/wiki/Case`, `title=Case`, `Talk:Case`, but not `/wiki/Casette`.
  const part = names.length > 0
    ? new RegExp(`(?:^|[/?#&=:])(${names.map(({ name }) => normal(name).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")})(?=$|[/?#&])`, "u")
    : undefined;
  return {
    article: (title) => articles.get(normal(title)),
    inAddress: (url) => {
      const name = part?.exec(normal(decode(url)))?.[1];
      return name === undefined ? undefined : byName.get(name);
    },
    isNamedIn: (text) => anywhere?.test(text) ?? false,
    withoutFiles: (text) => (fileNames ? text.replace(fileNames, "held file") : text),
  };
}
