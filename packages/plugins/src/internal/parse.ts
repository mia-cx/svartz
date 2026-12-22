/**
 * Markdown parsing utilities — ported from @svartz/vault parse.ts.
 * Kept Effect-free for plugin authors.
 */

import GithubSlugger, { slug } from "github-slugger";
import yaml from "js-yaml";
import type { TocEntry } from "@svartz/core";
import type { Heading, Nodes } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkParse from "remark-parse";
import { parse as parseToml, TomlDate } from "smol-toml";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { hiddenCommentSpans, maskHiddenComments } from "./asset-references";
import { hasImpossibleDay } from "./calendar";
import remarkGfm from "./gfm";
import { findEmbeds, findWikilinkSpans, linkLabelHtml, mediaEmbeds, replaceEmbeds, wikilinkLabel } from "./link-spans";
import { markedSpans, replaceSpans } from "./spans";

const FRONTMATTER_OPEN_REGEX = /^(---|\+\+\+)\s*\r?\n/;
/** A closing fence, by the opening one, with the blank lines after it. */
const FRONTMATTER_CLOSE = { "---": /\r?\n---\s*(?:\r?\n|$)/g, "+++": /\r?\n\+\+\+\s*(?:\r?\n|$)/g };
const TEMPLATER_TAG = ["<%", "%>"] as const;
/** What YAML reads in place of a Templater tag. */
const TEMPLATER_STAND_IN = "svartz-templater";
const markdownParser = unified().use(remarkParse);
const gfmParser = unified().use(remarkParse).use(remarkGfm);

export { extractRawLinks, findLinkSpans, findWikilinkSpans, type PositionedLink } from "./link-spans";

const TIMESTAMP = "tag:yaml.org,2002:timestamp";
/** js-yaml's own type for dates. Its typings leave out the list that holds it. */
const timestamp = (yaml.DEFAULT_SAFE_SCHEMA as unknown as {
  readonly compiledImplicit: readonly { readonly tag: string; resolve(text: string | null): boolean; construct(text: string): Date }[];
}).compiledImplicit.find(({ tag }) => tag === TIMESTAMP)!;
/**
 * YAML as js-yaml reads it, except that an impossible date such as 2026-02-30 stays the text its author wrote, where
 * js-yaml's own type rolls it over to March 2.
 */
const FRONTMATTER_SCHEMA = new yaml.Schema({
  include: [yaml.DEFAULT_SAFE_SCHEMA],
  implicit: [
    new yaml.Type(TIMESTAMP, {
      kind: "scalar",
      resolve: (text: string | null) => timestamp.resolve(text),
      construct: (text: string) => (hasImpossibleDay(text) ? text : timestamp.construct(text)),
    }),
  ],
});

const newlines = (text: string): number => text.split("\n").length - 1;

/** A note's frontmatter: what it takes in `content`, fences and the blank lines around them included, and what is between. */
export function frontmatterBlock(content: string): { readonly block: string; readonly fence: "---" | "+++"; readonly source: string } | undefined {
  const opening = FRONTMATTER_OPEN_REGEX.exec(content);
  if (!opening) return undefined;
  const fence = opening[1] as "---" | "+++";
  const from = opening[0].length;
  const closing = FRONTMATTER_CLOSE[fence];
  closing.lastIndex = from;
  const close = closing.exec(content);
  if (close) return { block: content.slice(0, closing.lastIndex), fence, source: content.slice(from, close.index) };
  // With only blank lines in it, the last of those stands before the closing fence.
  closing.lastIndex = content.lastIndexOf("\n", from - 1) - (content[from - 2] === "\r" ? 1 : 0);
  const empty = newlines(opening[0]) > 1 ? closing.exec(content) : null;
  return empty ? { block: content.slice(0, empty.index + empty[0].length), fence, source: "" } : undefined;
}

/**
 * The line of a note, from 1, that its frontmatter's parser stopped at; undefined for an error that names none. YAML
 * counts from 0 and TOML from 1, both below the opening fence and the blank lines after it. YAML doesn't see the lines
 * a Templater tag takes, either.
 */
