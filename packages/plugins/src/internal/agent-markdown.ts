/**
 * Markdown copies of published pages for LLM agents. Each copy starts from the
 * author's source, so math stays TeX and callouts stay callouts. Anything the
 * page hides stays out: Obsidian and HTML comments, and `.svx` script and style.
 */
import GithubSlugger from "github-slugger";
import matter from "gray-matter";
import { posix } from "node:path";
import type { ProcessedFile } from "@svartz/core";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { hiddenCommentSpans, htmlAssetSpans, maskHiddenComments, referenceDefinitionSpans } from "./asset-references";
import { parseMediaReference, type MediaReference } from "../media";
import remarkGfm from "./gfm";
import { linkDestination } from "./link-spans";
import { findLinkSpans } from "./parse";
import { mapSrcset } from "./srcset";
import { IMAGE_EXTENSIONS, splitEmbedInner } from "./attachments";

const markdownParser = unified().use(remarkParse);
const EMBED = /!\[\[([^\]]+)\]\]/g;
const SVX_BLOCK = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
// `![[photo.png|300]]` sizes an image; it is not alt text.
const IMAGE_SIZE = /^\d+(?:x\d+)?$/;
const NOTE_FILE = /\.(?:md|mdx|svx)$/i;

export interface AgentMarkdownLinks {
  /** URL for a resolved note link: its Markdown copy, or its page when it has none. Undefined hides the link. */
  note(target: { target: string; section?: string; type: "wikilink" | "markdown" }): string | undefined;
  /** URL for a public vault attachment named from this note. */
  asset(target: string): string | undefined;
  /** URL for a file `@svartz/plugin-media` stores. */
  media(name: string): string;
}

interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const anchor = (section: string | undefined): string =>
  section ? `#${new GithubSlugger().slug(section)}` : "";

const escapeLabel = (label: string): string => label.replace(/[[\]]/g, "\\$&");

/** An attachment keeps its authored `?query#fragment` verbatim, such as `manual.pdf#page=3`. Only note sections are heading slugs. */
const assetUrl = (links: AgentMarkdownLinks, target: string): string | undefined => {
  const url = links.asset(target);
  return url && `${url}${/[?#].*$/.exec(target)?.[0] ?? ""}`;
};

