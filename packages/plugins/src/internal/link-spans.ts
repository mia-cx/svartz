/**
 * Where a note's authored links are, as source spans. Apart from `parse.ts` so the editor preview can run it in the
 * browser without gray-matter.
 */

import type { RawLink } from "@svartz/core";
import type { Link, Nodes } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { mediaReference, parseMediaReference } from "../media";
import { splitAlias } from "./attachments";
import remarkGfm from "./gfm";

// The renderer's grammar, GFM tables included, so a backtick in one table cell never pairs with one in the next.
const markdownParser = unified().use(remarkParse).use(remarkGfm);

const CODE: ReadonlySet<string> = new Set(["code", "inlineCode"]);
const CODE_AND_HTML: ReadonlySet<string> = new Set([...CODE, "html"]);

/** Where the parsed nodes of `types` are in `markdown`. */
function nodeSpans(markdown: string, types: ReadonlySet<string>): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  visit(markdownParser.parse(markdown), (node) => {
    if (!types.has(node.type)) return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) spans.push({ start, end });
  });
  return spans;
}

/** An `![[…]]` in a note's source, and what is between its brackets. */
export interface EmbedSpan {
  readonly start: number;
  readonly end: number;
  readonly inner: string;
}

/**
 * `![[inner]]`. Inline code in it may hold a `]`, though no `]]`. A backtick that opens no such code is a character like
 * any other, and says so itself, so there is one way to read each and a long line stays quick.
 */
const EMBED = /!\[\[((?:`(?:(?!\]\])[^`])*`|[^\]`]|`(?!(?:(?!\]\])[^`])*`))+)\]\]/g;

/** Each `![[…]]` that no parsed node of a `kept` type holds or cuts. Its label may be formatted, inline code included. */
function embedsOutside(markdown: string, kept: ReadonlySet<string>): EmbedSpan[] {
  if (!markdown.includes("![[")) return [];
  const spans = nodeSpans(markdown, kept);
  return [...markdown.matchAll(EMBED)]
    .map(({ index, 0: raw, 1: inner }) => ({ start: index, end: index + raw.length, inner: inner! }))
    .filter((embed) => {
      const separator = markdown.indexOf("|", embed.start);
      return !spans.some(({ start, end }) => embed.start < end && embed.end > start && !(markdown[start] === "`" && separator >= 0 && separator < start && end < embed.end));
    });
}

function replaceEmbedsOutside(markdown: string, kept: ReadonlySet<string>, render: (raw: string, inner: string, offset: number) => string): string {
  return embedsOutside(markdown, kept).reduceRight((content, { start, end, inner }) =>
    content.slice(0, start) + render(markdown.slice(start, end), inner, start) + content.slice(end), markdown);
}

/** The embeds in prose that {@link replaceEmbeds} fills in, raw HTML's included. */
export const findEmbeds = (markdown: string): EmbedSpan[] => embedsOutside(markdown, CODE).filter(({ inner }) => !mediaEmbed(inner));

/** The embeds in Markdown prose, without those in raw HTML or behind a backslash. */
export const findProseEmbeds = (markdown: string): EmbedSpan[] =>
  embedsOutside(markdown, CODE_AND_HTML).filter(({ start, inner }) => !isEscaped(markdown, start) && !mediaEmbed(inner));

/** The upload `![[inner]]` embeds and its label, or `undefined` when it embeds a note or an attachment. */
function mediaEmbed(inner: string) {
  const [target, label = ""] = splitAlias(inner);
  const media = parseMediaReference(target.trim());
  return media && { media, label: label.trim() };
}

/**
 * Replace embeds in prose while preserving parsed inline, fenced, and indented code in build and preview. An upload's
 * embed is {@link mediaEmbeds}' to replace, so one it left is meant as text.
 */
export const replaceEmbeds = (markdown: string, render: (raw: string, inner: string) => string): string =>
  replaceEmbedsOutside(markdown, CODE, (raw, inner) => (mediaEmbed(inner) ? raw : render(raw, inner)));

/**
 * Each `![[media:…|label]]` in prose as the Markdown image `![label](media:…)`, which the media step then renders.
 * Code, raw HTML, an executable note's script included, and an embed behind a backslash stay as written.
 */
export function mediaEmbeds(markdown: string): string {
  if (!markdown.includes("![[media:")) return markdown;
  return replaceEmbedsOutside(markdown, CODE_AND_HTML, (raw, inner, offset) => {
    const embed = isEscaped(markdown, offset) ? undefined : mediaEmbed(inner);
    return embed ? `![${embed.label.replace(/[[\\]/g, "\\$&")}](${mediaReference(embed.media)})` : raw;
  });
}

