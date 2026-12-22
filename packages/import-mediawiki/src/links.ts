/** Links in a finished note, in its Markdown and in the HTML in it. */
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";

/** Stands where a text spelled out an address that had to go. */
export const LEFT_OUT = "address left out";

const parser = unified().use(remarkParse).use(remarkGfm);

/** Changes where links lead. Code and text that only look like a link stay as they are. */
export function replaceLinks(markdown: string, replacement: (url: string) => string | undefined): string {
  const found: { start: number; end: number; url: string }[] = [];
  visit(parser.parse(markdown), (node) => {
    // An address that only its text makes a link has no position.
    if ((node.type !== "link" && node.type !== "html") || !node.position) return;
    const [start, end] = [node.position.start.offset!, node.position.end.offset!];
    if (node.type === "link") {
      const at = markdown.lastIndexOf(`](${node.url}`, end - 1);
      if (at >= start) found.push({ start: at + 2, end: at + 2 + node.url.length, url: node.url });
      return;
    }
    for (const { index, 1: before = "", 2: url = "" } of markdown.slice(start, end).matchAll(/(<a\b[^>]*?\shref=")([^"]*)"/g)) {
      found.push({ start: start + index + before.length, end: start + index + before.length + url.length, url });
    }
  });
  return found.sort((a, b) => b.start - a.start).reduce((result, { start, end, url }) =>
    result.slice(0, start) + (replacement(url) ?? url) + result.slice(end), markdown);
}

const LINK_ATTRIBUTE = /\s(?:href|src)="([^"]*)"/gi;
const ADDRESS = /<?(?:[a-z][a-z0-9+.-]*:)?\/\/[^\s"<>[\]`]+>?/gi;
const plain = (written: string) => written.replace(/\\(?=[!-/:-@[-`{-~])/g, "").replace(/&(?:amp|#x26|#38);/gi, "&");

/** Splits what comes after an address from it: the end of a sentence, or a bracket that was opened before it. */
function addressEnd(text: string): number {
  let depth = 0, end = 0;
  for (; end < text.length; end++) {
    if (text[end] === "\\") end++;
    else if (text[end] === "(") depth++;
    else if (text[end] === ")" && --depth < 0) break;
  }
  return text.slice(0, end).replace(/[.,;:!?*_~'\\]+$/, "").length;
}

/** Drops every address that `refuses` turns away, in links, HTML, code and prose. A link's label stays. */
export function dropAddresses(markdown: string, refuses: (url: string) => boolean): string {
  /** Those that a text spells out. */
  const spelledOut = (text: string): string => text.replace(ADDRESS, (found) => {
    const own = found.replace(/^<|>$/g, "");
    const end = addressEnd(own);
    const rest = spelledOut(own.slice(end));
    return refuses(plain(own.slice(0, end))) ? LEFT_OUT + rest : found.slice(0, found.indexOf(own) + end) + rest + (found.endsWith(">") ? ">" : "");
  });
  /** Links and images from the innermost out, one at a time, since each moves the ones after it. */
  const withoutLinks = (text: string): string => {
    let without: string | undefined;
    visit(parser.parse(text), (node) => {
      if ((node.type !== "link" && node.type !== "image") || !node.position || !refuses(node.url)) return;
      const [start, end] = [node.position.start.offset!, node.position.end.offset!];
      const label = node.type === "image" ? text.slice(start + 2, text.lastIndexOf("](", end - 1))
        : node.children.length === 0 ? "" : text.slice(node.children[0]!.position!.start.offset, node.children.at(-1)!.position!.end.offset);
      without = text.slice(0, start) + spelledOut(label) + text.slice(end);
    });
    return without === undefined ? text : withoutLinks(without);
  };
  return spelledOut(withoutLinks(markdown).replace(LINK_ATTRIBUTE, (found, url: string) => (refuses(plain(url)) ? "" : found)));
}
