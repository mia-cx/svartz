/** The numbers of a page's footnotes when it embeds notes that have footnotes too. */
import type { Element, Root } from "hast";
import { toString } from "hast-util-to-string";
import { visit } from "unist-util-visit";

/** What an embedded note's reference and footnote labels start with. `embed` counts the page's embeds. */
export const embedScope = (embed: number): string => `embed-${embed}`;
const EMBEDDED = /^user-content-fn-embed-\d+:/;

/** An id as its author wrote it: a footnote's has `caf%C3%A9` where a mark in raw HTML may say `café`. */
export function writtenId(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/**
 * Numbers a page's own footnotes first and those of embedded notes after them, in the list and in every mark. So what a
 * note that the page embeds cites never changes the page's own numbers.
 */
export function rehypeFootnoteNumbers() {
  return (tree: Root): void => {
    const marks: Element[] = [];
    /** Marks in raw HTML, as in an imported table with merged cells: `[1]`, and a link of the table's own. */
    const written: Element[] = [];
    let list: Element | undefined;
    visit(tree, "element", (node) => {
      if (node.properties.dataFootnoteRef !== undefined) marks.push(node);
      else if (EMBEDDED.test(String(node.properties.href).slice(1)) && /^\[\d+\]$/.test(toString(node))) written.push(node);
      if (node.tagName === "section" && node.properties.dataFootnotes !== undefined) list = node.children.find((child): child is Element => child.type === "element" && child.tagName === "ol");
    });
    const notes = list?.children.filter((child): child is Element => child.type === "element") ?? [];
    const isEmbedded = ({ properties }: Element) => EMBEDDED.test(String(properties.id));
    if (!list || !notes.some(isEmbedded)) return;

    const ordered = [...notes.filter((item) => !isEmbedded(item)), ...notes.filter(isEmbedded)];
    list.children = ordered.flatMap((item) => [item, { type: "text", value: "\n" }]);
    const numbers = new Map(ordered.map(({ properties }, index) => [writtenId(`#${properties.id}`), String(index + 1)]));
    // A mark without a footnote here, as in text copied from another site, stays as it was written.
    const renumber = (mark: Element, show: (number: string) => string) => {
      const number = numbers.get(writtenId(String(mark.properties.href)));
      if (number) mark.children = [{ type: "text", value: show(number) }];
    };
    for (const mark of marks) renumber(mark, (number) => number);
    for (const mark of written) renumber(mark, (number) => `[${number}]`);
    ordered.forEach((item, index) => visit(item, "element", ({ properties }) => {
      if (properties.dataFootnoteBackref !== undefined) properties.ariaLabel = String(properties.ariaLabel).replace(/\d+/, String(index + 1));
    }));
  };
}