export function frontmatterErrorLine(content: string, error: unknown): number | undefined {
  const { mark, line } = error as { readonly mark?: { readonly line: number; readonly position: number }; readonly line?: number };
  const block = frontmatterBlock(content);
  if (!block || (!mark && line === undefined)) return undefined;
  let below = mark ? mark.line : line! - 1;
  // How many characters the stand-ins for the tags so far are shorter than the tags.
  let shorter = 0;
  for (const { start, end } of mark ? markedSpans(block.source, TEMPLATER_TAG) : []) {
    if (start - shorter >= mark!.position) break;
    below += newlines(block.source.slice(start, end));
    shorter += end - start - TEMPLATER_STAND_IN.length;
  }
  return newlines(FRONTMATTER_OPEN_REGEX.exec(content)![0]) + below + 1;
}

function sanitizeFrontmatterSource(frontmatterSource: string): string {
  return replaceSpans(frontmatterSource, markedSpans(frontmatterSource, TEMPLATER_TAG), () => TEMPLATER_STAND_IN);
}

/** Stands in for a TOML value, to see which line sets a property. */
const TOML_STAND_IN = "svartz-stand-in";
/** Steps spent on finding the dates of one block: one for each date, and one for each time it is parsed again. */
const MOST_TOML_STEPS = 50;

/**
 * TOML fields, with a date that isn't a day as the text it is, as YAML keeps one: the parser makes March 2 of
 * 2026-02-30, and a day in the year 0 of a time alone.
 */
function readToml(source: string): Record<string, unknown> {
  const lines = source.split("\n");
  let steps = MOST_TOML_STEPS;

  /**
   * The value of the property `key` as `source` writes it. The parser says which line sets it: the one where another
   * value changes what the property holds. Reading the lines here would take one in a table or in a text for it.
   */
  const written = (key: string): string | undefined => {
    if (steps-- <= 0) return undefined;
    for (const [index, line] of lines.entries()) {
      const named = line.indexOf(key);
      // A quoted key may hold an equals sign too.
      for (let at = named < 0 ? -1 : line.indexOf("=", named + key.length); at >= 0; at = line.indexOf("=", at + 1)) {
        if (steps-- <= 0) return undefined;
        const changed = [...lines.slice(0, index), `${line.slice(0, at + 1)} "${TOML_STAND_IN}"`, ...lines.slice(index + 1)];
        try {
          if (parseToml(changed.join("\n"))[key] === TOML_STAND_IN) return line.slice(at + 1).split("#", 1)[0]!.trim();
        } catch {
          // The line isn't one that sets a property.
        }
      }
    }
    return undefined;
  };

  return Object.fromEntries(Object.entries(parseToml(source)).map(([key, value]) => {
    if (!(value instanceof TomlDate)) return [key, value];
    // Without the line nobody can tell, and this text is no date to anyone.
    const text = written(key) ?? "unknown date";
    return [key, !value.isTime() && text.startsWith(value.toISOString().slice(0, "2026-01-01".length)) ? value : text];
  }));
}

/**
 * A note's frontmatter and the body below it, for the build, servers and the browser alike. A note without a block has
 * no `frontmatter`. Throws when a block is there but can't be read, so nobody takes a private note for a public one.
 */
export const extractFrontmatter = (
  content: string,
): { frontmatter?: Record<string, unknown>; bodyMarkdown: string } => {
  const found = frontmatterBlock(content);
  if (!found) {
    if (FRONTMATTER_OPEN_REGEX.test(content)) throw new Error("Unterminated frontmatter");
    return { frontmatter: undefined, bodyMarkdown: content };
  }

  const { block, fence, source } = found;
  const parsed: unknown = fence === "+++"
    ? readToml(source)
    // The whole block: a stray line such as `----` is an error, never the end, or a `private: true` below it is lost.
    : yaml.safeLoad(sanitizeFrontmatterSource(source), { schema: FRONTMATTER_SCHEMA });
  // Blank, only comments or `null`, it sets nothing.
  const frontmatter = parsed ?? {};
  if (typeof frontmatter !== "object" || Array.isArray(frontmatter)) throw new Error("Frontmatter holds no fields");
  return { frontmatter: frontmatter as Record<string, unknown>, bodyMarkdown: content.slice(block.length) };
};

