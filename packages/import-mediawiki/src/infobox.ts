/**
 * Fills in portable infoboxes. Parsoid renders the PortableInfobox extension with its headings and none of its values,
 * but leaves the values on the template's parameters. This puts the two back together and has the wiki render them.
 */
import type { Element } from "hast";
import { Effect } from "effect";
import { isPageFailure, readPage, renderWikitext, type Wiki } from "./client";
import type { WikiRequestFailed } from "./errors";
import type { InfoboxRule } from "./fields";
import {
  attribute, findElement, findElements, isBlankInfobox, isElement, parseBody, parseData, roles, titleOf, type TemplateData,
} from "./html";

/** The width MediaWiki gives an infobox's images. */
export const IMAGE_WIDTH = 270;

export interface FilledInfoboxes {
  /** One infobox for each blank one the article has, in order. */
  readonly html: string;
  /** Whether the wiki refused to render the values, so `html` holds their wikitext. */
  readonly raw: boolean;
  /** What that wikitext linked to and is held. */
  readonly held: readonly string[];
}

const EXTENSION = "mw:Extension/infobox";
/** The infobox's XML, which an extension tag carries where it was written. */
const definitionOn = (node: Element | undefined): string | undefined =>
  node && parseData<{ body: { extsrc?: string } }>(node).body?.extsrc;

/** An image parameter names a file, alone or as an embed of any size. */
function imageWikitext(value: string): string {
  const embedded = /^\[\[\s*([^|\]]+?)\s*(?:\|[^\]]*)?\]\]$/.exec(value)?.[1];
  const file = embedded ?? (/^[^[\]{}<>|\n]+$/.test(value) ? value : undefined);
  if (file === undefined) return value;
  return `[[${file.includes(":") ? file : `File:${file}`}|frameless|${IMAGE_WIDTH}px]]`;
}

/** The template an infobox came from, with its parameters as the article writes them. */
export function infoboxSource(body: Element, box: Element) {
  // Parsoid gives everything one template rendered the same `about`.
  const about = attribute(box, "about");
  const siblings = about === undefined ? [] : findElements(body, (node) => attribute(node, "about") === about);
  const template = siblings.flatMap((node) => parseData<TemplateData>(node).parts ?? [])
    .flatMap((part) => (typeof part === "object" && part.template?.params ? [part.template] : []))[0];
  return {
    template: template?.target?.href === undefined ? undefined : titleOf(template.target.href),
    parameters: new Map(Object.entries(template?.params ?? {}).map(([name, { wt }]) => [name, wt])),
    definition: siblings.map(definitionOn).find((found) => found !== undefined),
  };
}

/**
 * An infobox as wikitext, in the shape and classes the extension itself renders. With a `rule`, its elements name their
 * parameters, and those the infobox doesn't show but the rule has a field for come last, marked as such.
 */
function infoboxWikitext(
  definition: string, parameters: ReadonlyMap<string, string>, encode: (wikitext: string) => string, rule: InfoboxRule | undefined,
): string {
  const rendered: string[] = [];
  const sources = new Set<string>();
  const box = (name: string, content: string, source?: string, isShown = true) => {
    if (source) sources.add(source);
    const names = rule && source ? ` data-source="${escapeHtml(source).replaceAll('"', "&quot;")}"${isShown ? "" : ' data-unshown="1"'}` : "";
    return `<div class="${name}"${names}>\n${content}\n</div>`;
  };
  const inner = (node: Element, tagName: string) => {
    const child = findElement(node, (candidate) => candidate.tagName === tagName);
    return child && textOf(child).trim();
  };
  /** What a field shows: its parameter, in its format, or else its default. */
  const valueOf = (node: Element) => {
    const source = attribute(node, "source") ?? "";
    const value = parameters.get(source)?.trim();
    if (!value) return inner(node, "default") ?? "";
    return inner(node, "format")?.replaceAll(`{{{${source}}}}`, () => value) ?? value;
  };
  const read = (node: Element) => {
    if (node.tagName === "infobox-title") rendered.push(box("pi-title", encode(valueOf(node)), attribute(node, "source")));
    else if (node.tagName === "infobox-image") {
      const value = valueOf(node);
      if (value) rendered.push(box("pi-image", encode(imageWikitext(value)), attribute(node, "source")));
    } else if (node.tagName === "header") rendered.push(box("pi-header", encode(textOf(node).trim())));
    else if (node.tagName === "data") {
      const value = valueOf(node);
      if (value) {
        rendered.push(box("pi-data", `${box("pi-data-label", encode(inner(node, "label") ?? ""))}\n${box("pi-data-value", encode(value))}`, attribute(node, "source")));
      }
    } else node.children.filter(isElement).forEach(read);
  };
  // `<title>` and `<image>` mean something else in HTML, and HTML has no self-closing tags.
  const html = definition
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<([a-z-]+)([^<>]*?)\/>/gi, "<$1$2></$1>")
    .replace(/<(\/?)(title|image)\b/gi, "<$1infobox-$2");
  read(parseBody(html));
  for (const name of Object.keys(rule?.fields ?? {})) {
    const value = parameters.get(name)?.trim();
    if (value && !sources.has(name)) rendered.push(box("pi-data", box("pi-data-value", encode(value)), name, false));
  }
  return box("portable-infobox", rendered.join("\n"));
}

