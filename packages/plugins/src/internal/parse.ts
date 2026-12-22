/**
 * Markdown parsing utilities — ported from @svartz/vault parse.ts.
 * Kept Effect-free for plugin authors.
 */

import GithubSlugger, { slug } from "github-slugger";
import yaml from "js-yaml";
import type { TocEntry } from "@svartz/core";
import { toString } from "mdast-util-to-string";
import remarkParse from "remark-parse";
import { parse as parseToml } from "smol-toml";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { splitAlias } from "./attachments";
import { hasImpossibleDay } from "./calendar";
import remarkGfm from "./gfm";
import { replaceEmbeds } from "./link-spans";

const FRONTMATTER_OPEN_REGEX = /^(---|\+\+\+)\s*\r?\n/;
const FRONTMATTER_BLOCK_REGEX = /^(---|\+\+\+)\s*\r?\n([\s\S]*?)\r?\n\1\s*(?:\r?\n|$)/;
const TEMPLATER_TAG_REGEX = /<%[\s\S]*?%>/g;
/** What YAML reads in place of a Templater tag. */
const TEMPLATER_STAND_IN = "svartz-templater";
const markdownParser = unified().use(remarkParse);
const gfmParser = unified().use(remarkParse).use(remarkGfm);

export { extractRawLinks, findLinkSpans, findRawLinkSpans, findWikilinkSpans, type PositionedLink } from "./link-spans";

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

/**
 * The line of a note, from 1, that its frontmatter's parser stopped at; undefined for an error that names none. YAML
 * counts from 0 and TOML from 1, both below the opening fence and the blank lines after it. YAML doesn't see the lines
 * a Templater tag takes, either.
 */
export function frontmatterErrorLine(content: string, error: unknown): number | undefined {
  const { mark, line } = error as { readonly mark?: { readonly line: number; readonly position: number }; readonly line?: number };
  const block = FRONTMATTER_BLOCK_REGEX.exec(content);
  if (!block || (!mark && line === undefined)) return undefined;
  let below = mark ? mark.line : line! - 1;
  // How many characters the stand-ins for the tags so far are shorter than the tags.
  let shorter = 0;
  for (const tag of mark ? block[2]!.matchAll(TEMPLATER_TAG_REGEX) : []) {
    if (tag.index - shorter >= mark!.position) break;
    below += newlines(tag[0]);
    shorter += tag[0].length - TEMPLATER_STAND_IN.length;
  }
  return newlines(FRONTMATTER_OPEN_REGEX.exec(content)![0]) + below + 1;
}

function sanitizeFrontmatterSource(frontmatterSource: string): string {
  return frontmatterSource.replace(TEMPLATER_TAG_REGEX, TEMPLATER_STAND_IN);
}

/**
 * A note's frontmatter and the body below it, for the build, servers and the browser alike. A note without a block has
 * no `frontmatter`. Throws when a block is there but can't be read, so nobody takes a private note for a public one.
 */
export const extractFrontmatter = (
  content: string,
): { frontmatter?: Record<string, unknown>; bodyMarkdown: string } => {
  const frontmatterMatch = FRONTMATTER_BLOCK_REGEX.exec(content);
  if (!frontmatterMatch) {
    if (FRONTMATTER_OPEN_REGEX.test(content)) throw new Error("Unterminated frontmatter");
    return { frontmatter: undefined, bodyMarkdown: content };
  }

  const [block, fence, source] = frontmatterMatch as unknown as [string, string, string];
  const parsed: unknown = fence === "+++"
    ? parseToml(source)
    // The whole block: a stray line such as `----` is an error, never the end, or a `private: true` below it is lost.
    : yaml.safeLoad(sanitizeFrontmatterSource(source), { schema: FRONTMATTER_SCHEMA });
  // Blank, only comments or `null`, it sets nothing.
  const frontmatter = parsed ?? {};
  if (typeof frontmatter !== "object" || Array.isArray(frontmatter)) throw new Error("Frontmatter holds no fields");
  return { frontmatter: frontmatter as Record<string, unknown>, bodyMarkdown: content.slice(block.length) };
};

