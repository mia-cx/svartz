import type { ProcessedFile } from "@svartz/core";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { attachmentResolver, splitEmbedInner } from "./attachments";
import { extractRawLinks, findEmbeds } from "./link-spans";
import { isInSpans, replaceSpans, tagSpans } from "./spans";

const ASSET_TAGS = "a|audio|iframe|img|link|source|video";
const HTML_ASSET = /\b(?:href|src|poster|srcset)\s*=\s*(["'])(.*?)\1/gi;
const ROAM_MEDIA = /\{\{\[\[(?:audio|video|pdf)\]\]:\s*(?!\s)((?:(?!\{\{)[^}\r\n])+)\}\}/gi;
const markdown = unified().use(remarkParse);

/**
 * Source spans of comments the page doesn't render: Obsidian `%%…%%` and HTML `<!--…-->`, outside code.
 * In an executable `.svx` note, `%%` inside raw HTML is markup, as on the page (transform-ofm's protectCode).
 */
export function hiddenCommentSpans(source: string, executable = false): { start: number; end: number }[] {
  if (!source.includes("%%") && !source.includes("<!--")) return [];
  const code: { start: number; end: number }[] = [];
  const hidden: { start: number; end: number }[] = [];
  visit(markdown.parse(source), (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const raw = source.slice(start, end);
    if (node.type === "code" || node.type === "inlineCode") {
      code.push({ start, end });
    } else if (node.type === "html") {
      if (executable) code.push({ start, end });
      for (const comment of raw.matchAll(/<!--[\s\S]*?(?:-->|$)/g)) {
        hidden.push({ start: start + comment.index!, end: start + comment.index! + comment[0].length });
      }
    }
  });
  // Like the page renderer, `%%` opens and closes a comment anywhere outside code, image alt text included.
  const obsidianDelimiters = [...source.matchAll(/%%/g)]
    .map((marker) => marker.index!)
    .filter((offset) => !isInSpans(offset, code));
  for (let index = 0; index + 1 < obsidianDelimiters.length; index += 2) {
    hidden.push({ start: obsidianDelimiters[index]!, end: obsidianDelimiters[index + 1]! + 2 });
  }
  // One kind of comment can reach into the other, and they hide what both hold.
  const spans: { start: number; end: number }[] = [];
  for (const span of hidden.sort((left, right) => left.start - right.start)) {
    const last = spans.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else spans.push(span);
  }
  return spans;
}

/** Hide non-rendered comments without changing source offsets. */
export function maskHiddenComments(source: string, executable = false): string {
  return replaceSpans(source, hiddenCommentSpans(source, executable), (comment) => comment.replace(/[^\r\n]/g, " "));
}

/** The source with each hidden comment as an empty HTML one, on as many lines, so what follows it reads as on the page. */
export function emptyHiddenComments(source: string, executable = false): string {
  return replaceSpans(source, hiddenCommentSpans(source, executable), (comment) => `<!--${comment.replace(/[^\n]/g, "")}-->`);
}

/** Source spans for local Roam media outside code and HTML. */
export function roamMediaReferences(source: string): { start: number; end: number; target: string }[] {
  const references: { start: number; end: number; target: string }[] = [];
  visit(markdown.parse(maskHiddenComments(source)), "text", (node) => {
    const offset = node.position?.start.offset;
    if (offset === undefined) return;
    for (const match of node.value.matchAll(ROAM_MEDIA)) {
      const target = match[1]!;
      const start = offset + match.index! + match[0].indexOf(target);
      if (source.slice(start, start + target.length) !== target) continue;
      references.push({ start, end: start + target.length, target: target.trim() });
    }
  });
  return references;
}

/** URLs in definitions actually used by Markdown reference links or images. */
export function referenceDefinitionSpans(source: string): { start: number; end: number; target: string }[] {
  const tree = markdown.parse(maskHiddenComments(source));
  const used = new Set<string>();
  visit(tree, (node) => {
    if (node.type === "linkReference" || node.type === "imageReference") {
      used.add(node.identifier.toLowerCase());
    }
  });
  const references: { start: number; end: number; target: string }[] = [];
  visit(tree, "definition", (node) => {
    if (!used.has(node.identifier.toLowerCase())) return;
    const offset = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (offset === undefined || end === undefined) return;
    const raw = source.slice(offset, end);
    // A destination may start on the next line, after that line's blockquote markers.
    const match = /^ {0,3}\[[^\]]+\]:[ \t]*(?:\r?\n(?:[ \t]*>)*[ \t]*)?(?:<([^>]+)>|(\S+))/.exec(raw);
    if (!match) return;
    const target = match[1] ?? match[2];
    if (!target) return;
    const start = offset + match[0].lastIndexOf(target);
    references.push({ start, end: start + target.length, target });
  });
  return references;
}

/** URL attributes on media and link tags in one HTML node, offset from the node's start; `srcset` yields each candidate. */
export function htmlAssetSpans(html: string): { start: number; end: number; target: string }[] {
  const spans: { start: number; end: number; target: string }[] = [];
  for (const tag of tagSpans(html, ASSET_TAGS)) {
    for (const match of html.slice(tag.start, tag.end).matchAll(HTML_ASSET)) {
      const value = match[2]!;
      // The match ends with the value and its closing quote.
      const valueStart = tag.start + match.index! + match[0].length - value.length - 1;
      if (!/^srcset/i.test(match[0])) {
        spans.push({ start: valueStart, end: valueStart + value.length, target: value });
        continue;
      }
      // `a.png 1x, b.png 2x`: each URL starts the value or follows a comma.
      for (const candidate of value.matchAll(/(?:^|,)\s*([^\s,]+)/g)) {
        const start = valueStart + candidate.index! + candidate[0].length - candidate[1]!.length;
        spans.push({ start, end: start + candidate[1]!.length, target: candidate[1]! });
      }
    }
  }
  return spans;
}

/** Resolve an attachment using its note-relative path, vault path, or unique basename (see {@link attachmentResolver}). */
export function createAssetResolver(assets: readonly ProcessedFile[]) {
  const resolve = attachmentResolver(assets.map((file) => file.path));
  return (note: ProcessedFile, raw: string): string | undefined => resolve(note.path, raw);
}

/** Collect vault attachments that notes show or link to, as their pages read links and embeds: never in code or comments. */
export function referencedAssets(
  notes: readonly ProcessedFile[],
  assets: readonly ProcessedFile[],
  roamMedia = false,
): Set<string> {
  const resolveAsset = createAssetResolver(assets);
  const selected = new Set<string>();
  for (const note of notes) {
    const resolve = (raw: string) => {
      const path = resolveAsset(note, raw);
      if (path) selected.add(path);
    };

    if (!note.protection) {
      const image = ["socialImage", "image", "cover"]
        .map((field) => note.frontmatter?.[field])
        .find((value): value is string => typeof value === "string" && value.trim().length > 0);
      if (image) resolve(image.trim());
    }

    if (roamMedia) {
      for (const reference of roamMediaReferences(note.content)) resolve(reference.target);
    }

    for (const reference of referenceDefinitionSpans(note.content)) resolve(reference.target);

    const visible = maskHiddenComments(note.content);
    for (const { target } of extractRawLinks(visible, roamMedia)) resolve(target);
    for (const { inner } of findEmbeds(visible)) resolve(splitEmbedInner(inner).target);
    visit(markdown.parse(visible), (node) => {
      if (node.type === "link" || node.type === "image") {
        resolve(node.url);
      } else if (node.type === "html") {
        for (const span of htmlAssetSpans(node.value)) resolve(span.target);
      }
    });
  }
  return selected;
}