/** A node's content as it was written, tags included. */
const textOf = (node: Element): string =>
  node.children.map((child) => {
    if (child.type === "text") return child.value;
    if (!isElement(child)) return "";
    return `<${child.tagName}>${textOf(child)}</${child.tagName}>`;
  }).join("");

/** Wikitext whose links to anything held are down to their labels. Tells `found` what each led to. */
const withoutHeldLinks = (wikitext: string, heldTitle: (title: string) => string | undefined, found: (name: string) => void): string =>
  wikitext.replace(/\[\[:?([^\]|]+)(?:\|([^\]]*))?\]\]/g, (link, target: string, label?: string) => {
    const name = heldTitle(target.replace(/#.*$/, ""));
    if (name === undefined) return link;
    found(name);
    return label?.split("|").at(-1) || "held article";
  });

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * A filler that reads each infobox template's definition once, and has the wiki render an article's infoboxes again only
 * when an edit changed them.
 */
export function infoboxFiller(wiki: Wiki, heldTitle: (title: string) => string | undefined) {
  const rendered = new Map<string, { readonly wikitext: string; readonly boxes: FilledInfoboxes }>();
  const definitions = new Map<string, string | undefined>();

  const templateDefinition = (title: string) =>
    Effect.gen(function* () {
      if (!definitions.has(title)) {
        const html = yield* readPage(wiki, title).pipe(
          Effect.catchIf(isPageFailure, () => Effect.succeed("")),
        );
        definitions.set(title, definitionOn(findElement(parseBody(html), (node) => roles(node).includes(EXTENSION))));
      }
      return definitions.get(title);
    });

  /** The infoboxes of the article `title` with their values; undefined when Parsoid left none blank. */
  return (html: string, title: string, ruleOf: (template: string) => InfoboxRule | undefined): Effect.Effect<FilledInfoboxes | undefined, WikiRequestFailed> =>
    Effect.gen(function* () {
      const body = parseBody(html);
      const boxes = findElements(body, isBlankInfobox);
      if (boxes.length === 0) return undefined;

      const infoboxes: { definition: string; parameters: ReadonlyMap<string, string>; rule: InfoboxRule | undefined }[] = [];
      for (const box of boxes) {
        const { template, parameters, definition: own } = infoboxSource(body, box);
        const definition = own ?? (template === undefined ? undefined : yield* templateDefinition(template)) ??
          // Without a definition the parameters' own names have to do.
          [...parameters.keys()].map((name) => `<data source="${name}"><label>${name}</label></data>`).join("");
        infoboxes.push({ definition, parameters, rule: template === undefined ? undefined : ruleOf(template) });
      }

      const write = (encode: (wikitext: string) => string) =>
        infoboxes.map(({ definition, parameters, rule }) => infoboxWikitext(definition, parameters, encode, rule)).join("\n");
      const wikitext = write((value) => value);
      const last = rendered.get(title);
      if (last?.wikitext === wikitext) return last.boxes;
      const filled = yield* renderWikitext(wiki, title, wikitext).pipe(
        Effect.map((html) => ({ html, raw: false, held: [] as string[] })),
        Effect.catchIf(isPageFailure, () => Effect.sync(() => {
          const held: string[] = [];
          return { html: write((value) => escapeHtml(withoutHeldLinks(value, heldTitle, (name) => held.push(name)))), raw: true, held };
        })),
      );
      rendered.set(title, { wikitext, boxes: filled });
      return filled;
    });
}