/** Plain text as a link's label that reads back the same, inside a table too. */
const literalLabel = (text: string): string => text.replace(/[\\`*_[\]<|]/g, "\\$&");

/**
 * An image that names an upload: readers of the copy have no player or download link, so only an image stays one. A link
 * can't hold another, so `inLink` anything else is its words alone, and the link around it keeps working.
 */
function mediaMarkdown(media: MediaReference, alt: string | null | undefined, links: AgentMarkdownLinks, inLink = false): string {
  const label = literalLabel(alt || (media.kind === "image" ? "" : media.name));
  if (media.kind === "image") return `![${label}](${links.media(media.name)})`;
  return inLink ? label : `[${label}](${links.media(media.name)})`;
}

/** A reference definition's destination, rewritten like an inline link's. Undefined keeps it as authored. */
function definitionUrl(target: string, links: AgentMarkdownLinks): string | undefined {
  const media = parseMediaReference(target);
  if (media) return links.media(media.name);
  // External URLs stay as authored, like inline ones; the note resolver's basename fallback would claim them.
  if (/^[a-z][\w+.-]*:/i.test(target) || target.startsWith("//")) return undefined;
  const asset = assetUrl(links, target);
  if (asset) return asset;
  const [path = "", section] = target.split("#");
  const url = links.note({ target: path, section: section || undefined, type: "markdown" });
  return url && `${url}${anchor(section)}`;
}

function embedReplacements(source: string, links: AgentMarkdownLinks): Replacement[] {
  const replacements: Replacement[] = [];
  const tree = markdownParser.parse(source);
  const definitions = new Map<string, string>();
  // The first definition of a name counts.
  visit(tree, "definition", ({ identifier, url }) => void (definitions.has(identifier) || definitions.set(identifier, url)));
  const linked = new Set<unknown>();
  visit(tree, ["link", "linkReference"], (link) => visit(link, ["image", "imageReference"], (image) => void linked.add(image)));
  visit(tree, (node) => {
    const start = node.position?.start.offset;
    if (start === undefined) return;
    if (node.type === "link") {
      const media = parseMediaReference(node.url);
      if (!media) return;
      const destination = linkDestination(source, node);
      // An autolink, `<media:…>`, has no destination of its own, and none could hold a relative URL.
      replacements.push(destination
        ? { ...destination, text: links.media(media.name) }
        : { start, end: node.position!.end.offset!, text: `[${media.name}](${links.media(media.name)})` });
      return;
    }
    if (node.type === "imageReference") {
      // An image's definition is rewritten where it stands; anything else becomes a link here.
      const media = parseMediaReference(definitions.get(node.identifier) ?? "");
      if (media && media.kind !== "image") replacements.push({ start, end: node.position!.end.offset!, text: mediaMarkdown(media, node.alt, links, linked.has(node)) });
      return;
    }
    if (node.type === "image") {
      const media = parseMediaReference(node.url);
      if (media) {
        replacements.push({ start, end: node.position!.end.offset!, text: mediaMarkdown(media, node.alt, links, linked.has(node)) });
        return;
      }
      const url = assetUrl(links, node.url);
      if (url) replacements.push({ start, end: node.position!.end.offset!, text: `![${escapeLabel(node.alt ?? "")}](${url})` });
      return;
    }
    if (node.type === "html") {
      const raw = source.slice(start, node.position!.end.offset!);
      const rewritten: Replacement[] = [];
      for (const { name, value, start: from, end: to } of node.value.includes("media:") ? urlAttributes(node.value) : []) {
        const url = (reference: string) => {
          const media = parseMediaReference(reference);
          return media && links.media(media.name);
        };
        const text = name === "srcset" ? mapSrcset(value, (each) => url(each) ?? assetUrl(links, each) ?? each) : url(value);
        const span = sourceSpan(raw, node.value, from, to);
        if (text === undefined || text === value || !span) continue;
        rewritten.push({ start: start + span.start, end: start + span.end, text: `${name}="${writeAttribute(text)}"` });
      }
      replacements.push(...rewritten);
      for (const span of htmlAssetSpans(node.value)) {
        // An attribute with an upload in it is rewritten whole above, its attachments too.
        if (rewritten.some(({ start: from, end: to }) => from <= start + span.start && start + span.end <= to)) continue;
        const url = assetUrl(links, span.target);
        // A tag inside a blockquote or list loses its markers in `value`, so its offsets may not match the source.
        if (!url || source.slice(start + span.start, start + span.end) !== span.target) continue;
        replacements.push({ start: start + span.start, end: start + span.end, text: url });
      }
      return;
    }
    if (node.type !== "text") return;
    for (const match of node.value.matchAll(EMBED)) {
      const offset = start + match.index!;
      if (source.slice(offset, offset + match[0].length) !== match[0]) continue;
      const { target, section, alias } = splitEmbedInner(match[1]!);
      const label = alias && !IMAGE_SIZE.test(alias) ? alias : undefined;
      const asset = assetUrl(links, section ? `${target}#${section}` : target);
      const text = asset
        ? IMAGE_EXTENSIONS.has(posix.extname(target).toLowerCase())
          ? `![${escapeLabel(label ?? "")}](${asset})`
          : `[${escapeLabel(label ?? posix.basename(target))}](${asset})`
        : noteLink(links.note({ target, section, type: "wikilink" }), label ?? target);
      replacements.push({ start: offset, end: offset + match[0].length, text });
    }
  });
  return replacements;
}

const noteLink = (url: string | undefined, label: string): string =>
  url ? `[${escapeLabel(label)}](${url})` : label;

