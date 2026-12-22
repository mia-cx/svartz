/**
 * Obsidian Flavored Markdown text transforms: comments, highlights, callout markers and inline tags, for
 * `core:transform-ofm` and the editor preview. Browser-safe.
 */

// pathe, not node:path: the editor preview runs this in the browser.
import { tagAddress } from "./slug";
import { relative as relativePath } from "pathe";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";

const HTML_COMMENT_REGEX = /<!--[\s\S]*?-->/g;
const OBSIDIAN_COMMENT_REGEX = /%%([\s\S]*?)%%/g;
const PROTECTED_SEGMENT_PREFIX = "__SVARTZ_PROTECTED_SEGMENT_";
const INLINE_TAG = /(^|\s)#([-_\p{L}\p{M}\p{Extended_Pictographic}\d]+(?:\/[-_\p{L}\p{M}\p{Extended_Pictographic}\d]+)*)/gu;
const markdownParser = unified().use(remarkParse);

interface SegmentStore {
  readonly prefix: string;
  readonly segments: string[];
}

function createSegmentStore(markdown: string): SegmentStore {
  let prefix = PROTECTED_SEGMENT_PREFIX;
  while (markdown.includes(prefix)) prefix = `_${prefix}`;
  return { prefix, segments: [] };
}

function protectSegment(store: SegmentStore, segment: string): string {
  const placeholder = `${store.prefix}${store.segments.length}__`;
  store.segments.push(segment);
  return placeholder;
}

function protectCode(markdown: string, store: SegmentStore, executable: boolean): string {
  const spans: { start: number; end: number }[] = [];
  visit(markdownParser.parse(markdown), (node) => {
    if (node.type !== "code" && node.type !== "inlineCode" && !(executable && node.type === "html")) return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) spans.push({ start, end });
  });
  let protectedMarkdown = markdown;
  for (const { start, end } of spans.sort((left, right) => right.start - left.start)) {
    protectedMarkdown = protectedMarkdown.slice(0, start) +
      protectSegment(store, markdown.slice(start, end)) +
      protectedMarkdown.slice(end);
  }
  return protectedMarkdown;
}

function restoreSegments(markdown: string, store: SegmentStore): string {
  let restored = markdown;
  for (let index = store.segments.length - 1; index >= 0; index--) {
    restored = restored.replaceAll(`${store.prefix}${index}__`, () => store.segments[index]!);
  }
  return restored;
}

function normalizeComments(markdown: string): string {
  return markdown.replace(
    OBSIDIAN_COMMENT_REGEX,
    (_match, commentBody: string) => `<!--${commentBody}-->`,
  );
}

function protectHtmlComments(markdown: string, store: SegmentStore): string {
  return markdown.replace(HTML_COMMENT_REGEX, (comment) => protectSegment(store, comment));
}

function titleCaseCalloutType(type: string): string {
  return type
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function normalizeCalloutType(type: string): string {
  return type.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
}

const ISO_DATE = String.raw`\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?`;
/** A list item that starts with an ISO date or a range of two, then what separates it from the item's text. */
const DATED_ITEM = new RegExp(
  String.raw`^((?:[ \t]*>)+[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)(${ISO_DATE})(?:( ?[–—] ?| - )(${ISO_DATE}))?(?=[\s:–—]|$)([ \t]*[:–—]|[ \t]+-(?=\s))?`,
);

const quoteDepth = (line: string) => /^(?:[ \t]*>)*/.exec(line)![0].replace(/[^>]/g, "").length;

/** Mark up a timeline item's date, so a theme can set it apart from the text; elsewhere it reads as written. */
function markDate(line: string): string {
  return line.replace(DATED_ITEM, (_match, marker: string, start: string, dash = "", end?: string, separator?: string) => {
    const time = (date: string) => `<time datetime="${date}">${date}</time>`;
    const dates = `<span class="callout-date">${time(start)}${end ? dash + time(end) : ""}</span>`;
    return `${marker}${dates}${separator ? `<span class="callout-date-separator">${separator}</span>` : ""}`;
  });
}

function transformCallouts(markdown: string): string {
  /** The quote depths of the `timeline` callouts the line is in, the innermost last. */
  const timelines: number[] = [];
  return markdown
    .split("\n")
    .map((line) => {
      const depth = quoteDepth(line);
      while (depth < (timelines.at(-1) ?? 0)) timelines.pop();
      const match = /^([ \t]*(?:>[ \t]*)+)\[!([^\]\s]+)\]([+-])?\s*(.*)\r?$/.exec(line);
      if (!match) return depth === timelines.at(-1) ? markDate(line) : line;

      const [, quotePrefix = "> ", rawType = "note", fold, customTitle] = match;
      const type = normalizeCalloutType(rawType);
      if (type === "timeline") timelines.push(depth);
      const title = customTitle || titleCaseCalloutType(rawType);
      const foldState = fold === "+" ? "open" : fold === "-" ? "closed" : undefined;
      const foldAttribute = foldState ? ` data-callout-fold="${foldState}"` : "";

      // The type's name stands in for a title, which the marker says: an author may write the same words.
      const untitledAttribute = customTitle ? "" : ' data-callout-untitled="true"';

      return `${quotePrefix}<span class="callout-marker" data-callout="${type}"${foldAttribute}${untitledAttribute} aria-hidden="true"></span> **${title}**\n${quotePrefix.trimEnd()}`;
    })
    .join("\n");
}

