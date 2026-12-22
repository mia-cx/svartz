/**
 * Markdown parsing utilities — ported from @svartz/vault parse.ts.
 * Kept Effect-free for plugin authors.
 */

import GithubSlugger, { slug } from "github-slugger";
import yaml from "js-yaml";
import type { TocEntry } from "@svartz/core";
import type { Heading } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkParse from "remark-parse";
import { parse as parseToml, TomlDate } from "smol-toml";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { maskHiddenComments } from "./asset-references";
import { hasImpossibleDay } from "./calendar";
import remarkGfm from "./gfm";
import { findWikilinkSpans, replaceEmbeds, wikilinkLabel } from "./link-spans";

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
  const frontmatterMatch = FRONTMATTER_BLOCK_REGEX.exec(content);
  if (!frontmatterMatch) {
    if (FRONTMATTER_OPEN_REGEX.test(content)) throw new Error("Unterminated frontmatter");
    return { frontmatter: undefined, bodyMarkdown: content };
  }

  const [block, fence, source] = frontmatterMatch as unknown as [string, string, string];
  const parsed: unknown = fence === "+++"
    ? readToml(source)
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
  const shown = markdown.replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/g, " ");
  const source = findWikilinkSpans(shown).reduceRight((text, link) => text.slice(0, link.start) + wikilinkLabel(link) + text.slice(link.end), shown);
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

/**
 * The headings on the page of a note whose links are resolved: the words each shows, and the id `rehype-slug` gives it
 * from those words. A heading that shows only a picture has neither. Links are HTML already, while embeds are still to
 * be filled in: `embed` gives the start of what the page shows for one, on one line.
 */
export const pageHeadings = (markdown: string, embed: (inner: string) => string): TocEntry[] => {
  const slugger = new GithubSlugger();
  const headings: TocEntry[] = [];
  visit(markdownParser.parse(replaceEmbeds(markdown, (_raw, inner) => embed(inner))), "heading", (node) => {
    const text = toString(node, { includeHtml: false, includeImageAlt: false });
    headings.push({ depth: node.depth, text: text.trim(), slug: slugger.slug(text) });
  });
  return headings;
};

/** The headings of {@link pageHeadings} that show words, for a contents list. */
export const extractHeadings = (markdown: string, embed: (inner: string) => string): TocEntry[] =>
  pageHeadings(markdown, embed).filter(({ text }) => text);

/**
 * The section of a note's source under the heading that `headingSlug` names, up to the next heading as high or higher,
 * and that heading's id on the page. An embed names a heading by what its source says, an image's alt text and a link's
 * label included, or else by its id on the page, or else by the words it shows. `page` has the note's headings as the
 * page shows them. An `executable` note is `.svx`, whose HTML may hold what is a comment elsewhere.
 */
export const extractSectionMarkdown = (
  markdown: string,
  headingSlug: string,
  page: readonly TocEntry[] = [],
  executable = false,
): { readonly markdown: string; readonly id: string | undefined } | undefined => {
  const nodes: Heading[] = [];
  // The page shows no comment, nor a heading in one.
  visit(markdownParser.parse(maskHiddenComments(markdown, executable)), "heading", (node) => void nodes.push(node));
  const [sources, ids] = [new GithubSlugger(), new GithubSlugger()];
  const labelled = (text: string) => text.replace(/!?\[\[([^\]|]*?)(?:\|([^\]]*))?\]\]/g, (_m, target, label) => label ?? target);
  // One without a name still ends the section before it.
  const headings = nodes.map((node, index) => {
    const source = labelled(toString(node)).trim();
    const shown = labelled(toString(node, { includeHtml: false, includeImageAlt: false }));
    const slugged = ids.slug(shown);
    // Where the source and the page don't have the same headings, the source is the best there is.
    const { text, slug: id } = page.length === nodes.length ? page[index]! : { text: shown.trim(), slug: slugged };
    return {
      depth: node.depth,
      line: node.position!.start.line - 1,
      id: text ? id : undefined,
      names: [source ? sources.slug(source) : undefined, ...(text ? [id, slug(text)] : [])],
    };
  });
  const lines = markdown.split("\n");
  const start = [0, 1, 2].map((rank) => headings.findIndex(({ names }) => names[rank] === headingSlug)).find((index) => index >= 0);
  if (start === undefined) return undefined;
  const { depth, line, id } = headings[start]!;
  const end = headings.slice(start + 1).find((next) => next.depth <= depth)?.line ?? lines.length;
  return { markdown: lines.slice(line, end).join("\n").trim(), id };
};