/** Drop the blank runs that hidden comments leave behind. Code keeps its whitespace, since it may be data. */
function tidyOutsideCode(markdown: string): string {
  const tidy = (text: string) => text.replace(/^[ \t]+\n/gm, "\n").replace(/\n{3,}/g, "\n\n");
  let tidied = "";
  let cursor = 0;
  visit(markdownParser.parse(markdown), "code", (node) => {
    const start = node.position!.start.offset!;
    const end = node.position!.end.offset!;
    tidied += tidy(markdown.slice(cursor, start)) + markdown.slice(start, end);
    cursor = end;
  });
  return (tidied + tidy(markdown.slice(cursor))).replace(/^\n+/, "").trimEnd();
}

/**
 * A note's source as portable Markdown: hidden comments and `.svx` script and style removed,
 * wikilinks, embeds and Markdown links rewritten to the URLs `links` gives.
 */
export function portableMarkdown(file: ProcessedFile, source: string, links: AgentMarkdownLinks): string {
  const executable = file.extension === ".svx";
  const shown = executable ? source.replace(SVX_BLOCK, "") : source;
  const visible = maskHiddenComments(shown, executable);
  const replacements: Replacement[] = [
    // Comments go entirely, so text after one stays where it was instead of behind a run of spaces.
    ...hiddenCommentSpans(shown, executable).map(({ start, end }) => ({ start, end, text: "" })),
    ...findLinkSpans(visible).flatMap((link): Replacement[] => {
      const label = link.label ?? link.target;
      const asset = assetUrl(links, link.section ? `${link.target}#${link.section}` : link.target);
      const note = asset ? undefined : links.note(link);
      const url = asset ?? (note && `${note}${anchor(link.section)}`);
      // A Markdown link swaps only its destination, keeping its label markup and title.
      if (link.destination && url) return [{ ...link.destination, text: url }];
      // A Markdown link to another path, such as a host route, stays as authored. One to a note that
      // isn't public becomes its label, like a wikilink, rather than a link to a file that isn't published.
      if (link.destination && !NOTE_FILE.test(link.target)) return [];
      // An unresolved wikilink becomes its label, as on the page.
      return [{ start: link.start, end: link.end, text: noteLink(url, label) }];
    }),
    ...referenceDefinitionSpans(visible).flatMap(({ start, end, target }): Replacement[] => {
      const url = definitionUrl(target, links);
      return url ? [{ start, end, text: url }] : [];
    }),
    ...embedReplacements(visible, links),
  ].sort((left, right) => right.start - left.start);

  let body = visible;
  let limit = Infinity;
  for (const { start, end, text } of replacements) {
    // A link wrapping an already rewritten image keeps its authored URL rather than clobber the image.
    if (end > limit) continue;
    body = body.slice(0, start) + text + body.slice(end);
    limit = start;
  }
  return tidyOutsideCode(body);
}

/**
 * One page's Markdown copy: its transformed frontmatter (including display defaults), the title
 * as a heading unless the body opens with one, then the source with links rewritten.
 * Structured themes (API models, symbol docs) render from those properties, so the
 * copy keeps them alongside the generated title and description.
 */
export function agentMarkdown(
  file: ProcessedFile,
  source: string,
  page: { readonly title: string; readonly properties: Readonly<Record<string, unknown>> },
  links: AgentMarkdownLinks,
): string {
  const body = portableMarkdown(file, source, links);
  const content = `${/^#\s/.test(body) ? body : `# ${page.title}\n\n${body}`}`.trim();
  return Object.keys(page.properties).length > 0
    ? `${matter.stringify("", { ...page.properties }).trim()}\n\n${content}\n`
    : `${content}\n`;
}

const gfmParser = unified().use(remarkParse).use(remarkGfm);
/** Already absolute: it has a scheme, or names its host (`//cdn.example.org/…`). */
const isAbsolute = (url: string) => url.startsWith("//") || /^[a-z][\w+.-]*:/i.test(url);
/** The HTML attributes that hold URLs, and the elements whose copies rewrite them. */
const URL_ATTRIBUTES = new Set(["href", "src", "poster", "srcset"]);
const URL_ELEMENTS = new Set(["a", "audio", "iframe", "img", "link", "source", "video"]);

