/** Small helpers for reading and building the HTML trees the converter works on. */
import type { Element, ElementContent, Properties, Root } from "hast";
import { toString } from "hast-util-to-string";
import rehypeParse from "rehype-parse";
import { unified } from "unified";
import { EXIT, visit } from "unist-util-visit";

const parser = unified().use(rehypeParse);

export const isElement = (node: ElementContent | undefined): node is Element => node?.type === "element";
export const isBlank = (node: ElementContent): boolean =>
  node.type === "comment" || (node.type === "text" && !node.value.trim());

export const element = (tagName: string, properties: Properties, children: ElementContent[]): Element =>
  ({ type: "element", tagName, properties, children });
export const text = (value: string): ElementContent => ({ type: "text", value });

/** An attribute's words, whichever way the parser stored it. */
const words = (value: Properties[string]): string[] =>
  Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(/\s+/) : [];

export const hasClass = (node: Element, name: string): boolean => words(node.properties.className).includes(name);
export const relations = (node: Element): string[] => words(node.properties.rel);
/** What Parsoid says an element is: `mw:Transclusion`, `mw:File/Thumb`, `mw:Extension/ref`. */
export const roles = (node: Element): string[] => words(node.properties.typeof);
export const attribute = (node: Element, name: string): string | undefined => {
  const value = node.properties[name];
  return value === undefined || value === null || value === false ? undefined : String(value);
};

/** The first descendant that `matches`. */
export function findElement(node: Element | Root, matches: (candidate: Element) => boolean): Element | undefined {
  let found: Element | undefined;
  visit(node, "element", (candidate) => {
    if (candidate === node || !matches(candidate)) return;
    found = candidate;
    return EXIT;
  });
  return found;
}

export function findElements(node: Element | Root, matches: (candidate: Element) => boolean): Element[] {
  const found: Element[] = [];
  visit(node, "element", (candidate) => {
    if (candidate !== node && matches(candidate)) found.push(candidate);
  });
  return found;
}

/** An element's text on one line. */
export const plainText = (node: Element | Root): string => toString(node).replace(/\s+/g, " ").trim();

/** The title in one of Parsoid's own links: `./Main_street#Shops` → `Main street`. */
export const titleOf = (href: string): string => {
  const title = href.replace(/^\.\//, "").replace(/#.*$/, "").replaceAll("_", " ");
  try {
    return decodeURIComponent(title);
  } catch {
    return title;
  }
};

/** A page's body, whether `html` is a whole document or a part of one. */
export function parseBody(html: string): Element {
  const root = parser.parse(html);
  return findElement(root, (node) => node.tagName === "body") ?? element("body", {}, []);
}

export const isInfobox = (node: Element): boolean => hasClass(node, "portable-infobox");
/** An infobox Parsoid rendered without its values. */
export const isBlankInfobox = (node: Element): boolean =>
  isInfobox(node) && !findElement(node, (child) => ["pi-data", "pi-data-value", "pi-image"].some((name) => hasClass(child, name)));

/** What Parsoid attaches to an expanded template. */
export interface TemplateData {
  parts?: (string | {
    template?: {
      target?: { wt?: string; href?: string; function?: string };
      params?: Record<string, { wt: string }>;
    };
  })[];
}

/** What Parsoid attaches to an element in `data-mw`; empty when there is nothing, or nothing readable. */
export function parseData<T>(node: Element): Partial<T> {
  try {
    return JSON.parse(attribute(node, "dataMw") ?? "{}") as Partial<T>;
  } catch {
    return {};
  }
}
