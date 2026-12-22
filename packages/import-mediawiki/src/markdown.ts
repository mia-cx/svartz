/** Writes a converted tree as Markdown that means the same to Svartz and Obsidian as the text meant on the wiki. */
import type { ElementContent, Root } from "hast";
import type { Image, Link, Literal, RootContent } from "mdast";
import { defaultHandlers, type Handle, type Unsafe } from "mdast-util-to-markdown";
import rehypeRemark from "rehype-remark";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

/** Elements the converter leaves in the tree for the writer. */
export const INLINE_SOURCE = "svartz-inline";
export const BLOCK_SOURCE = "svartz-block";
export const FOOTNOTE = "svartz-footnote";

/**
 * Markdown or HTML inside a line, written as it is. It borrows a node type the libraries know belongs in a line and
 * nothing here uses otherwise; as text, they would join it with the prose around it.
 */
interface InlineSource extends Literal {
  type: "textDirective";
}

declare module "mdast" {
  interface PhrasingContentMap {
    inlineSource: InlineSource;
  }
  interface RootContentMap {
    inlineSource: InlineSource;
  }
}

/**
 * Prose that Svartz would read as Obsidian syntax: `#tag`, `==highlight==`, `%%comment%%` and `$math$`. A `#` before
 * nothing but digits, as in "Matsue #8", makes no tag and stays as it is.
 */
const OBSIDIAN_SYNTAX: Unsafe[] = [
  { character: "#", after: "\\d*[^\\s\\d!-,.:-@[-^`{-~]" },
  { character: "=", after: "=" },
  { character: "=", before: "=" },
  { character: "%", after: "%" },
  { character: "%", before: "%" },
  { character: "$" },
].map((pattern) => ({
  ...pattern, inConstruct: "phrasing", notInConstruct: ["autolink", "destinationLiteral", "destinationRaw"],
}));

/** The library escapes every `&` in an address; one that starts no character reference can stay as people read it. */
const readableAddress = (write: Handle & { peek?: Handle }): Handle =>
  Object.assign<Handle, { peek?: Handle }>((node: Link | Image, parent, state, info) => {
    if (/&#?\w+;/.test(JSON.stringify(node))) return write(node, parent, state, info);
    const { unsafe } = state;
    state.unsafe = unsafe.filter(({ character }) => character !== "&");
    try {
      return write(node, parent, state, info);
    } finally {
      state.unsafe = unsafe;
    }
  }, { peek: write.peek });

const writeSource: Handle = (node: InlineSource, _parent, state) =>
  (state.stack.includes("tableCell") ? node.value.replaceAll("|", "\\|") : node.value);

const valueOf = (node: { properties: { value?: unknown } }) => String(node.properties.value);

const toMarkdownTree = unified().use(rehypeRemark, {
  document: true,
  handlers: {
    [INLINE_SOURCE]: (_state, node) => ({ type: "textDirective", value: valueOf(node) }),
    [BLOCK_SOURCE]: (_state, node) => ({ type: "html", value: valueOf(node) }),
    [FOOTNOTE]: (_state, node) => ({ type: "footnoteReference", identifier: valueOf(node), label: valueOf(node) }),
  },
});

const writer = unified()
  .use(remarkGfm, { tablePipeAlign: false })
  .use(remarkStringify, {
    bullet: "-", rule: "-", unsafe: OBSIDIAN_SYNTAX,
    handlers: {
      textDirective: writeSource,
      link: readableAddress(defaultHandlers.link),
      image: readableAddress(defaultHandlers.image),
    },
  });

/** A footnote's label and what it says. */
export type FootnoteText = readonly [label: string, children: ElementContent[]];

export function writeMarkdown(children: ElementContent[], footnotes: readonly FootnoteText[]): string {
  const convert = (nodes: ElementContent[]) => toMarkdownTree.runSync({ type: "root", children: nodes } satisfies Root);
  return writer.stringify({
    type: "root",
    children: [
      ...convert(children).children,
      ...footnotes.map(([label, note]): RootContent => ({
        type: "footnoteDefinition", identifier: label, label,
        children: convert(note).children.filter((node) => node.type !== "footnoteDefinition") as never,
      })),
    ],
  });
}