/** A destination as CommonMark reads it back: in `<…>` when it holds spaces, parentheses or angle brackets. */
const writeDestination = (url: string) => {
  const escaped = url.replace(/[\\<>]/g, "\\$&");
  return /[\s()<>]/.test(url) ? `<${escaped}>` : escaped;
};
const writeTitle = (title: string | null | undefined) => (title ? ` "${title.replace(/[\\"]/g, "\\$&")}"` : "");
/** An attribute's value, with `|` encoded too: a raw one would end a GFM table cell. */
const writeAttribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("|", "&#124;");

/** The offset of the `]` closing the label that opens at `start`, skipping escaped brackets. */
function labelEnd(markdown: string, start: number): number {
  for (let at = start + 1; at < markdown.length; at++) {
    if (markdown[at] === "\\") at++;
    else if (markdown[at] === "]") return at;
  }
  return -1;
}

type HtmlNode = DefaultTreeAdapterMap["childNode"];

/**
 * Where an HTML node's `value`, from `from` to `to`, is in `raw`, its source. Inside a blockquote or a list each source
 * line starts with markers its value lacks. Answers `undefined` when the two don't line up.
 */
function sourceSpan(raw: string, value: string, from: number, to: number): { start: number; end: number } | undefined {
  // On the block's first line, or without markers, they are the same, whatever the other lines are like.
  if (raw.slice(from, to) === value.slice(from, to)) return { start: from, end: to };
  const lines = value.split("\n");
  const rawLines = raw.split("\n");
  if (lines.length !== rawLines.length || !lines.every((line, index) => rawLines[index]!.endsWith(line))) return undefined;
  const inSource = (offset: number) => {
    const line = value.slice(0, offset).split("\n").length - 1;
    // Every line up to this one has its own markers ahead of it.
    return offset + rawLines.slice(0, line + 1).reduce((markers, rawLine, index) => markers + rawLine.length - lines[index]!.length, 0);
  };
  return { start: inSource(from), end: inSource(to) };
}

/** The attributes in `html` that hold URLs, quoted or not, with each one's span. */
function* urlAttributes(html: string): Generator<{ name: string; value: string; start: number; end: number }> {
  const elements = (nodes: readonly HtmlNode[]): HtmlNode[] =>
    nodes.flatMap((child) => ("childNodes" in child ? [child, ...elements(child.childNodes)] : [child]));
  for (const element of elements(parseFragment(html, { sourceCodeLocationInfo: true }).childNodes)) {
    if (!("tagName" in element) || !URL_ELEMENTS.has(element.tagName)) continue;
    for (const { name, value } of element.attrs) {
      const location = element.sourceCodeLocation?.attrs?.[name];
      if (URL_ATTRIBUTES.has(name) && location) yield { name, value, start: location.startOffset, end: location.endOffset };
    }
  }
}

/**
 * `markdown` with every path- and root-relative destination resolved against `from`, the URL it was written for, then
 * written by `format`. It reaches the same places from anywhere, so a copy can move into `llms-full.txt` without
 * recomputing a link. The Markdown parser finds link, image and definition destinations, and the HTML parser finds
 * URL attributes; only those source spans are rewritten. Absolute destinations stay as written.
 */