/** `[[target|label]]`, or its embed, in text without markup. */
const WIKILINK_WORDS = /!?\[\[((?:(?!\[\[)[^\]|])*)(?:\|((?:(?!\[\[)[^\]])*))?\]\]/g;

export const stripMarkdownToText = (markdown: string): string =>
  // Whichever opens first holds the others, as a code example may show a comment.
  replaceSpans(markdown, markedSpans(markdown, ["```", "```"], ["<!--", "-->"], ["%%", "%%"]), () => " ")
    // Before code, as a tag may hold a backtick. A `>` ends no comment.
    .replace(/<(?!!--)[^<>]+>/g, " ")
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/`[^`]+`/g, "")
    // Outside code, a comment that nothing closes hides the rest of the page.
    .replace(/^ {0,3}<!--[\s\S]*/m, " ")
    .replace(/(?<!\\)\[\^[^[\]\s]+\]:?/g, "")
    .replace(/!\[[^[\]]*\]\((?:(?!\]\()[^)])*\)/g, " ")
    .replace(/!?\[([^[\]]*)\]\((?:(?!\]\()[^)])*\)/g, "$1")
    .replace(WIKILINK_WORDS, (_match, target: string, label?: string) => label ?? target)
    .replace(/[#>*_~|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A generated description stops at the last whole sentence that fits; a longer first sentence stays whole. */
const DESCRIPTION_LENGTH = 300;
const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });

/** The first paragraph's text: top-level prose first, else one in a list or callout, else a table's cells. */
function firstParagraph(markdown: string): string {
  // GFM, so tables and footnotes are what they are instead of prose with marks in it.
  const shown = replaceSpans(markdown, markedSpans(markdown, ["<!--", "-->"], ["%%", "%%"]), () => " ");
  // An embed shows a file, so it gives a description no words. Tags keep both inline: `1. Setup` would start a list.
  const written = replaceEmbeds(mediaEmbeds(shown), () => "<a></a>");
  const source = replaceSpans(written, findWikilinkSpans(written), (_raw, link) => `<a>${wikilinkLabel(link)}</a>`);
  const tree = gfmParser.parse(source);
  // `toString` drops a hard break, which would join the sentences on either side of it.
  visit(tree, "break", (_node, index, parent) => {
    if (parent && index !== undefined) parent.children[index] = { type: "text", value: " " };
  });
  // A mark whose footnote is missing is no footnote to the parser, and still no word. An escaped one is text.
  visit(tree, "text", (node) => {
    if (source.slice(node.position?.start.offset, node.position?.end.offset).includes("\\[^")) return;
    node.value = node.value.replace(/\[\^[^[\]\s]+\]/g, "");
  });
  const text = (node: Parameters<typeof toString>[0]) => toString(node, { includeHtml: false, includeImageAlt: false })
    .replace(/^\[![\w-]+\][+-]?/, "")
    .replace(/\s+/g, " ")
    .trim();
  const paragraphs: string[] = [];
  const cells: string[] = [];
  visit(tree, (node) => {
    if (node.type === "footnoteDefinition") return SKIP;
    if (node.type === "paragraph" || node.type === "tableCell") (node.type === "paragraph" ? paragraphs : cells).push(text(node));
  });
  const topLevel = tree.children.find((node) => node.type === "paragraph" && text(node));
  const words = (topLevel && text(topLevel)) || paragraphs.find(Boolean) || cells.filter(Boolean).join(" ");
  return words || stripMarkdownToText(written.replace(/^\[\^[^[\]]+\]:.*$|\[\^[^[\]]+\]/gm, ""));
}

/** A note's description from its first paragraph, cut at a sentence boundary. */
export const extractDescription = (markdown: string): string => {
  let description = "";
  for (const { segment } of sentenceSegmenter.segment(firstParagraph(markdown))) {
    if (description && (description + segment).trim().length > DESCRIPTION_LENGTH) break;
    description += segment;
  }
  return description.trim();
};

export const countWords = (markdown: string): number => {
  const stripped = stripMarkdownToText(markdown);

  if (stripped.length === 0) return 0;
  return stripped.split(/\s+/).filter((w) => w.length > 0).length;
};

/** A heading of a note, read from its source. */
export interface NoteHeading {
  readonly depth: number;
  /** Its line in the source, from 0. */
  readonly line: number;
  /** The words the page shows for it, and its id there. One without letters or digits, such as a picture's, has none to link to. */
  readonly text: string;
  readonly id: string | undefined;
  /** The slugs a link may name it by, the surest first: what its source says, its id, its words. */
  readonly names: readonly (string | undefined)[];
}

const lineCount = (text: string): number => text.split("\n").length;
/** `words` as people read them, whatever stood between two. */
const oneSpaced = (words: string): string => words.replace(/\s+/g, " ").trim();

/** The words of a parsed heading as the page shows them, and the id `rehypeHeadingIds` gives it from those words. */
function headingWords(node: Heading, slugger: GithubSlugger): { text: string; id: string } {
  const text = toString(node, { includeHtml: false, includeImageAlt: false });
  // This parser leaves the marks of struck and highlighted text, which the page doesn't show. An id never has any.
  return { text: text.replace(/(==|~~)(?!\s)([^=~\n]+)\1/g, "$2").trim(), id: slugger.slug(text) };
}

/**
 * The headings of a note whose links are resolved that show words, for its contents list. Links are HTML already, while
 * embeds are still to be filled in: `embed` gives what stands in for one.
 */
export const extractHeadings = (markdown: string, embed: (inner: string) => string): TocEntry[] => {
  const slugger = new GithubSlugger();
  const headings: TocEntry[] = [];
  visit(markdownParser.parse(replaceEmbeds(markdown, (_raw, inner) => embed(inner))), "heading", (node) => {
    const { text, id } = headingWords(node, slugger);
    if (text) headings.push({ depth: node.depth, text, slug: id });
  });
  return headings;
};

/**
 * The headings a note's page shows, read from its source, so that a link or an embed can find one before the page is
 * made. `embed` gives what stands in for an embed, as in {@link extractHeadings}. An `executable` note is `.svx`,
 * whose HTML may hold what is a comment elsewhere.
 */
export function noteHeadings(markdown: string, embed: (inner: string) => string, executable = false): NoteHeading[] {
  // What the source says, an image's alt text and an embed's label included, by the line each heading is on.
  const sources = new Map<number, string>();
  const [named, ids] = [new GithubSlugger(), new GithubSlugger()];
  visit(markdownParser.parse(maskHiddenComments(markdown, executable)), "heading", (node) => {
    const words = oneSpaced(toString(node).replace(WIKILINK_WORDS, (_match, target: string, label?: string) => label ?? target));
    if (words) sources.set(node.position!.start.line, named.slug(words));
  });
  // Comments and links become what the page has for them, on as many lines, so that a comment leaves its place.
  const visible = replaceSpans(markdown, hiddenCommentSpans(markdown, executable), (comment) => `<!--${comment.replace(/[^\n]/g, "")}-->`);
  const linked = replaceSpans(visible, findWikilinkSpans(visible), (_raw, link) => `<a>${linkLabelHtml(link)}</a>`);
  // An embed may take more lines than its source: which line each one is on, and how many it adds.
  const added: { readonly line: number; readonly lines: number }[] = [];
  let shown = "";
  let cursor = 0;
  for (const { start, end, inner } of findEmbeds(linked)) {
    const standIn = embed(inner);
    shown += linked.slice(cursor, start);
    added.push({ line: lineCount(shown), lines: lineCount(standIn) - lineCount(linked.slice(start, end)) });
    shown += standIn;
    cursor = end;
  }
  const headings: NoteHeading[] = [];
  visit(markdownParser.parse(shown + linked.slice(cursor)), "heading", (node) => {
    const at = node.position!.start.line;
    const line = added.reduce((source, embedded) => (embedded.line < at ? source - embedded.lines : source), at);
    const words = headingWords(node, ids);
    const text = oneSpaced(words.text);
    const id = text && words.id ? words.id : undefined;
    headings.push({ depth: node.depth, line: line - 1, text, id, names: [sources.get(line), id, text ? slug(text) : undefined] });
  });
  return headings;
}

/** The heading that `name`, a link's or an embed's own words as a slug, stands for: by its source first, then by its id, then by its words. */
export const findHeading = (headings: readonly NoteHeading[], name: string): NoteHeading | undefined =>
  [0, 1, 2].map((rank) => headings.find(({ names }) => names[rank] === name)).find(Boolean);

/** A link's or an embed's section, and how it is written. */
export type SectionLink = { readonly type: "wikilink" | "markdown" | "html"; readonly section?: string };

/** The heading that `link` names. A Markdown or HTML link names an id, if there is one, and a wikilink the heading's words. */
export const linkedHeading = (headings: readonly NoteHeading[], { type, section = "" }: SectionLink): NoteHeading | undefined =>
  (type === "wikilink" ? undefined : headings.find(({ id }) => id !== undefined && id === section)) ?? findHeading(headings, slug(section));

/** The definition that `node` refers to, as `<its type>:<its label>`; `undefined` when it is no reference. */
const referenceName = (node: Nodes): string | undefined =>
  node.type === "footnoteReference" ? `footnoteDefinition:${node.identifier}`
  : node.type === "linkReference" || node.type === "imageReference" ? `definition:${node.identifier}` : undefined;

/**
 * The section of a note's source under `heading`, one of its `headings`, up to the next heading as high or higher. The
 * footnotes and link addresses it uses from elsewhere in the note follow it, never one from a hidden comment. An
 * `executable` note is `.svx`, as in {@link noteHeadings}.
 */
export function sectionMarkdown(markdown: string, headings: readonly NoteHeading[], heading: NoteHeading, executable = false): string {
  const end = headings.find(({ line, depth }) => line > heading.line && depth <= heading.depth)?.line;
  const section = markdown.split("\n").slice(heading.line, end).join("\n").trim();

  /** What the section refers to, and each definition elsewhere with what it refers to in turn, all from one parse. */
  const used = new Set<string>();
  const definitions = new Map<string, { readonly text: string; readonly refersTo: readonly string[] }>();
  const visible = maskHiddenComments(markdown, executable);
  visit(gfmParser.parse(visible), (node) => {
    // An address that only our own GFM step links, as in `（www.a.com）`, has no place in the source.
    if (!node.position) return;
    const { start, end: until } = node.position;
    const inside = start.line > heading.line && (end === undefined || start.line <= end);
    const name = referenceName(node);
    if (inside && name) used.add(name);
    if (inside || (node.type !== "definition" && node.type !== "footnoteDefinition")) return;
    const key = `${node.type}:${node.identifier}`;
    if (definitions.has(key)) return;
    const refersTo: string[] = [];
    visit(node, (part) => {
      const cited = referenceName(part);
      if (cited) refersTo.push(cited);
    });
    definitions.set(key, { text: visible.slice(start.offset, until.offset), refersTo });
  });

  const parts = [section];
  // A set also hands out what is added on the way, so this follows a footnote that cites another.
  for (const name of used) {
    const definition = definitions.get(name);
    if (!definition) continue;
    parts.push(definition.text);
    for (const next of definition.refersTo) used.add(next);
  }
  return parts.join("\n\n");
}
