/** Recognises what the mapping holds, by any of its names, in titles, addresses and text. */
import type { Wiki } from "./client";

/** One name of a held article or file: its own, or that of a redirect to it. */
export interface HeldName {
  readonly name: string;
  /** What it leads to, as the report names it: an article's title, or `File:Name`. */
  readonly of: string;
  /** Whether the name is a file's, which is given without its namespace. */
  readonly isFile: boolean;
}

export interface Held {
  readonly isEmpty: boolean;
  /** What a page's title leads to, when that's held. */
  readonly page: (title: string) => string | undefined;
  /** The same in any case. A title the wiki lists as another page has to be ruled out first. */
  readonly pageInAnyCase: (title: string) => string | undefined;
  readonly file: (name: string) => string | undefined;
  /** Whether a text may name any of it. Errs on the side of yes. */
  readonly isNamedIn: (text: string) => boolean;
  /** A text without the names of held files. Tells `found` which it had. */
  readonly withoutFiles: (text: string, found?: (name: string) => void) => string;
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
/** A pattern for a name however a text spells it: with spaces, underscores or `%20`. */
const spelling = (name: string): string =>
  name.split(/[ _]+/).map((word) => `(?:${escaped(word)}|${escaped(encodeURIComponent(word))})`).join("(?:[ _+]|%20)+");

/** Scripts that put no space between words, so nothing shows where a name in them starts or ends. */
const UNSPACED = ["Han", "Hiragana", "Katakana", "Thai", "Lao", "Khmer", "Myanmar", "Tibetan"].map((script) => `\\p{Script=${script}}`).join("");
const WORD = `[[\\p{L}\\p{N}\\p{M}]--[${UNSPACED}]]`;
const STARTS_IN_WORD = new RegExp(`^${WORD}`, "v"), ENDS_IN_WORD = new RegExp(`${WORD}$`, "v");

/** Finds a name as whole words. */
function wordPattern(name: string): RegExp {
  const before = STARTS_IN_WORD.test(name) ? `(?<!${WORD})` : "";
  const after = ENDS_IN_WORD.test(name) ? `(?!${WORD})` : "";
  // `IT` names something that `it` doesn't.
  return new RegExp(`${before}${spelling(name)}${after}`, /^\p{Lu}{1,4}$/u.test(name) ? "v" : "iv");
}

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const inAnyCase = (name: string) => name.toLowerCase();
const spaced = (name: string) => name.replaceAll("_", " ").replace(/\s+/g, " ").trim();

export function recogniseHeld(names: readonly HeldName[]): Held {
  const pages = names.filter(({ isFile }) => !isFile), files = names.filter(({ isFile }) => isFile);
  const byTitle = new Map(pages.map(({ name, of }) => [name, of]));
  const byLooseTitle = new Map(pages.map(({ name, of }) => [inAnyCase(name), of]));
  const byFile = new Map(files.map(({ name, of }) => [inAnyCase(name), of]));
  const words = names.map(({ name }) => wordPattern(name));
  // `New_Map.png` and `Map.png.webp` are other files than `Map.png`.
  const fileNames = files.length > 0
    ? new RegExp(`(?<![\\p{L}\\p{N}%_\\-])(?:${files.map(({ name }) => spelling(name)).join("|")})(?![\\p{L}\\p{N}_\\-]|\\.[\\p{L}\\p{N}])`, "giv")
    : undefined;
  return {
    isEmpty: names.length === 0,
    page: (title) => byTitle.get(title),
    pageInAnyCase: (title) => byLooseTitle.get(inAnyCase(title)),
    file: (name) => byFile.get(inAnyCase(spaced(name))),
    isNamedIn: (text) => words.some((word) => word.test(text)),
    withoutFiles: (text, found) => (fileNames ? text.replace(fileNames, (name) => {
      found?.(byFile.get(inAnyCase(spaced(decode(name)))) ?? name);
      return "held file";
    }) : text),
  };
}

/** What the report calls a page that a link gives only a number for. */
const BY_NUMBER = "A page linked only by its number";

export interface AddressContext {
  readonly wiki: Wiki;
  readonly held: Held;
  /** What a title of the wiki leads to, when that's held. */
  readonly heldTitle: (title: string) => string | undefined;
  /** What each page and revision with a known number leads to when that's held, and undefined when it isn't. */
  readonly pages: ReadonlyMap<number, string | undefined>;
  readonly revisions: ReadonlyMap<number, string | undefined>;
}

/**
 * Tells what held article or file an address leads to. It reads an address of the wiki as the title it asks for, or the
 * number, also when it's inside another one, as in an archive. Of any address it checks the file names in the path.
 */
export function heldAddresses({ wiki, held, heldTitle, pages, revisions }: AddressContext): (url: string) => string | undefined {
  const withoutScheme = (url: string) => url.replace(/^https?:/, "");
  const [articles, index] = [withoutScheme(wiki.articleUrl.replace("$1", "")), withoutScheme(wiki.indexUrl)];
  const titleEnd = articles.includes("?") ? /[&#]/ : /[?#]/;

  /** A number nobody knows may be a held page's, so it only passes beside a title that isn't held. */
  const byNumber = (value: string | null | undefined, known: ReadonlyMap<number, string | undefined>, hasTitle: boolean) => {
    if (!value || !/^\d+$/.test(value)) return undefined;
    return known.has(Number(value)) ? known.get(Number(value)) : hasTitle ? undefined : BY_NUMBER;
  };

  const inWikiAddress = (url: string): string | undefined => {
    const at = url.indexOf(articles);
    const title = at < 0 ? "" : decode(url.slice(at + articles.length).split(titleEnd, 1)[0]!);
    if (at < 0 && !url.includes(index)) return undefined;
    // `Special:PermanentLink/123` and its like, whose names differ from wiki to wiki.
    const special = title.startsWith(`${specialName}:`) ? /\/(\d+)$/.exec(title)?.[1] : undefined;
    const named = heldTitle(title) ?? byNumber(special, revisions, false);
    const start = url.indexOf("?", at < 0 ? url.indexOf(index) : at);
    if (named !== undefined || start < 0) return named;

    const query = new URLSearchParams(url.slice(start + 1).replace(/#.*$/, ""));
    const hasTitle = query.has("title") || (title !== "" && special === undefined);
    return [...query.values()].map(heldTitle).find((name) => name !== undefined) ??
      byNumber(query.get("curid"), pages, false) ?? byNumber(query.get("oldid"), revisions, hasTitle) ?? byNumber(query.get("diff"), revisions, hasTitle);
  };
  const specialName = wiki.namespaces.find(({ id }) => id === -1)?.name ?? "Special";

  return (url) => {
    if (held.isEmpty) return undefined;
    // One address inside another may be encoded once more.
    for (const form of new Set([url, decode(url)])) {
      const file = form.replace(/[?#].*$/, "").split("/").map((part) => held.file(decode(part))).find((name) => name !== undefined);
      const name = file ?? inWikiAddress(form);
      if (name !== undefined) return name;
    }
    return undefined;
  };
}
