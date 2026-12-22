/** Optional ox-hugo source normalization before Svartz parses links and frontmatter. */
import { definePlugin } from "@svartz/core";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { frontmatterBlock } from "./internal/parse";
import { isInSpans, markedSpans, type Span } from "./internal/spans";

export interface OxHugoOptions {
  wikilinks: boolean;
  removePredefinedAnchor: boolean;
  removeHugoShortcode: boolean;
  replaceFigureWithMdImg: boolean;
  replaceOrgLatex: boolean;
}

const defaults: OxHugoOptions = {
  wikilinks: true, removePredefinedAnchor: true, removeHugoShortcode: true,
  replaceFigureWithMdImg: true, replaceOrgLatex: true,
};
const markdownParser = unified().use(remarkParse);

const EQUATIONS = [["\\begin{equation}", "\\end{equation}"], ["\\[", "\\]"]] as const;

/** `source` with each match of `pattern` replaced, or each of the spans given instead, where it doesn't start in code. */
function replaceOutsideCode(source: string, pattern: RegExp | readonly Span[], replacement: (...captures: string[]) => string): string {
  const codeRanges: Span[] = [];
  visit(markdownParser.parse(source), (node) => {
    if (node.type !== "code" && node.type !== "inlineCode") return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) codeRanges.push({ start, end });
  });
  const found = pattern instanceof RegExp
    ? [...source.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length, captures: [...match] }))
    : pattern.map(({ start, end }) => ({ start, end, captures: [source.slice(start, end)] }));
  let result = source;
  for (const { start, end, captures } of found.filter((match) => !isInSpans(match.start, codeRanges)).reverse()) {
    result = result.slice(0, start) + replacement(...captures) + result.slice(end);
  }
  return result;
}

function normalizeBody(source: string, options: OxHugoOptions): string {
  let body = source;
  if (options.wikilinks) {
    body = replaceOutsideCode(body, /\[([^[\]]+)\]\(\{\{<\s*relref\s+"([^"]+)"\s*>\}\}\)/g,
      (_match, label, target) => `[${label}](${target})`);
  }
  if (options.removePredefinedAnchor) {
    body = replaceOutsideCode(body, /^(#{1,6}\s+.+?)(?<!\s)\s+\{#[^{}]+\}\s*$/gm,
      (_match, heading) => heading);
  }
  if (options.removeHugoShortcode) {
    body = replaceOutsideCode(body, /\{\{[<%]([^{}]+)[>%]\}\}/g,
      (_match, content) => content.trim());
  }
  if (options.replaceFigureWithMdImg) {
    body = replaceOutsideCode(body, /<figure\s+src="([^"]+)"\s*(?:\/\s*)?>/gi,
      (_match, source) => `![](${source})`);
  }
  if (options.replaceOrgLatex) {
    body = replaceOutsideCode(body, markedSpans(body, ...EQUATIONS), (raw) => {
      const [open, close] = EQUATIONS.find(([mark]) => raw.startsWith(mark))!;
      return `$$${raw.slice(open.length, -close.length).replaceAll("\\_", "_")}$$`;
    });
    body = replaceOutsideCode(body, /\\\(((?:(?!\\\().)+?)\\\)/g,
      (_match, equation) => `$${equation.replaceAll("\\_", "_")}$`);
  }
  return body;
}

/** Normalize ox-hugo syntax before the required frontmatter and link parser. */
export const oxHugoFlavoredMarkdown = (userOptions: Partial<OxHugoOptions> = {}) => {
  const options: OxHugoOptions = { ...defaults, ...userOptions };
  return definePlugin(() => ({
    id: "core:oxhugo-flavored-markdown",
    options,
    parseFrontmatter: {
      run(ctx) {
        for (const file of ctx.files) {
          // Ox-hugo exports Markdown. Never rewrite executable Svelte source.
          if (!file.extension || ![".md", ".mdx"].includes(file.extension)) continue;
          const header = frontmatterBlock(file.content)?.block ?? "";
          file.content = header + normalizeBody(file.content.slice(header.length), options);
        }
      },
      options: { fatal: true, enforce: "pre" },
    },
  }))();
};