export const stripMarkdownToText = (markdown: string): string =>
  markdown
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/%%[\s\S]*?%%/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]+`/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(
      /!?\[\[([^\]|]*?)(?:\|([^\]]*))?\]\]/g,
      (_m, _target, label) => label ?? _target,
    )
    .replace(/[#>*_~|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A generated description stops at the last whole sentence that fits; a longer first sentence stays whole. */
const DESCRIPTION_LENGTH = 300;
const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });
/** `![[diagram.png]]`: an embed shows a file, so it gives a description no words. */
const WIKI_EMBED = /!\[\[[^\]]*\]\]/g;

/** The first paragraph's text: top-level prose first, else one in a list or callout, else a table's cells. */
function firstParagraph(markdown: string): string {
  // GFM, so tables and footnotes are what they are instead of prose with marks in it.
  const source = markdown.replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/g, " ");
  const tree = gfmParser.parse(source);
  // `toString` drops a hard break, which would join the sentences on either side of it.
  visit(tree, "break", (_node, index, parent) => {
    if (parent && index !== undefined) parent.children[index] = { type: "text", value: " " };
  });
  // A mark whose footnote is missing is no footnote to the parser, and still no word. An escaped one is text.
  visit(tree, "text", (node) => {
    if (source.slice(node.position?.start.offset, node.position?.end.offset).includes("\\[^")) return;
    node.value = node.value.replace(/\[\^[^\]\s]+\]/g, "");
  });
  const text = (node: Parameters<typeof toString>[0]) => toString(node, { includeHtml: false, includeImageAlt: false })
    .replace(WIKI_EMBED, "")
    .replace(/\[\[([^\]|]*?)(?:\|([^\]]*))?\]\]/g, (_match, target: string, label?: string) => label ?? target)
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
  return words || stripMarkdownToText(markdown.replace(WIKI_EMBED, " ").replace(/^\[\^[^\]]+\]:.*$|\[\^[^\]]+\]/gm, ""));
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

/** An embed's target that is a file, by its extension, rather than a note. */
const FILE = /\.(?!(?:md|mdx|svx)$)[a-z]\w*$/i;

/**
 * The headings of a note whose links are resolved, for its contents list: the words each shows, and the id `rehype-slug`
 * gives it from those words. A heading that shows only a picture has none, and is left out.
 */
export const extractHeadings = (markdown: string): TocEntry[] => {
  const slugger = new GithubSlugger();
  const headings: TocEntry[] = [];
  // Links are HTML already, so whatever else has brackets shows them. Embeds are still to be filled in: an empty image,
  // which has no words either, keeps the space around a file's, and a line that starts with one can still be a heading.
  // A note's is a block, as a line that starts with a comment is.
  const placeholder = (_raw: string, inner: string) => (FILE.test(splitAlias(inner)[0].trim()) ? "![]()" : "<!---->");
  visit(markdownParser.parse(replaceEmbeds(markdown, placeholder)), "heading", (node) => {
    const text = toString(node, { includeHtml: false, includeImageAlt: false });
    const slug = slugger.slug(text);
    if (text.trim()) headings.push({ depth: node.depth, text: text.trim(), slug });
  });
  return headings;
};

/**
 * The section of a note's source under the heading that `headingSlug` names, up to the next heading as high or higher.
 * An embed names a heading by what its source says, an image's alt text and a link's label included, or else by its id
 * on the page, or else by the words it shows.
 */
export const extractSectionMarkdown = (
  markdown: string,
  headingSlug: string,
): string | undefined => {
  const [sources, ids] = [new GithubSlugger(), new GithubSlugger()];
  const labelled = (text: string) => text.replace(/!?\[\[([^\]|]*?)(?:\|([^\]]*))?\]\]/g, (_m, target, label) => label ?? target);
  // One without a name still ends the section before it.
  const headings: { depth: number; line: number; names: readonly (string | undefined)[] }[] = [];
  visit(markdownParser.parse(markdown), "heading", (node) => {
    if (!node.position) return;
    const source = labelled(toString(node)).trim();
    const shown = labelled(toString(node, { includeHtml: false, includeImageAlt: false }));
    const id = ids.slug(shown);
    headings.push({
      depth: node.depth,
      line: node.position.start.line - 1,
      names: [source ? sources.slug(source) : undefined, ...(shown.trim() ? [id, slug(shown.trim())] : [])],
    });
  });
  const lines = markdown.split("\n");
  const start = [0, 1, 2].map((rank) => headings.findIndex(({ names }) => names[rank] === headingSlug)).find((index) => index >= 0);
  if (start === undefined) return undefined;
  const end = headings.slice(start + 1).find(({ depth }) => depth <= headings[start]!.depth)?.line ?? lines.length;
  return lines.slice(headings[start]!.line, end).join("\n").trim();
};