/** The names of the uploads `markdown` shows or links to, once each. Code and prose that mention one don't count. */
export function mediaNames(markdown: string): Set<string> {
  const names = new Set<string>();
  if (!markdown.includes("media:")) return names;
  const add = (reference: string) => {
    const media = parseMediaReference(reference);
    if (media) names.add(media.name);
  };
  const tree = markdownParser.parse(mediaEmbeds(markdown));
  const definitions = new Map<string, string>();
  // The first definition of a name counts, and one nobody uses shows nothing.
  visit(tree, "definition", ({ identifier, url }) => void (definitions.has(identifier) || definitions.set(identifier, url)));
  visit(tree, (node) => {
    if (node.type === "image" || node.type === "link") add(node.url);
    if (node.type === "imageReference" || node.type === "linkReference") add(definitions.get(node.identifier) ?? "");
    // A tag's attribute, quoted or not, ends its value at a quote, a space or the tag's end.
    if (node.type === "html") for (const [reference] of node.value.matchAll(/\bmedia:[^\s"'<>]+/g)) add(reference);
  });
  return names;
}

const HTML_LINK = /(<a\b[^>]*?\shref\s*=\s*)(["'])(.*?)\2/gi;
const NOTE_FILE = /\.(?:md|mdx|svx)$/i;
const ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&apos;": "'" };

/** An `<a href>` in raw HTML that names a note's file, and where its address stands in the source. */
export interface HtmlNoteLink {
  readonly start: number;
  readonly end: number;
  readonly target: string;
  readonly section?: string;
}

/**
 * The links to notes in raw HTML, which is where a table goes that Markdown can't write. Leaves out code, links to
 * other sites, and addresses from the site's root, such as a Markdown copy's `/paris.md`.
 */
export function findHtmlNoteLinks(markdown: string): HtmlNoteLink[] {
  if (!/<a\s[^>]*\.(?:md|mdx|svx)\b/i.test(markdown)) return [];
  const links: HtmlNoteLink[] = [];
  visit(markdownParser.parse(markdown), "html", (node) => {
    const from = node.position?.start.offset;
    if (from === undefined) return;
    for (const match of markdown.slice(from, node.position!.end.offset).matchAll(HTML_LINK)) {
      const [target = "", section] = match[3]!.replace(/&(?:amp|quot|apos|#39);/g, (entity) => ENTITIES[entity]!).split("#");
      if (!NOTE_FILE.test(target) || target.startsWith("/") || /^[a-z][\w+.-]*:/i.test(target)) continue;
      const start = from + match.index + match[1]!.length + 1;
      links.push({ start, end: start + match[3]!.length, target, section: section || undefined });
    }
  });
  return links;
}

/** An address as an HTML attribute holds it, in either kind of quotes. */
export const htmlAddress = (href: string): string =>
  href.replace(/[&"']/g, (char) => ({ "&": "&amp;", '"': "&quot;", "'": "&#39;" })[char]!);

/** Points each link to a note in raw HTML at the address `hrefOf` gives, and leaves those it can't place. */
export const replaceHtmlNoteLinks = (markdown: string, hrefOf: (link: HtmlNoteLink) => string | undefined): string =>
  findHtmlNoteLinks(markdown).reduceRight((content, link) => {
    const href = hrefOf(link);
    return href === undefined ? content : content.slice(0, link.start) + htmlAddress(href) + content.slice(link.end);
  }, markdown);

function isEscaped(source: string, offset: number): boolean {
  let slashes = 0;
  for (let index = offset - 1; source[index] === "\\"; index -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function htmlElementRanges(markdown: string): { start: number; end: number }[] {
  return [...markdown.matchAll(/<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1\s*>/gi)]
    .map((match) => ({ start: match.index!, end: match.index! + match[0].length }));
}

function inRange(offset: number, ranges: { start: number; end: number }[]): boolean {
  return ranges.some(({ start, end }) => start <= offset && offset < end);
}

export type PositionedLink = RawLink & {
  start: number;
  end: number;
  /** A Markdown link's destination span, so a rewrite can keep its label markup and title. */
  destination?: { start: number; end: number };
};

/** The destination after a link's `](`: `<…>`, or a run without spaces that balances parentheses. */
function destinationSpan(markdown: string, from: number): { start: number; end: number } {
  // A destination may start on the next line, after that line's blockquote markers.
  const start = from + /^[ \t]*(?:\r?\n(?:[ \t]*>)*[ \t]*)?/.exec(markdown.slice(from))![0].length;
  if (markdown[start] === "<") return { start, end: markdown.indexOf(">", start) + 1 };
  let depth = 0;
  let end = start;
  for (; end < markdown.length; end += 1) {
    const char = markdown[end]!;
    if (char === "\\") end += 1;
    else if (/\s/.test(char) || (char === ")" && depth === 0)) break;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
  }
  return { start, end };
}

/** The span of a parsed inline link's destination in `markdown`; `undefined` for an autolink, which has none of its own. */
export function linkDestination(markdown: string, link: Link): { start: number; end: number } | undefined {
  const start = link.position!.start.offset!;
  if (markdown[start] !== "[") return undefined;
  // The label's last child ends at its `]`, so `](` follows it.
  return destinationSpan(markdown, (link.children.at(-1)?.position?.end.offset ?? start + 1) + 2);
}

function isRoamMarker(markdown: string, start: number, end: number, target: string): boolean {
  if (target === ">" && /^(?:\s|$)/.test(markdown.slice(end))) return true;
  if (markdown.slice(start - 2, start) !== "{{") return false;
  const suffix = markdown.slice(end);
  return (/^(?:TODO|DONE)$/i.test(target) && suffix.startsWith("}}")) ||
    (/^(?:audio|video|pdf)$/i.test(target) && /^:\s*[^}\r\n]+\}\}/.test(suffix));
}

/** What may stand in a wikilink's label beside plain text. */
const LABEL_MARKUP: ReadonlySet<string> = new Set(["emphasis", "strong", "delete", "inlineCode"]);

/** Whether `node` is formatting that a wikilink's label may hold: nothing in it is a link, a picture, HTML or another wikilink. */
const isLabelMarkup = (node: Nodes, markdown: string): boolean =>
  LABEL_MARKUP.has(node.type) && (!("children" in node) || node.children.every((child) => (child.type === "text"
    ? !markdown.slice(child.position?.start.offset, child.position?.end.offset).includes("[[")
    : isLabelMarkup(child, markdown))));

/** Stands for formatting in an {@link InlineRun}. */
const MARKUP = "\0";
/** Stands for what no wikilink reaches across: a link, a picture, HTML. */
const WALL = "\x01";
/** `[[target]]` or `[[target|label]]`, with formatting in the label only, whose own `[[` would start another link. */
const WIKILINK = /(?<!!)\[\[([^\]\0\x01]+|[^\]\0\x01|]+\|(?:(?!\[\[)[^\]\x01])+)\]\]/g;

/** A stretch of a note's text, and the formatting in it. */
interface InlineRun {
  /** The source from `start`, character for character, with {@link MARKUP} and {@link WALL} for what isn't text. */
  readonly text: string;
  readonly start: number;
  readonly markup: readonly { readonly start: number; readonly end: number; readonly words: string }[];
}

/** What `parent` holds as one run, since the parser splits a wikilink where its label is formatted. */
function inlineRun(markdown: string, parent: Nodes, skipped: (offset: number) => boolean): InlineRun | undefined {
  if (!("children" in parent) || !parent.children.some(({ type }) => type === "text")) return undefined;
  // What the parser made up, such as a bare address's link, has no place in the source.
  const placed = parent.children.filter(({ position }) => position);
  const start = placed[0]?.position!.start.offset;
  if (start === undefined) return undefined;
  const markup: { start: number; end: number; words: string }[] = [];
  let text = "";
  for (const child of placed) {
    const [from, to] = [child.position!.start.offset!, child.position!.end.offset!];
    const source = markdown.slice(from, to);
    const formatted = isLabelMarkup(child, markdown);
    if (formatted) markup.push({ start: from, end: to, words: toString(child) });
    text = text.padEnd(from - start, WALL) + (child.type === "text" && !skipped(from) ? source : (formatted ? MARKUP : WALL).repeat(source.length));
  }
  return { text, start, markup };
}

/** `raw`, a wikilink's source from `start`, as its parts. Its label is the plain words the page shows. */
function wikilinkParts(raw: string, start: number, { markup }: InlineRun): { targetWithSection: string; label: string | undefined } {
  const [targetWithSection, label] = splitAlias(raw.slice(2, -2));
  if (label === undefined) return { targetWithSection, label };
  const from = start + raw.length - 2 - label.length;
  const words = markup.filter((span) => from <= span.start && span.end <= from + label.length)
    .reduceRight((plain, span) => plain.slice(0, span.start - from) + span.words + plain.slice(span.end - from), label);
  return { targetWithSection, label: words };
}

function collectLinkSpans(markdown: string, roamReserved = false): PositionedLink[] {
  const links: PositionedLink[] = [];
  const htmlRanges = htmlElementRanges(markdown);
  visit(markdownParser.parse(markdown), (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;

    if (node.type === "linkReference") return SKIP;
    if (node.type === "link" && !inRange(start, htmlRanges)) {
      if (/^[a-z][\w+.-]*:/i.test(node.url) || node.url.startsWith("//")) return SKIP;
      const [target, section] = node.url.split("#");
      links.push({
        raw: markdown.slice(start, end), target: target ?? "", section: section || undefined,
        label: toString(node), type: "markdown", start, end,
        destination: linkDestination(markdown, node),
      });
      return SKIP;
    }

    const run = inlineRun(markdown, node, (offset) => inRange(offset, htmlRanges));
    for (const match of run?.text.matchAll(WIKILINK) ?? []) {
      const offset = run!.start + match.index;
      const raw = markdown.slice(offset, offset + match[0].length);
      if (markdown[offset - 1] === "!" || isEscaped(markdown, offset)) continue;
      const { targetWithSection, label } = wikilinkParts(raw, offset, run!);
      const [target, section] = targetWithSection.split("#");
      if (roamReserved && isRoamMarker(markdown, offset, offset + raw.length, target ?? "")) continue;
      if (target?.startsWith("http://") || target?.startsWith("https://")) continue;
      links.push({ raw, target: target ?? "", section: section || undefined, label, type: "wikilink", start: offset, end: offset + raw.length });
    }
  });
  // A paragraph's own come before those inside its formatting.
  return links.sort((left, right) => left.start - right.start);
}

/** Applies `escape` to each `special` character of `label` outside its inline code, which shows every character as it is. */
export function escapeOutsideCode(label: string, special: RegExp, escape: (character: string) => string): string {
  // A letter in front keeps a label such as `- one` from being read as a list.
  const code = label.includes("`") ? nodeSpans(`x${label}`, CODE) : [];
  return label.replace(special, (character, offset: number) => (code.some(({ start, end }) => start <= offset + 1 && offset + 1 < end) ? character : escape(character)));
}

const HTML_ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** A wikilink's label as it is written, formatting included. Without one, its target, or the heading it names on its own page. */
export const wikilinkLabel = ({ raw, target, section = "" }: Pick<RawLink, "raw" | "target" | "section">): string => splitAlias(raw.slice(2, -2))[1] ?? (target || section);

/** Whether `link` names a heading on the page it is on, as `[[#Costs]]` does. */
export const isOwnSection = ({ type, target, section }: { readonly type: string; readonly target: string; readonly section?: string }): boolean =>
  type === "wikilink" && !target.trim() && section !== undefined;

/** What Markdown lets a backslash make text. The rest of what a note reads as syntax needs a reference. */
const BACKSLASHED = /[\\`*_~[\]#|]/;
/** Plain words as Markdown that shows them, whatever they hold. */
export const literalMarkdown = (words: string): string =>
  words.replace(/[&<>"'\\`*_~[\]#|=%$^]/g, (character) => HTML_ENTITIES[character] ?? (BACKSLASHED.test(character) ? `\\${character}` : `&#${character.charCodeAt(0)};`));

/** What a link shows, to stand between HTML tags in the note's Markdown, which still formats a wikilink's label. */
export function linkLabelHtml(link: Pick<RawLink, "raw" | "target" | "section" | "label" | "type">): string {
  const escape = (character: string) => HTML_ENTITIES[character]!;
  if (link.type === "wikilink") return escapeOutsideCode(wikilinkLabel(link), /[&<>"']/g, escape);
  return (link.label ?? link.target).replace(/[&<>"']/g, escape);
}

/** Authored wikilinks and Markdown links with source spans; excludes code, embeds, escaped text, and raw HTML. */
export const findLinkSpans = (markdown: string): PositionedLink[] => collectLinkSpans(markdown);

/** Authored wikilinks with source spans; excludes code, embeds, escaped text, and raw HTML. */
export const findWikilinkSpans = (markdown: string): PositionedLink[] =>
  collectLinkSpans(markdown).filter((link) => link.type === "wikilink");

export const extractRawLinks = (markdown: string, roamReserved = false): RawLink[] =>
  collectLinkSpans(markdown, roamReserved).map(({ start: _start, end: _end, ...link }) => link);

/** Source spans for authored links; excludes code, embeds, escaped text, and raw HTML. */
export function findRawLinkSpans(markdown: string, raw: string, type: RawLink["type"], roamReserved = false): { start: number; end: number }[] {
  return collectLinkSpans(markdown, roamReserved)
    .filter((link) => link.raw === raw && link.type === type)
    .map(({ start, end }) => ({ start, end }));
}
