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
/** The parts of a query that hold the number of a page, and of a revision. */
const PAGE_NUMBERS = new Set(["curid", "pageid", "pageids", "fromid", "toid"]);
const REVISION_NUMBERS = new Set(["oldid", "diff", "revid", "revids", "fromrev", "torev"]);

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
  const host = /^\/\/[^/]+\//.exec(index)?.[0] ?? index;
  /** What else gives out pages: MediaWiki's scripts, and the REST API that Wikipedia and some others have beside them. */
  const service = new RegExp(`(?:${escaped(index.replace(/[^/]*$/, ""))}(?:index|api|rest)\\.php|${escaped(host)}api/rest_v1)(?=[/?#]|$)`);
  const specialPages = ["Special", ...wiki.namespaces.filter(({ id }) => id === -1).map(({ name }) => name)].map((name) => inAnyCase(`${name}:`));

  /** A number nobody knows may be a held page's, so it only passes beside a title that isn't held. */
  const byNumber = (value: string, known: ReadonlyMap<number, string | undefined>, hasTitle: boolean) => {
    if (!/^\d+$/.test(value)) return undefined;
    return known.has(Number(value)) ? known.get(Number(value)) : hasTitle ? undefined : BY_NUMBER;
  };

  const inWikiAddress = (url: string): string | undefined => {
    const script = service.exec(url);
    const at = url.indexOf(articles);
    if (at < 0 && !script) return undefined;
    // Where articles live at the root, or in a script's own query or path, both match: the longer one says what it is.
    const isArticle = at >= 0 && !(script && script.index + script[0].length > at + articles.length);
    const start = isArticle ? at + articles.length : script!.index + script![0].length;
    const path = decode(url.slice(start).split(isArticle ? titleEnd : /[?#]/, 1)[0]!).replace(/^\//, "");
    const isTitle = isArticle && !specialPages.some((name) => inAnyCase(path).startsWith(name));

    // `Special:WhatLinksHere/Paris` and `rest.php/v1/page/Paris/html` have the title somewhere in them, slashes and all.
    const parts = isTitle ? [path] : path.split("/");
    const titles = parts.flatMap((_, from) => parts.slice(from).map((_part, count) => parts.slice(from, from + count + 1).join("/")));
    const hasPage = !isArticle && parts.includes("page");
    const query = new URLSearchParams(/\?([^#]*)/.exec(url.slice(isArticle ? at : start))?.[1]);
    // The API takes several titles or numbers at once.
    const asked = [...query].flatMap(([key, value]) => value.split("|").map((part) => ({ key, part })));
    const hasTitle = (isTitle && path !== "") || ["title", "titles", "page"].some((key) => query.has(key));
    const names = [
      ...[...titles, ...asked.map(({ part }) => part)].map(heldTitle),
      ...(isTitle ? [] : parts.map((part, index) => (isArticle && parts[index - 1] === "page" ? byNumber(part, pages, false) : byNumber(part, revisions, hasPage)))),
      ...asked.map(({ key, part }) => (PAGE_NUMBERS.has(key) ? byNumber(part, pages, false) : REVISION_NUMBERS.has(key) ? byNumber(part, revisions, hasTitle) : undefined)),
    ];
    return names.find((name) => name !== undefined);
  };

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