export function rebaseLinks(markdown: string, from: URL, format: (url: URL) => string): string {
  // A `|` is written `%7C`, the same URL, since a raw one would end a GFM table cell.
  const rebase = (url: string) => (isAbsolute(url) ? undefined : format(new URL(url, from)).replaceAll("|", "%7C"));
  const replacements: Replacement[] = [];
  visit(gfmParser.parse(markdown), (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      const url = rebase(node.url);
      if (url === undefined) return;
      const target = `${writeDestination(url)}${writeTitle(node.title)}`;
      if (node.type === "image") {
        if (markdown.startsWith("![", start)) replacements.push({ start, end, text: `![${escapeLabel(node.alt ?? "")}](${target})` });
      } else if (node.type === "definition") {
        const close = labelEnd(markdown, start);
        if (close > 0 && markdown[close + 1] === ":") replacements.push({ start, end, text: `${markdown.slice(start, close + 1)}: ${target}` });
      } else {
        // Only the part after the label changes, so its markup stays as written. Autolinks have no label.
        const close = node.children.at(-1)?.position?.end.offset ?? start + 1;
        if (markdown[start] === "[" && markdown[close] === "]" && markdown[close + 1] === "(") replacements.push({ start: close + 1, end, text: `(${target})` });
      }
    } else if (node.type === "html") {
      for (const { name, value, start: from, end: to } of urlAttributes(node.value)) {
        const span = sourceSpan(markdown.slice(start, end), node.value, from, to);
        if (!span) continue;
        const rebased = name === "srcset" ? mapSrcset(value, (url) => rebase(url) ?? url) : rebase(value);
        if (rebased !== undefined && rebased !== value) {
          replacements.push({ start: start + span.start, end: start + span.end, text: `${name}="${writeAttribute(rebased)}"` });
        }
      }
    }
  });
  let body = markdown;
  let limit = Infinity;
  for (const { start, end, text } of replacements.sort((left, right) => right.start - left.start)) {
    if (end > limit) continue;
    body = body.slice(0, start) + text + body.slice(end);
    limit = start;
  }
  return body;
}

/** A reference or footnote label at the start of its definition: `[doc]:` or `[^1]:`. */
const DEFINITION_LABEL = /^\[\^?(?:\\.|[^\\\]])+\]/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Where the `[label]` ending at `end` opens: its last `[` that no backslash escapes, since a label holds no other. */
function labelStart(markdown: string, end: number): number {
  for (let at = markdown.lastIndexOf("[", end - 1); at >= 0; at = markdown.lastIndexOf("[", at - 1)) {
    let backslashes = 0;
    while (markdown[at - 1 - backslashes] === "\\") backslashes++;
    if (backslashes % 2 === 0) return at;
  }
  return end;
}

/**
 * A copy that still means the same once joined with others into one document, as in `llms-full.txt`. Each reference
 * and footnote label gets the `scope` prefix, so a definition binds only the page that wrote it, and a fence the page
 * leaves open closes at its end instead of swallowing the next page.
 */
export function selfContained(markdown: string, scope: string): string {
  const tree = gfmParser.parse(markdown);
  const label = (identifier: string) => `${scope}:${identifier}`;
  const replacements: Replacement[] = [];
  visit(tree, (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === "linkReference" || node.type === "imageReference") {
      // Only the label after the text changes: `[text][doc]`, `[text][]`, and the shortcut `[doc]` all become `[text][scope:doc]`.
      const from = node.referenceType === "full" ? labelStart(markdown, end) : node.referenceType === "collapsed" ? end - 2 : end;
      replacements.push({ start: from, end, text: `[${label(node.identifier)}]` });
    } else if (node.type === "footnoteReference") {
      replacements.push({ start, end, text: `[^${label(node.identifier)}]` });
    } else if (node.type === "definition" || node.type === "footnoteDefinition") {
      const own = DEFINITION_LABEL.exec(markdown.slice(start))?.[0];
      if (own) replacements.push({ start, end: start + own.length, text: node.type === "definition" ? `[${label(node.identifier)}]` : `[^${label(node.identifier)}]` });
    }
  });
  let body = markdown;
  for (const { start, end, text } of replacements.sort((left, right) => right.start - left.start)) {
    body = body.slice(0, start) + text + body.slice(end);
  }

  // Only a fence at the top level runs on: the blank line before the next page ends any list or quote around one.
  const last = tree.children.at(-1);
  if (last?.type !== "code") return body;
  const lines = markdown.slice(last.position!.start.offset, last.position!.end.offset).split("\n");
  const fence = FENCE.exec(lines[0]!)?.[1];
  const closed = lines.length > 1 && new RegExp(`^ {0,3}\\${fence?.[0]}{${fence?.length},}\\s*$`).test(lines.at(-1)!);
  return fence === undefined || closed ? body : `${body.trimEnd()}\n${fence}\n`;
}
