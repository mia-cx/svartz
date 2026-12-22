/**
 * Markdown copies of published pages for LLM agents. Each copy starts from the
 * author's source, so math stays TeX and callouts stay callouts. Anything the
 * page hides stays out: Obsidian and HTML comments, and `.svx` script and style.
 */
import matter from "gray-matter";
import { posix } from "node:path";
import type { ProcessedFile, RawLink } from "@svartz/core";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { hiddenCommentSpans, htmlAssetSpans, maskHiddenComments, referenceDefinitionSpans } from "./asset-references";
import { parseMediaReference, type MediaReference } from "../media";
import { writtenId } from "./footnotes";
import remarkGfm from "./gfm";
import { escapeOutsideCode, findHtmlNoteLinks, findProseEmbeds, htmlAddress, linkDestination } from "./link-spans";
import { findLinkSpans } from "./parse";
import { mapSrcset } from "./srcset";
import { IMAGE_EXTENSIONS, splitEmbedInner, urlSuffix } from "./attachments";
import { elementSpans, replaceSpans } from "./spans";
import type { NoteLink } from "./resolve";

const markdownParser = unified().use(remarkParse);
// `![[photo.png|300]]` sizes an image; it is not alt text.
const IMAGE_SIZE = /^\d+(?:x\d+)?$/;
const NOTE_FILE = /\.(?:md|mdx|svx)$/i;

export interface AgentMarkdownLinks {
  /**
   * URL for a resolved note link: its Markdown copy, or its page when it has none, with the id of the heading it names.
   * Undefined hides the link. A wikilink without a target names this note.
   */
  note(target: { target: string; section?: string; type: NoteLink["type"] }): string | undefined;
  /** What to show for a wikilink, as Markdown. */
  label(link: RawLink): string;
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

const escapeLabel = (label: string): string => escapeOutsideCode(label, /[[\]]/g, (bracket) => `\\${bracket}`);

/** An attachment keeps its authored `?query#fragment` verbatim, such as `manual.pdf#page=3`. Only note sections are heading slugs. */
const assetUrl = (links: AgentMarkdownLinks, target: string): string | undefined => {
  const url = links.asset(target);
  return url && `${url}${urlSuffix(target)}`;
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
  return links.note({ target: path, section: section || undefined, type: "markdown" });
}

/** `source` with each replacement made, in one pass, so thousands of links in a long page stay quick. */
function applyReplacements(source: string, replacements: readonly Replacement[]): string {
  const parts: string[] = [];
  let limit = source.length;
  for (const { start, end, text } of [...replacements].sort((left, right) => right.start - left.start)) {
    // A link wrapping an already rewritten image keeps its authored URL rather than clobber the image.
    if (end > limit) continue;
    parts.push(source.slice(end, limit), text);
    limit = start;
  }
  return [...parts, source.slice(0, limit)].reverse().join("");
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
      const rewritten = node.value.includes("media:")
        ? attributeReplacements(raw, node.value, start, (url, name) => {
          const media = parseMediaReference(url);
          return media ? links.media(media.name) : name === "srcset" ? assetUrl(links, url) : undefined;
        })
        : [];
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
  });
  for (const { start, end, inner } of findProseEmbeds(source)) {
    const { target, section, alias } = splitEmbedInner(inner);
    const label = alias && !IMAGE_SIZE.test(alias) ? alias : undefined;
    const asset = assetUrl(links, section ? `${target}#${section}` : target);
    const text = asset
      ? IMAGE_EXTENSIONS.has(posix.extname(target).toLowerCase())
        ? `![${escapeLabel(label ?? "")}](${asset})`
        : `[${escapeLabel(label ?? posix.basename(target))}](${asset})`
      : noteLink(links.note({ target, section, type: "wikilink" }), label ?? target);
    replacements.push({ start, end, text });
  }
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
  const shown = executable ? replaceSpans(source, elementSpans(source, "script|style"), () => "") : source;
  const visible = maskHiddenComments(shown, executable);
  const replacements: Replacement[] = [
    // Comments go entirely, so text after one stays where it was instead of behind a run of spaces.
    ...hiddenCommentSpans(shown, executable).map(({ start, end }) => ({ start, end, text: "" })),
    ...findLinkSpans(visible).flatMap((link): Replacement[] => {
      const label = link.type === "wikilink" ? links.label(link) : link.label ?? link.target;
      const asset = assetUrl(links, link.section ? `${link.target}#${link.section}` : link.target);
      const url = asset ?? links.note(link);
      // A Markdown link swaps only its destination, keeping its label markup and title.
      if (link.destination && url) return [{ ...link.destination, text: url }];
      // A Markdown link to another path, such as a host route, stays as authored. One to a note that
      // isn't public becomes its label, like a wikilink, rather than a link to a file that isn't published.
      if (link.destination && !NOTE_FILE.test(link.target)) return [];
      // An unresolved wikilink becomes its label, as on the page.
      return [{ start: link.start, end: link.end, text: noteLink(url, label) }];
    }),
    ...findHtmlNoteLinks(visible).flatMap(({ start, end, target, section }): Replacement[] => {
      const url = links.note({ target, section, type: "html" });
      return url ? [{ start, end, text: htmlAddress(url) }] : [];
    }),
    ...referenceDefinitionSpans(visible).flatMap(({ start, end, target }): Replacement[] => {
      const url = definitionUrl(target, links);
      return url ? [{ start, end, text: url }] : [];
    }),
    ...embedReplacements(visible, links),
  ];
  return tidyOutsideCode(applyReplacements(visible, replacements));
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
/**
 * An attribute's value on one line. A raw `|` would end a GFM table cell, and a raw line break would need the markers
 * of the quote or list it's in.
 */
const writeAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("|", "&#124;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;");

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
 * Turns an offset in an HTML node's `value` into one in `raw`, its source. Inside a blockquote or a list each source
 * line starts with markers its value lacks. Answers `undefined` when the two don't line up.
 */
function sourceOffsets(raw: string, value: string): ((offset: number) => number) | undefined {
  if (raw === value) return (offset) => offset;
  const rawLines = raw.split("\n");
  const valueLines = value.split("\n");
  if (rawLines.length !== valueLines.length) return undefined;
  /** Where each line starts in `value`, and how far the markers up to its text move it. */
  const lines: { start: number; markers: number }[] = [];
  let start = 0;
  let markers = 0;
  for (const [index, line] of valueLines.entries()) {
    const rawLine = rawLines[index]!;
    // Each line ends alike, but Markdown can turn a tab before its text into spaces.
    if (!rawLine.endsWith(line.trimStart())) return undefined;
    markers += rawLine.length - line.length;
    lines.push({ start, markers });
    start += line.length + 1;
  }
  return (offset) => {
    // The last line that starts at or before `offset`.
    let low = 0;
    let high = lines.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (lines[middle]!.start <= offset) low = middle;
      else high = middle;
    }
    return offset + lines[low]!.markers;
  };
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
 * The URL attributes of an HTML node that `rewrite` changes, as replacements in its source `raw`, which starts at
 * `start`. `rewrite` gets each URL, one per image in a `srcset`, and answers `undefined` to keep it.
 */
function attributeReplacements(raw: string, html: string, start: number, rewrite: (url: string, name: string) => string | undefined): Replacement[] {
  const changed = [...urlAttributes(html)].flatMap(({ name, value, start, end }): Replacement[] => {
    let rewritten = false;
    const write = (url: string) => {
      const next = rewrite(url, name) ?? url;
      rewritten ||= next !== url;
      return next;
    };
    const text = name === "srcset" ? mapSrcset(value, write) : write(value);
    return rewritten ? [{ start, end, text: `${name}="${writeAttribute(text)}"` }] : [];
  });
  // Lining a large table up with its source takes a pass over all of it, so once is enough.
  const inSource = changed.length > 0 ? sourceOffsets(raw, html) : undefined;
  return inSource ? changed.map(({ start: from, end: to, text }) => ({ start: start + inSource(from), end: start + inSource(to), text })) : [];
}

/**
 * `markdown` with every path- and root-relative destination resolved against `from`, the URL it was written for, then
 * written by `format`. It reaches the same places from anywhere, so a copy can move into `llms-full.txt` without
 * recomputing a link. The Markdown parser finds link, image and definition destinations, and the HTML parser finds
 * URL attributes; only those source spans are rewritten. Absolute destinations stay as written.
 */
export function rebaseLinks(markdown: string, from: URL, format: (url: URL) => string): string {
  // A `|` is written `%7C`, the same URL, since a raw one would end a GFM table cell.
  const rebase = (url: string) => {
    if (isAbsolute(url)) return undefined;
    let target: URL;
    try {
      target = new URL(url, from);
    } catch {
      // Not an address, such as `/\`, which stays as written.
      return undefined;
    }
    return format(target).replaceAll("|", "%7C");
  };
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
      for (const replacement of attributeReplacements(markdown.slice(start, end), node.value, start, rebase)) replacements.push(replacement);
    }
  });
  return applyReplacements(markdown, replacements);
}

/** A reference or footnote label at the start of its definition: `[doc]:` or `[^1]:`. */
const DEFINITION_LABEL = /^\[\^?(?:\\.|[^\\\]])+\]/;
/** A footnote's mark that the parser left as text. */
const LOOSE_MARK = /(?<!\\)\[\^[^[\]\s]+\]/g;
/** A link to a footnote in raw HTML, as in an imported table with merged cells. */
const HTML_MARK = /\shref=["']#user-content-fn-([^"'\s>]+)/g;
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
 * and footnote label gets the `scope` prefix, so a definition binds only the page that wrote it, a footnote's mark
 * without a footnote stays text, and a fence the page leaves open closes at its end instead of swallowing the next page.
 */
export function selfContained(markdown: string, scope: string): string {
  const tree = gfmParser.parse(markdown);
  const label = (identifier: string) => `${scope}:${identifier}`;
  const footnotes = new Set<string>();
  visit(tree, "footnoteDefinition", ({ identifier }) => void footnotes.add(identifier));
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
    } else if (node.type === "html") {
      for (const { index, 0: before, 1: identifier } of markdown.slice(start, end).matchAll(HTML_MARK)) {
        const at = start + index + before.length - identifier!.length;
        if (footnotes.has(writtenId(identifier!))) replacements.push({ start: at, end: at, text: label("") });
      }
    } else if (node.type === "text") {
      for (const { index } of markdown.slice(start, end).matchAll(LOOSE_MARK)) replacements.push({ start: start + index, end: start + index, text: "\\" });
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
