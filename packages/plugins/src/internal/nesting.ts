/** Pages whose parts are nested so deeply that a step of the build would run out of stack on them, and stop every page. */
import type { RootContent } from "hast";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import { emptyHiddenComments } from "./asset-references";
import remarkGfm from "./gfm";
import { markdownProcessor } from "./markdown-processor";
import { frontmatterBlock } from "./parse";

/** The most levels a page's HTML may have: far above any real page, and below what Svelte's compiler can take. */
export const DEEPEST = 100;

const processor = markdownProcessor([remarkGfm, remarkMath], [[rehypeKatex, { throwOnError: false }]]);

const isOutOfStack = (error: unknown): boolean => error instanceof RangeError && /call stack/i.test(error.message);

/**
 * Whether the page that `body`, Markdown without properties, becomes has more levels than the build can take. Not for
 * an `.svx` note: its components close themselves, and as HTML each would hold the next.
 */
export function nestsTooDeeply(body: string): boolean {
  // Each level takes a character, but a formula makes several of one.
  if (body.length < DEEPEST && !body.includes("$")) return false;
  try {
    let level: RootContent[] = processor.runSync(processor.parse(emptyHiddenComments(body))).children;
    for (let depth = 0; level.length > 0; depth++) {
      if (depth > DEEPEST) return true;
      level = level.flatMap((node) => ("children" in node ? node.children : []));
    }
    return false;
  } catch (error) {
    // Anything else is for the step that meets it to report.
    return isOutOfStack(error);
  }
}

/** The `ctx.meta` key for the paths of the pages that are nested too deeply, a `Set`. */
export const TOO_DEEP = "svartz:tooDeep";

/** {@link nestsTooDeeply} for a file as it is written, properties included. */
export const fileNestsTooDeeply = (content: string): boolean => nestsTooDeeply(content.slice(frontmatterBlock(content)?.block.length ?? 0));

/** What is left of such a page: its properties. When those have no end, all of it, for the error that says so. */
export const propertiesOnly = (markdown: string): string => frontmatterBlock(markdown)?.block ?? (/^(?:---|\+\+\+)\s*\n/.test(markdown) ? markdown : "");

/** A version of a page that the build leaves out for how deeply it is nested. */
export class NestingError extends Error {
  constructor() {
    super("it is nested too deeply");
    this.name = "NestingError";
  }
}
