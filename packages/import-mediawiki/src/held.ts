/** Recognises what the mapping holds, by any of its names, in titles, addresses and text. */
import { articleAddress, fileName, type Wiki } from "./client";
import type { Plan, TitleTarget } from "./plan";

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
  /** The same in any spelling: `Secret-Case`, `SecretCase`. A title the wiki lists as another page has to be ruled out first. */
  readonly pageInAnySpelling: (title: string) => string | undefined;
  readonly file: (name: string) => string | undefined;
  /** Whether a text may name any of it. Errs on the side of yes. */
  readonly isNamedIn: (text: string) => boolean;
  /** Whether a name may be, or have in it, that of anything held, in any spelling. Errs further on the side of yes. */
  readonly isLike: (name: string) => boolean;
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

const SPECIAL_NAMESPACE = -1;
const inAnyCase = (name: string) => name.toLowerCase();
/** A name's letters and numbers, without case or accents. One without any stays as it is. */
const inAnySpelling = (name: string) => inAnyCase(name.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "")) || name;
/** Shorter names than this are parts of too many others. */
const SHORTEST_PART = 5;
const spaced = (name: string) => name.replaceAll("_", " ").replace(/\s+/g, " ").trim();

export function recogniseHeld(names: readonly HeldName[]): Held {
  const pages = names.filter(({ isFile }) => !isFile), files = names.filter(({ isFile }) => isFile);
  const byTitle = new Map(pages.map(({ name, of }) => [name, of]));
  const byLooseTitle = new Map(pages.map(({ name, of }) => [inAnySpelling(name), of]));
  const byFile = new Map(files.map(({ name, of }) => [inAnyCase(name), of]));
  const letters = names.map(({ name }) => inAnySpelling(name));
  const words = names.map(({ name }) => wordPattern(name));
  // `New_Map.png` and `Map.png.webp` are other files than `Map.png`.
  const fileNames = files.length > 0
    ? new RegExp(`(?<![\\p{L}\\p{N}%_\\-])(?:${files.map(({ name }) => spelling(name)).join("|")})(?![\\p{L}\\p{N}_\\-]|\\.[\\p{L}\\p{N}])`, "giv")
    : undefined;
  return {
    isEmpty: names.length === 0,
    page: (title) => byTitle.get(title),
    pageInAnySpelling: (title) => byLooseTitle.get(inAnySpelling(decodeFully(title))),
    file: (name) => byFile.get(inAnyCase(spaced(name))),
    isNamedIn: (text) => words.some((word) => word.test(text)),
    isLike: (name) => {
      const own = inAnySpelling(name);
      return words.some((word) => word.test(name)) || letters.some((held) => (held.length < SHORTEST_PART ? own === held : own.includes(held)));
    },
    withoutFiles: (text, found) => (fileNames ? text.replace(fileNames, (name) => {
      found?.(byFile.get(inAnyCase(spaced(decode(name)))) ?? name);
      return "held file";
    }) : text),
  };
}

/** Why a link can't stay: it leads to something held, by the name the report uses, or nobody knows where it leads. */
export type Refusal = { readonly held: string } | "unknown";

/** Reads every level of encoding, for links in links, and what can be read of a broken one. */
export function decodeFully(text: string): string {
  const read = text.replace(/(?:%[0-9a-f]{2})+/gi, decode)
    .replace(/%([0-7][0-9a-f])/gi, (_character, code: string) => String.fromCharCode(Number.parseInt(code, 16)));
  return read === text ? text : decodeFully(read);
}

/** What may follow an address of a file: the number of a version. */
const FILE_VERSION = /^(?:\?(?:(?:cb|v|version)=)?[\w-]*)?$/;

/**
 * Decides which links may stay once the mapping holds something. A wiki has more addresses for a page than anyone can
 * list, so an address that has the wiki's host anywhere in it only stays when it's plain where it leads: to a page by
 * its title, and nothing else, or to the wiki's own upload folder. Others stay unless they name a held file.
 */
export function linkChecker({ wiki, held, find }: { wiki: Wiki; held: Held; find: Plan["find"] }): (url: string) => Refusal | undefined {
  const withoutScheme = (url: string) => url.replace(/^(?:https?:)?\/\/[^/?#]*/i, (origin) => origin.toLowerCase().replace(/^https?:/, ""));
  const normal = (url: string) => withoutScheme(new URL(url).href);
  const articles = normal(wiki.articleUrl.replace("$1", ""));
  const hosts = [wiki.articleUrl, wiki.indexUrl, wiki.api].map((address) => new URL(address).hostname);
  const namesWiki = (text: string) => hosts.some((host) => decodeFully(text).toLowerCase().includes(host));
  const mainPage = normal(articleAddress(wiki, wiki.mainPage));
  const special = wiki.namespaces.find(({ id }) => id === SPECIAL_NAMESPACE)?.name ?? "Special";

  /** The title in an article's address, or undefined when it asks for anything besides. */
  const titleIn = (address: string): string | undefined => {
    if (!address.startsWith(articles)) return undefined;
    const title = address.slice(articles.length).replace(/#.*$/s, "");
    return title === "" || (articles.includes("?") ? /[&?]/ : /\?/).test(title) ? undefined : decode(title);
  };
  const isKnown = (target: TitleTarget): boolean => target.kind === "note" || target.kind === "left-out" || target.kind === "category" ||
    (target.kind === "other" && !target.title.startsWith(`${special}:`) && (fileName(wiki, target.title) !== undefined || !held.isNamedIn(target.title)));
  const isHeld = (target: TitleTarget | undefined) => target?.kind === "left-out" && target.held;

  /** The wiki's own upload folders. One that pages live below as well says nothing. */
  const uploads = wiki.uploads.map((folder) => normal(folder).replace(/\/*$/, "/"))
    .filter((folder) => ![articles, normal(wiki.indexUrl), normal(wiki.api)].some((page) => page.startsWith(folder)));
  const isUpload = (address: string, { pathname, search }: URL): boolean => {
    const path = decodeFully(pathname);
    if (!uploads.some((folder) => address.startsWith(folder)) || path.split(/[\\/]/).includes("..") || namesWiki(path)) return false;
    if (!FILE_VERSION.test(search) || held.isNamedIn(search)) return false;
    // Where articles live at the root, a missing file's address asks for an article.
    const title = titleIn(address.replace(/\?.*$/s, ""));
    return title === undefined || !isHeld(find(title));
  };

  return (url) => {
    if (held.isEmpty) return undefined;
    const file = url.replace(/[?#].*$/s, "").split("/").flatMap((part) => decodeFully(part).split("/")).map(held.file).find((name) => name !== undefined);
    if (file !== undefined) return { held: file };
    // A browser reads more spellings of a host than one.
    const parsed = URL.canParse(url.replace(/^\/\//, "https://")) ? new URL(url.replace(/^\/\//, "https://")) : undefined;
    if (!namesWiki(`${url} ${parsed?.hostname ?? ""}`)) return undefined;
    if (!parsed) return "unknown";

    const address = normal(parsed.href);
    const title = titleIn(address);
    const target = title === undefined ? undefined : find(title);
    if (target?.kind === "left-out" && target.held) return { held: target.title };
    if (namesWiki(parsed.hash)) return "unknown";
    if ((target && isKnown(target)) || address === mainPage) return undefined;
    return isUpload(address, parsed) ? undefined : "unknown";
  };
}