function transformHighlights(markdown: string): string {
  return markdown.replace(/==([^=\n]+)==/g, "<mark>$1</mark>");
}

function sanitizeMarkdownForSvelte(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (/^#{1,6}\s*$/.test(trimmed)) return "";

      return line
        .replace(/<%/g, "&lt;%")
        .replace(/%>/g, "%&gt;")
        .replace(/<(?:@[!&]?\d+|#\d+|a?:[a-z0-9_]+:\d+|t:\d+(?::[a-z])?)>/gi, (match) =>
          match.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
        )
        .replace(/<<(?=\s)/g, "&lt;&lt;")
        .replace(/<(?=[^A-Za-z!/])/g, "&lt;")
        .replace(/&lt;([^<>\n]*)>/g, "&lt;$1&gt;");
    })
    .join("\n");
}

const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

/**
 * Link tags in parsed prose while leaving code, HTML, and authored links alone. A tag whose page gives way to a note
 * among the `hidden` slugs stays text.
 */
export function transformInlineTags(markdown: string, sourceSlug: string, tagsRoute: string, hidden = NOTHING_HIDDEN): { content: string; tags: string[] } {
  const tags = new Set<string>();
  const replacements: { start: number; end: number; html: string }[] = [];
  const htmlLinks = [...markdown.matchAll(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi)]
    .map((match) => ({ start: match.index!, end: match.index! + match[0].length }));
  visit(markdownParser.parse(markdown), (node) => {
    if (node.type === "link" || node.type === "linkReference") return SKIP;
    if (node.type !== "text") return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    for (const match of markdown.slice(start, end).matchAll(INLINE_TAG)) {
      const rawTag = match[2]!;
      if (/^[\d/]+$/.test(rawTag)) continue;
      const tag = tagAddress(rawTag);
      const target = `/${tagsRoute.replace(/^\/+|\/+$/g, "")}/${tag}/`;
      const from = sourceSlug === "index" ? "/" : `/${sourceSlug}/`;
      const relative = relativePath(from, target);
      const href = relative === "" ? "./" : relative.endsWith("/") ? relative : `${relative}/`;
      const offset = start + match.index! + match[1]!.length;
      if (htmlLinks.some((link) => link.start <= offset && offset < link.end)) continue;
      tags.add(rawTag.toLowerCase());
      if (hidden.has(target.slice(1, -1))) continue;
      replacements.push({ start: offset, end: offset + rawTag.length + 1,
        html: `<a class="tag-link" href="${href}">#${rawTag}</a>` });
    }
  });
  let content = markdown;
  for (const replacement of replacements.reverse()) {
    content = content.slice(0, replacement.start) + replacement.html + content.slice(replacement.end);
  }
  return { content, tags: [...tags] };
}

/** Comments, highlights, callout markers, inline tags, and Svelte-safe escaping for one Markdown body. */
export function transformMarkdown(markdown: string, sourceSlug: string, tagsRoute: string, executable: boolean, hidden = NOTHING_HIDDEN): { content: string; tags: string[] } {
  const store = createSegmentStore(markdown);
  const protectedCode = protectCode(markdown, store, executable);
  const normalizedComments = normalizeComments(protectedCode);
  const protectedComments = protectHtmlComments(normalizedComments, store);
  const transformed = sanitizeMarkdownForSvelte(
    transformCallouts(transformHighlights(protectedComments)),
  );
  const tagged = transformInlineTags(transformed, sourceSlug, tagsRoute, hidden);
  return { content: restoreSegments(tagged.content, store), tags: tagged.tags };
}
