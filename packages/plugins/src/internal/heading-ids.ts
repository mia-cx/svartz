/** The ids of a page's headings, for every way a note compiles: as a page, in a feed, as an older version and in the editor's preview. */
import GithubSlugger from "github-slugger";
import type { Element, Nodes, Root } from "hast";
import { toString } from "hast-util-to-string";

const HEADING = /^h[1-6]$/;
/** A `div`'s tags in raw HTML, which an `.svx` note's tree keeps as text. */
const DIV_TAGS = /<(\/?)div\b((?:(?!<\/?div\b)[^>])*)>/gi;

const isEmbed = (classes: unknown): boolean => /(?:^|\s)svartz-embed(?:\s|$)/.test(Array.isArray(classes) ? classes.join(" ") : String(classes ?? ""));

/**
 * Gives each heading an id from its words, as `rehype-slug` does, to the page's own first. So what a note that the page
 * embeds says never changes them, and a link to one keeps leading there. The headings of embedded notes take ids that
 * are still free, those written by hand included.
 */
export function rehypeHeadingIds() {
  return (tree: Root): void => {
    const [own, embedded]: [Element[], Element[]] = [[], []];
    const taken = new Set<string>();
    /** The `div`s that raw HTML has left open, and whether each is an embed. */
    const open: boolean[] = [];
    const walk = (node: Nodes, inEmbed: boolean) => {
      if ((node.type as string) === "raw") {
        for (const [, closing, attributes] of (node as unknown as { value: string }).value.matchAll(DIV_TAGS)) {
          if (closing) open.pop();
          else open.push(isEmbed(/\sclass="([^"]*)"/.exec(attributes!)?.[1]));
        }
      }
      let within = inEmbed;
      if (node.type === "element") {
        within ||= open.includes(true) || (node.tagName === "div" && isEmbed(node.properties.className));
        if (HEADING.test(node.tagName)) (within ? embedded : own).push(node);
        if (node.properties.id && !within) taken.add(String(node.properties.id));
      }
      if ("children" in node) for (const child of node.children) walk(child, within);
    };
    walk(tree, false);

    const slugs = new GithubSlugger();
    for (const heading of own) {
      if (heading.properties.id) continue;
      const id = slugs.slug(toString(heading));
      heading.properties.id = id;
      taken.add(id);
    }
    for (const heading of embedded) {
      const written = heading.properties.id ? String(heading.properties.id) : undefined;
      let id = written ?? slugs.slug(toString(heading));
      while (id && taken.has(id)) id = slugs.slug(written ?? toString(heading));
      heading.properties.id = id;
      taken.add(id);
    }
  };
}
