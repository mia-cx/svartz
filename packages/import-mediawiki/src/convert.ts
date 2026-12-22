/**
 * Turns one revision's Parsoid HTML into a note. It knows nothing of which revision it reads, so every revision of an
 * article converts alike.
 */
import type { Element, ElementContent, Properties } from "hast";
import { toHtml } from "hast-util-to-html";
import GithubSlugger from "github-slugger";
import { visit } from "unist-util-visit";
import { articleAddress, fileName as nameOfFile, type Wiki } from "./client";
import {
  attribute, element, findElement, findElements, hasClass, isBlank, isBlankInfobox, isElement, isInfobox, parseBody, parseData, plainText, relations, roles, text,
  type TemplateData,
} from "./html";
import { readInfobox, UNSHOWN, type Fields, type InfoboxRule, type Piece, type Target } from "./fields";
import { originalFile, uploadedFile, type FilePlaces } from "./file-places";
import type { Refusal } from "./held";
import { IMAGE_WIDTH, infoboxSource, type FilledInfoboxes } from "./infobox";
import { LEFT_OUT, replaceLinks } from "./links";
import { BLOCK_SOURCE, FOOTNOTE, INLINE_SOURCE, writeMarkdown, type FootnoteText } from "./markdown";
import type { Note, Plan } from "./plan";

/** Something a person may want to look at after the import, by what it's about. */
export type FindingKind =
  /** A template whose rendered content was kept. */
  | "template"
  /** A wiki extension the importer has no rule for; what it rendered was kept. */
  | "extension"
  /** A file the article uses that the wiki doesn't have. */
  | "missing-file"
  /** An infobox whose values the wiki wouldn't render, so they stay as wikitext. */
  | "raw-infobox"
  /** An error message the wiki rendered in the article. */
  | "wiki-error"
  | "unwritten-article"
  | "left-out-article"
  /** A link in a gallery's caption, which can only be text. */
  | "gallery-link"
  /** A held article or file it linked to or showed. */
  | "held"
  /** An address on the wiki that may lead to something held, by the address. */
  | "wiki-address"
  /** A table Markdown can't hold, kept as HTML. */
  | "html-table"
  /** An infobox parameter the mapping has no field for, or an infobox it can't use. */
  | "unmapped-parameter"
  /** What a field couldn't hold of an infobox's value. */
  | "unread-value";

export interface Finding {
  readonly kind: FindingKind;
  /** The template, file or article it's about; empty when the kind says it all. */
  readonly name: string;
}

export interface ConvertedArticle {
  readonly markdown: string;
  /** Its page type and that type's fields, from an infobox the mapping covers. */
  readonly fields: Fields;
  /** Its categories as tags. */
  readonly tags: readonly string[];
  readonly findings: readonly Finding[];
}

export interface ArticleSource {
  /** Parsoid's HTML of the revision. */
  readonly html: string;
  /** The article's infoboxes with their values, in order, when Parsoid left them blank: see `infoboxFiller`. */
  readonly infoboxes?: FilledInfoboxes;
}

export interface ConvertContext {
  readonly wiki: Wiki;
  readonly plan: Plan;
  readonly note: Note;
  /** Categories the wiki hides from readers, which become no tags. */
  readonly hiddenCategories: ReadonlySet<string>;
  /** What the infoboxes of a template become in this article. */
  readonly rule: (template: string) => InfoboxRule | undefined;
  /** Words that say nothing in an infobox, in lower case. */
  readonly blank: ReadonlySet<string>;
  /** Whether a name may be written down as one: it's no editor's address and nothing held. */
  readonly mayName: (name: string) => boolean;
  /** Why an address can't stay, if it can't. */
  readonly checkLink: (url: string) => Refusal | undefined;
  /** Takes the addresses of people who edited without an account out of a name. */
  readonly clean: (name: string) => string;
  /** Holds the places of files that may come over; without it they keep their address on the wiki. */
  readonly files?: FilePlaces;
}

/** Marks a link to a category until {@link linkCategories} knows which tags have pages. */
const CATEGORY_LINK = "svartz-category:";

/** Dropped with everything in them. Hosts add scripts of their own to the wiki's HTML. */
const DROPPED = new Set(["script", "style", "link", "meta", "noscript", "template"]);
/** Dropped, keeping what's in them: Markdown has no place for how they look. */
const UNWRAPPED = new Set(["section", "span", "big", "font", "var", "body", "nobr", "wbr"]);
/** Inline elements that Markdown lacks and HTML keeps. */
const INLINE_HTML = new Set(["sub", "sup", "u", "ins", "small", "kbd", "abbr", "mark", "ruby", "bdi", "bdo"]);
const EMPHASIS = new Set(["b", "strong", "i", "em"]);
const HEADING = /^h([1-6])$/;
const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "center", "dd", "details", "div", "dl", "dt", "figure", "figcaption",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "section", "table", "tbody", "td", "th", "tr", "ul",
]);
/** What a Markdown table cell can't hold. */
const TOO_MUCH_FOR_A_CELL = new Set([
  "table", "ul", "ol", "dl", "pre", "blockquote", "figure", "audio", "video", "iframe", "h1", "h2", "h3", "h4", "h5", "h6",
]);
/** Attributes HTML in a note keeps. Classes and ids point at the old wiki's own styles. */
const KEPT_ATTRIBUTES = [
  "href", "src", "alt", "title", "width", "height", "colSpan", "rowSpan", "scope", "style", "controls", "open", "start",
];
/** Extensions the converter has a rule for, or that render plain HTML. */
const KNOWN_EXTENSIONS = new Set([
  "ref", "references", "gallery", "infobox", "nowiki", "pre", "poem", "syntaxhighlight", "source", "templatestyles",
  "templatedata", "indicator", "section",
]);
/** Sets the footnotes of filled infoboxes apart from the article's own. */
const FILLED = "infobox:";
const withAlt = (image: Element, alt: string): Element => ({ ...image, properties: { ...image.properties, alt } });

const USER_NAMESPACE = 2;
/** Below this width an image is an icon: it keeps the size the wiki showed it at. */
const ICON_WIDTH = 200;

/** `Official events` → `official-events`, as Obsidian and Svartz spell a tag. */
export const categoryTag = (category: string): string =>
  category.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");

/** `url` as a whole address; one that is whole already stays as it was written. */
const absoluteUrl = (url: string, base: string): string | undefined => {
  if (/^https?:/i.test(url) && URL.canParse(url)) return url;
  return URL.canParse(url, base) ? new URL(url, base).href : undefined;
};

const encodeRoute = (route: string): string => route.split("/").map(encodeURIComponent).join("/");

/** The way from a note's address to another path of the same site, wherever the site is mounted. */
function relativeAddress(from: Note, to: string): string {
  const up = from.route === "index" ? "" : "../".repeat(from.route.split("/").length);
  return `${up}${encodeRoute(to)}/`;
}

/**
 * Points each link to a category at its tag's page, or at the wiki when no article carries the tag, since Svartz has a
 * page only for tags in use.
 */
export function linkCategories(markdown: string, note: Note, wiki: Wiki, tags: ReadonlySet<string>): string {
  return markdown.replace(new RegExp(`${CATEGORY_LINK}([^\\s"')>|]+)`, "g"), (_link, encoded: string) => {
    const category = decodeURIComponent(encoded);
    const tag = categoryTag(category);
    return tags.has(tag)
      ? relativeAddress(note, `tags/${tag}`)
      : articleAddress(wiki, `Category:${category}`);
  });
}

const isReference = (node: Element) => node.tagName === "sup" && (roles(node).includes("mw:Extension/ref") || hasClass(node, "reference"));
const isReferenceList = (node: Element) =>
  roles(node).includes("mw:Extension/references") || hasClass(node, "mw-references-wrap") || (node.tagName === "ol" && hasClass(node, "references"));
const isGallery = (node: Element) => node.tagName === "ul" && hasClass(node, "gallery");
const isFile = (node: Element) => roles(node).some((role) => role.startsWith("mw:File"));
const isMedia = (node: Element) => ["img", "audio", "video"].includes(node.tagName);
const isHidden = (node: Element) =>
  /(?:^|;)\s*display\s*:\s*none/i.test(attribute(node, "style") ?? "") || hasClass(node, "mw-editsection") || hasClass(node, "toc");
const isImageLink = (node: Element) => node.tagName === "a" && (hasClass(node, "mw-file-description") || hasClass(node, "image"));

/** Points links to tags without a page at their category on the wiki instead. A category that's gone there too keeps its link. */
export function unlinkTags(markdown: string, wiki: Wiki, tags: ReadonlySet<string>, categories: ReadonlyMap<string, string>): string {
  const gone = new Map([...categories].filter(([tag]) => !tags.has(tag))
    .map(([tag, category]) => [encodeRoute(tag), articleAddress(wiki, `Category:${category}`)]));
  // As `linkCategories` wrote it, wherever its note is.
  return gone.size === 0 ? markdown : replaceLinks(markdown, (url) => gone.get(/^(?:\.\.\/)*tags\/(.+)\/$/.exec(url)?.[1] ?? ""));
}

/** Writes one article. A closure rather than a class: every step shares what the ones before it found out. */
export function convertArticle(source: ArticleSource, { wiki, plan, note, hiddenCategories, rule: ruleOf, blank, mayName, checkLink, clean, files }: ConvertContext): ConvertedArticle {
  const base = wiki.articleUrl.replace("$1", "");
  /** A link's whole address. Parsoid writes one to a page of the wiki as `./Title`, wherever its articles live. */
  const linkUrl = (href: string) => absoluteUrl(href.replace(/^\.\/([^?#]*)/, (_link, title: string) =>
    base + (base.includes("?") ? title.replaceAll("&", "%26") : title)), base);
  const body = parseBody(source.html);
  const filled = source.infoboxes && parseBody(source.infoboxes.html);
  const findings: Finding[] = [];
  const found = (kind: FindingKind, name = "") => {
    if (!findings.some((finding) => finding.kind === kind && finding.name === name)) findings.push({ kind, name });
  };

  // ---- What the page says about itself

  const tags = new Set<string>();
  visit(body, "element", (node) => {
    if (node.tagName === "link" && relations(node).includes("mw:PageProp/Category")) {
      const href = linkUrl(attribute(node, "href") ?? "");
      const target = href && plan.find(articleTitle(href) ?? "");
      if (target && target.kind === "category" && !hiddenCategories.has(target.name)) {
        const tag = categoryTag(clean(target.name));
        if (tag) tags.add(tag);
      }
    }
    for (const role of roles(node)) {
      const extension = /^mw:Extension\/(.+)$/.exec(role)?.[1];
      if (extension && !KNOWN_EXTENSIONS.has(extension.toLowerCase())) found("extension", extension);
      if (role === "mw:Transclusion") {
        for (const part of parseData<TemplateData>(node).parts ?? []) {
          const target = typeof part === "string" ? undefined : part.template?.target;
          // A parser function, such as DISPLAYTITLE, is part of MediaWiki rather than a template.
          if (!target || target.function) continue;
          const name = (target.href?.replace(/^\.\//, "") ?? target.wt ?? "").replaceAll("_", " ").trim();
          if (!ruleOf(name)) found("template", name.replace(/^[^:]+:/, ""));
        }
      }
    }
    if (hasClass(node, "error") || hasClass(node, "scribunto-error")) found("wiki-error", plainText(node));
  });

  // ---- Footnotes

  const notesById = new Map<string, Element>();
  const collectNotes = (root: Element, prefix: string) => {
    for (const item of findElements(root, (node) => node.tagName === "li" && /^cite_note-/.test(attribute(node, "id") ?? ""))) {
      const content = findElement(item, (node) => hasClass(node, "mw-reference-text") || hasClass(node, "reference-text"));
      if (content) notesById.set(prefix + attribute(item, "id")!, content);
    }
  };
  collectNotes(body, "");
  if (filled) collectNotes(filled, FILLED);
  const labels = new Map<string, string>();
  const footnotes: FootnoteText[] = [];
  /** Whose ids the references being read use: the filled infoboxes number their own. */
  let notePrefix = "";

  /** The label of the footnote `node` refers to, adding the footnote the first time. */
  function footnoteLabel(node: Element): string | undefined {
    const link = findElement(node, (candidate) => candidate.tagName === "a");
    const fragment = /#(cite_note-.+)$/.exec(attribute(link ?? node, "href") ?? "")?.[1];
    const id = fragment === undefined ? undefined : notePrefix + decodeFragment(fragment);
    const content = id === undefined ? undefined : notesById.get(id);
    if (id === undefined || content === undefined) return undefined;
    // The same note in an infobox and in the text is one footnote. Notes that only read the same can cite other sources.
    const targets = findElements(content, (child) => child.tagName === "a" || isMedia(child))
      .map((child) => (isMedia(child) ? mediaSource(child) : linkUrl(attribute(child, "href") ?? "")));
    const key = plainText(content) || targets.length > 0 ? JSON.stringify([plainText(content), targets]) : id;
    const known = labels.get(key);
    if (known !== undefined) return known;

    const name = parseData<{ attrs: { name?: string } }>(node).attrs?.name ?? "";
    const taken = new Set([...labels.values()].map((label) => label.toLowerCase()));
    const wanted = name.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
    const label = [wanted, String(labels.size + 1)].find((candidate) => candidate && !taken.has(candidate.toLowerCase()))
      ?? `note-${labels.size + 1}`;
    labels.set(key, label);
    footnotes.push([label, convertAll(content.children)]);
    return label;
  }

  // ---- Links

  /** What an address of this wiki asks for, or undefined for any other address. */
  function readAddress(url: string): { title: string; hasQuery: boolean } | undefined {
    if (!url.startsWith(base)) return undefined;
    // Where the title is itself in the query, `&` starts the next part; elsewhere it's a character like any other.
    const [, title = "", rest = ""] = (base.includes("?") ? /^([^&?#]*)(.*)$/s : /^([^?#]*)(.*)$/s).exec(url.slice(base.length))!;
    return { title: decodeFragment(title), hasQuery: /^[?&]/.test(rest) };
  }
  function articleTitle(url: string): string | undefined {
    return readAddress(url)?.title;
  }

  function decodeFragment(fragment: string): string {
    try {
      return decodeURIComponent(fragment);
    } catch {
      return fragment;
    }
  }

  type Destination =
    | { kind: "note"; note: Note; section?: string }
    | { kind: "section"; slug: string }
    | { kind: "unwritten"; title: string }
    /** `file` is the name of the wiki's file it leads to, or to the page of. */
    | { kind: "url"; url: string; file?: string }
    /** Nothing worth a link, such as a user page nobody made. */
    | { kind: "none"; isRefused?: true };

  /** Whether an address has to go, since it leads to something held or may do. */
  function isRefused(url: string): boolean {
    const refusal = checkLink(url);
    if (refusal === "unknown") found("wiki-address", url);
    else if (refusal) found("held", refusal.held);
    return refusal !== undefined;
  }

  /** Whether a link's label is itself such an address. */
  const showsRefused = (node: Element) => /^\w+:\/\//.test(plainText(node)) && checkLink(plainText(node)) !== undefined;

  function destination(node: Element): Destination {
    const href = attribute(node, "href");
    const url = href === undefined ? undefined : linkUrl(href);
    if (href === undefined || url === undefined) return { kind: "none" };
    const fragment = /#(.+)$/.exec(url)?.[1];
    const id = fragment === undefined ? undefined : decodeFragment(fragment);
    const ownSection = (): Destination => {
      const slug = id === undefined ? undefined : headingSlugs.get(id);
      return slug === undefined ? { kind: "none" } : { kind: "section", slug };
    };
    if (href.startsWith("#")) return ownSection();

    const address = readAddress(url);
    const target = address?.title ? plan.find(address.title) : undefined;
    const unwritten = hasClass(node, "new");
    // The wiki's own link to an article that doesn't come over keeps its title and no address.
    const isMissing = unwritten || (target?.kind === "unwritten" && !address!.hasQuery && relations(node).includes("mw:WikiLink"));
    if (!isMissing && isRefused(url)) return { kind: "none", isRefused: true };
    // A query asks for something other than the article, such as its history. A red link's only asks to write it.
    if (!target || (address!.hasQuery && !unwritten)) return { kind: "url", url, file: relations(node).includes("mw:MediaLink") ? resourceFile(node) : undefined };
    switch (target.kind) {
      case "note":
        if (target.note === note && id !== undefined) return ownSection();
        return { kind: "note", note: target.note, section: (id ?? target.section)?.replaceAll("_", " ") };
      case "left-out":
        found(target.held ? "held" : "left-out-article", target.title);
        return target.held ? { kind: "none", isRefused: true } : { kind: "unwritten", title: target.title };
      case "unwritten":
        // A plain address may name anything the server has, so only the wiki's own links count.
        if (!isMissing) return { kind: "url", url };
        // Only a red link says nobody wrote the article; any other names one this import doesn't bring over.
        found(unwritten ? "unwritten-article" : "left-out-article", target.title);
        return { kind: "unwritten", title: target.title };
      case "category":
        return { kind: "url", url: CATEGORY_LINK + encodeURIComponent(target.name).replaceAll("'", "%27").replaceAll(")", "%29") };
      case "other":
        return unwritten ? { kind: "none" } : { kind: "url", url, file: nameOfFile(wiki, target.title) };
    }
  }

  /** A wikilink's target or label can't hold the characters that end it. */
  const wikilinkPart = (value: string) => value.replace(/[[\]|]/g, " ").replace(/\s+/g, " ").trim();

  function link(node: Element): ElementContent[] {
    return withBlanksOutside(node.children, (children) => linkTo({ ...node, children }));
  }

  function linkTo(node: Element): ElementContent[] {
    // Formatting around the whole label moves outside the link, whose own label is plain text.
    const only = node.children.filter((child) => !isBlank(child));
    if (only.length === 1 && isElement(only[0]) && EMPHASIS.has(only[0].tagName)) {
      return formatted(element(only[0].tagName, {}, [{ ...node, children: only[0].children }]), only[0].tagName);
    }
    if (hasClass(node, "mw-selflink")) return convertAll(node.children);

    const target = destination(node);
    const hasMedia = findElement(node, isMedia) !== undefined;
    if (target.kind === "none" && showsRefused(node)) return [text(LEFT_OUT)];
    if (target.kind === "none" || isImageLink(node)) return convertAll(node.children);
    if (target.kind === "note" || target.kind === "unwritten") {
      if (hasMedia) return target.kind === "note" ? inlineHtml(node) : convertAll(node.children);
      const path = target.kind === "note" ? target.note.path : wikilinkPart(target.title);
      const section = target.kind === "note" && target.section ? `#${wikilinkPart(target.section.replaceAll("#", " "))}` : "";
      const label = wikilinkPart(plainText(node)) || path;
      return [inlineSource(`[[${path}${section}${label === path && !section ? "" : `|${label}`}]]`, label)];
    }
    const href = target.kind === "section" ? `#${target.slug}` : target.url;
    // The wiki numbers a bare link with CSS, which leaves it without a label.
    const label = plainText(node) || hasMedia ? convertAll(node.children) : [text(new URL(href, base).host)];
    return [element("a", { href: target.kind === "url" ? fileAddress(target.url, target.file) : href }, label)];
  }

  // ---- HTML that stays HTML

  /** `value` written as it is, where the tree around it reads `label`. */
  const inlineSource = (value: string, label: string) => element(INLINE_SOURCE, { value }, [text(label)]);
  const footnoteReference = (label: string) => element(FOOTNOTE, { value: label }, [text(label)]);

  /** HTML within a line, then the footnotes it refers to: Svartz lists a footnote only when Markdown refers to it. */
  function inlineHtml(node: Element): ElementContent[] {
    const { html, footnotes: used } = htmlSource(node, false);
    return [inlineSource(html, plainText(node) || node.tagName), ...used.map(footnoteReference)];
  }

  /** Encodes what Svartz would still read as Obsidian syntax inside HTML. */
  const protectHtml = (html: string) =>
    html.replace(/==/g, "&#61;&#61;").replace(/%%/g, "&#37;&#37;").replace(/\[\[/g, "&#91;&#91;");

  /**
   * `node` as one run of HTML without blank lines, which would end it in Markdown, and the footnotes it refers to.
   * `marksFootnotes` says whether the HTML shows where each one belongs.
   */
  function htmlSource(node: Element, marksFootnotes: boolean): { html: string; footnotes: string[] } {
    const used: string[] = [];
    const clean = (child: ElementContent, literal: boolean): ElementContent[] => {
      if (child.type === "text") {
        return [text(literal ? child.value : child.value.replace(/\s+/g, " "))];
      }
      if (child.type !== "element" || DROPPED.has(child.tagName) || isHidden(child)) return [];
      const inside = (parent: Element) => parent.children.flatMap((grandchild) => clean(grandchild, literal || parent.tagName === "pre"));
      if (emptied.has(child)) return [];
      if (isBlankInfobox(child) && filledInfoboxes.has(child)) return fromFilled(child, (box) => clean(box, literal));
      if (isReference(child)) {
        const label = footnoteLabel(child);
        if (label === undefined) return [];
        if (!used.includes(label)) used.push(label);
        if (!marksFootnotes) return [];
        const number = [...labels.values()].indexOf(label) + 1;
        return [element("sup", {}, [element("a", { href: `#user-content-fn-${label.toLowerCase()}` }, [text(`[${number}]`)])])];
      }
      if (isFile(child) && !findElement(child, isMedia)) {
        missingFile(child);
        return [];
      }
      if (child.tagName === "caption" && !plainText(child)) return [];
      const properties: Properties = {};
      for (const name of KEPT_ATTRIBUTES) {
        const value = child.properties[name];
        if (value === undefined || value === null || (name === "src" && isRefused(String(value)))) continue;
        properties[name] = value;
      }
      if (isMedia(child)) {
        const src = mediaSource(child);
        if (!src) return [];
        return [element(child.tagName, { ...properties, src: fileAddress(src, resourceFile(child)) }, [])];
      }
      if (child.tagName === "a") {
        if (isImageLink(child)) return inside(child);
        const target = destination(child);
        if (target.kind === "none" && showsRefused(child)) return [text(LEFT_OUT)];
        if (target.kind === "none" || target.kind === "unwritten") return inside(child);
        // Svartz finds a note by its file in HTML too, wherever either note moves.
        const href = target.kind === "note" ? target.note.file + (target.section ? `#${target.section}` : "")
          : target.kind === "section" ? `#${target.slug}` : fileAddress(target.url, target.file);
        return [element("a", { href }, inside(child))];
      }
      const shown = child.tagName === "center" ? { tagName: "div", style: "text-align: center" } : { tagName: child.tagName };
      if (UNWRAPPED.has(shown.tagName) && !properties.style) return inside(child);
      return [element(shown.tagName === "section" ? "div" : shown.tagName,
        shown.style ? { ...properties, style: shown.style } : properties, inside(child))];
    };
    const html = toHtml(clean(node, false), { characterReferences: { useNamedReferences: true } })
      .trim().replace(/\n/g, "&#10;")
      .replace(/> (?=<\/?(?:table|thead|tbody|tr|td|th|caption)\b)/g, ">")
      .replace(/(?<!^)(<tr\b|<\/table>)/g, "\n$1");
    return { html: protectHtml(html), footnotes: used };
  }

  function blockHtml(node: Element): ElementContent[] {
    const { html, footnotes: used } = htmlSource(node, true);
    if (!html) return [];
    // Svartz lists a footnote only when Markdown refers to it, so the ones the HTML uses follow it.
    const references = used.map(footnoteReference);
    return [
      element(BLOCK_SOURCE, { value: html }, []),
      ...(references.length > 0 ? [element("p", {}, [text("Notes: "), ...references])] : []),
    ];
  }

  // ---- Files

  /** The file Parsoid says an image, player or link is of, whichever version or size it shows. */
  function resourceFile(node: Element): string | undefined {
    const title = /^\.\/[^:]+:([^?#]+)/.exec(attribute(node, "resource") ?? "")?.[1];
    return title === undefined ? undefined : decodeFragment(title).replaceAll("_", " ");
  }

  /** What to write for the address of one of the wiki's files. `width` is how wide it's shown, when that isn't its own size. */
  function fileAddress(url: string, file: string | undefined, width?: number): string {
    const name = file ?? uploadedFile(wiki, url);
    return !files || name === undefined ? url : files.hold({ name, address: url, width, byAddress: file === undefined });
  }

  function missingFile(node: Element) {
    const holder = findElement(node, (child) => child.tagName === "a" || hasClass(child, "mw-broken-media"));
    const title = holder && (attribute(holder, "title") || articleTitle(linkUrl(attribute(holder, "href") ?? "") ?? ""));
    found("missing-file", (title || plainText(node) || "a file without a name").replaceAll("_", " ").replace(/^[^:]+:/, ""));
  }

  /** Where an image, sound or video is; undefined when it's held. */
  function mediaSource(media: Element): string | undefined {
    const child = findElement(media, (candidate) => candidate.tagName === "source");
    const src = absoluteUrl(attribute(media, "src") ?? (child && attribute(child, "src")) ?? "", base);
    return src && !isRefused(src) ? src : undefined;
  }

  /**
   * An image, sound or video, from the source wiki. `standsAlone` says it isn't part of a line of text, and `widest` how
   * wide the wiki shows any image in its place: another version of this one may be larger.
   */
  function media(node: Element, standsAlone: boolean, caption = "", widest?: number): ElementContent[] {
    const src = attribute(node, "src") || findElement(node, (child) => child.tagName === "source") ? mediaSource(node) : undefined;
    if (!src) return [];
    // The HTML writer looks up the file again, so it has to say which it is.
    if (node.tagName !== "img") return inlineHtml(element(node.tagName, { controls: true, src, resource: attribute(node, "resource") }, []));
    const width = Number(attribute(node, "width") ?? 0), large = width >= ICON_WIDTH;
    // MediaWiki falls back to the file's name, which describes nothing.
    const alt = attribute(node, "alt") ?? "";
    const fileName = decodeFragment(originalFile(src).replace(/^.*\//, "")).replaceAll("_", " ");
    const shown = standsAlone && large ? originalFile(src) : src;
    const isSmaller = !(standsAlone && large) && width > 0 && width < Number(attribute(node, "dataFileWidth") ?? 0);
    const file = resourceFile(node);
    // A document shows as a link here, which has to say something.
    const document = files && file !== undefined && /\.pdf$/i.test(file) ? file : "";
    return [element("img", {
      src: fileAddress(shown, file, isSmaller ? width : widest),
      alt: (alt.replaceAll("_", " ") === fileName ? "" : alt.replace(/\s+/g, " ").trim()) || caption || document,
    }, [])];
  }

  /** A file on its own line, with its caption under it when the wiki shows one. */
  function figure(node: Element): ElementContent[] {
    const file = findElement(node, isMedia);
    const captionNode = findElement(node, (child) => child.tagName === "figcaption");
    const showsCaption = roles(node).some((role) => /^mw:File\/(?:Thumb|Frame)$/.test(role)) || !isFile(node);
    const caption = captionNode ? inlineContent(captionNode) : [];
    const captionAlone = showsCaption && caption.length > 0 ? [element("p", {}, [element("em", {}, caption)])] : [];
    if (!file) {
      missingFile(node);
      return captionAlone;
    }
    const image = media(file, true, showsCaption || !captionNode ? "" : plainText(captionNode));
    const custom = findElement(node, (child) => child.tagName === "a" && !isImageLink(child) && findElement(child, isMedia) !== undefined);
    const shown = custom ? link(custom) : image;
    if (shown.length === 0) return captionAlone;
    return [element("p", {}, showsCaption && caption.length > 0
      ? [...shown, element("br", {}, []), element("em", {}, caption)]
      : shown)];
  }

  /** A gallery callout, which shows each image's alt text as its caption. Sound and video have theirs beside them. */
  function gallery(node: Element): ElementContent[] {
    const items = node.children.filter(isElement).filter((child) => child.tagName === "li");
    const titleNode = items.find((item) => hasClass(item, "gallerycaption"));
    const images = items.filter((item) => item !== titleNode).flatMap((item) => {
      const captionNode = findElement(item, (child) => hasClass(child, "gallerytext"));
      const caption = captionNode ? inlineContent(captionNode) : [];
      const file = findElement(item, isMedia);
      if (!file) missingFile(item);
      const label = caption.length > 0 ? captionText(caption) : "";
      const shown = file ? media({ ...file, properties: { ...file.properties, alt: label, width: ICON_WIDTH } }, true) : [];
      const isImage = shown.length > 0 && file?.tagName === "img";
      if (isImage && captionNode && findElement(captionNode, (child) => child.tagName === "a" && !findElement(child, isMedia))) {
        found("gallery-link", label);
      }
      // The gallery reads a number, or two with an x between them, as the image's size. A word joiner makes it text.
      if (isImage && /^\d+(?:x\d+)?$/.test(label)) shown[0] = withAlt(shown[0] as Element, `${label}\u2060`);
      const line = isImage ? shown : [...shown, ...(shown.length > 0 && caption.length > 0 ? [element("br", {}, [])] : []), ...caption];
      return line.length > 0 ? [element("p", {}, line)] : [];
    });
    if (images.length === 0) return [];
    const title = titleNode ? ` ${plainText(titleNode)}` : "";
    return [element("blockquote", {}, [element("p", {}, [inlineSource(`[!gallery]${title}`, "gallery")]), ...images])];
  }

  /** A caption as alt text: its lines side by side, without footnotes. */
  const captionText = (caption: ElementContent[]) =>
    plainText(element("p", {}, caption.filter((child) => !isElement(child) || child.tagName !== FOOTNOTE)
      .map((child) => (isElement(child) && child.tagName === "br" ? text(" ") : child))));

  // ---- Tables

  /** `node`'s content as one run of text, with a line break where a block began or ended. */
  function inlineContent(node: Element): ElementContent[] {
    const lines: ElementContent[][] = [[]];
    const collect = (child: ElementContent) => {
      if (isElement(child) && BLOCKS.has(child.tagName) && !isReference(child)) {
        lines.push([]);
        child.children.forEach(collect);
        lines.push([]);
      } else if (isElement(child) && UNWRAPPED.has(child.tagName) && !isFile(child) && findElement(child, ({ tagName }) => BLOCKS.has(tagName))) {
        child.children.forEach(collect);
      } else {
        lines.at(-1)!.push(...convert(child));
      }
    };
    node.children.forEach(collect);
    return lines.map(trimLine).filter((line) => line.length > 0)
      .flatMap((line, index) => (index === 0 ? line : [element("br", {}, []), ...line]));
  }

  /** Drops blanks and line breaks from both ends. */
  function trimLine(line: ElementContent[]): ElementContent[] {
    const empty = (child: ElementContent) => isBlank(child) || (isElement(child) && child.tagName === "br");
    const start = line.findIndex((child) => !empty(child));
    return start < 0 ? [] : line.slice(start, line.findLastIndex((child) => !empty(child)) + 1);
  }

  type Row = Element[];
  const rowsOf = (table: Element): Row[] =>
    table.children.filter(isElement)
      .flatMap((child) => (child.tagName === "tr" ? [child] : child.children.filter(isElement).filter(({ tagName }) => tagName === "tr")))
      .map((row) => row.children.filter(isElement).filter(({ tagName }) => tagName === "td" || tagName === "th"))
      .filter((row) => row.length > 0);

  const spans = (cell: Element) => Number(attribute(cell, "colSpan") ?? 1) > 1 || Number(attribute(cell, "rowSpan") ?? 1) > 1;

  /** Whether a Markdown table can say what this one says: one header row, and a line of text in each cell. */
  const fitsMarkdown = (rows: readonly Row[]) =>
    rows[0]?.every((cell) => cell.tagName === "th") === true &&
    rows.flat().every((cell) => !spans(cell) && !/background/i.test(attribute(cell, "style") ?? "") &&
      !findElement(cell, (child) => TOO_MUCH_FOR_A_CELL.has(child.tagName)));

  /** A Markdown table. Its cells hold one line, so breaks in them stay HTML. */
  function markdownTable([header = [], ...rows]: readonly ElementContent[][][], centred: boolean): Element {
    const width = Math.max(header.length, ...rows.map((row) => row.length));
    const cells = (row: ElementContent[][], tagName: string) =>
      Array.from({ length: width }, (_, index) => element(tagName, centred ? { align: "center" } : {},
        (row[index] ?? []).map((child) => (isElement(child) && child.tagName === "br" ? inlineSource("<br>", " ") : child))));
    return element("table", {}, [
      element("thead", {}, [element("tr", {}, cells(header, "th"))]),
      element("tbody", {}, rows.map((row) => element("tr", {}, cells(row, "td")))),
    ]);
  }

  const bold = (content: ElementContent[]) => (content.length > 0 ? [element("strong", {}, content)] : []);

  function table(node: Element): ElementContent[] {
    const rows = rowsOf(node);
    if (rows.length === 0) return [];
    if (!fitsMarkdown(rows)) {
      found("html-table");
      return blockHtml(node);
    }
    const caption = node.children.filter(isElement).find(({ tagName }) => tagName === "caption");
    return [
      ...(caption ? [element("p", {}, bold(inlineContent(caption)))] : []),
      markdownTable(rows.map((row, index) => row.map((cell) =>
        (index > 0 && cell.tagName === "th" ? bold(inlineContent(cell)) : inlineContent(cell)))),
      /text-align\s*:\s*center/i.test(attribute(node, "style") ?? "")),
    ];
  }

  /** Content the wiki lets readers fold. */
  function collapsible(node: Element): ElementContent[] {
    const caption = node.tagName === "table" ? node.children.filter(isElement).find(({ tagName }) => tagName === "caption") : undefined;
    const content = { ...node, children: node.children.filter((child) => child !== caption),
      properties: { ...node.properties, className: [] } };
    const summary = element("summary", {}, caption ? caption.children : [text(node.tagName === "table" ? "Table" : "Details")]);
    if (node.tagName === "table") found("html-table");
    return blockHtml(element("details", hasClass(node, "mw-collapsed") ? {} : { open: true }, [summary, content]));
  }

  /** A portable infobox as its images, then a table of its labels and values. */
  function infobox(node: Element): ElementContent[] {
    const images: ElementContent[] = [];
    let title: ElementContent[] = [];
    const rows: ElementContent[][][] = [];
    let heading: ElementContent[] | undefined;
    const addRow = (label: ElementContent[], value: ElementContent[]) => {
      if (heading) rows.push([bold(heading), []]);
      heading = undefined;
      rows.push([label, value]);
    };
    const part = (root: Element, name: string) => findElement(root, (child) => hasClass(child, name));
    const read = (child: Element) => {
      if (hasClass(child, "pi-title")) title = inlineContent(child);
      else if (hasClass(child, "pi-header")) heading = inlineContent(child);
      else if (hasClass(child, "pi-image") || hasClass(child, "pi-image-collection")) {
        images.push(...findElements(child, isMedia).flatMap((file) => {
          const shown = media(file, false, "", IMAGE_WIDTH);
          return shown.length > 0 ? [element("p", {}, shown)] : [];
        }));
      } else if (hasClass(child, "pi-data")) {
        const label = part(child, "pi-data-label"), value = part(child, "pi-data-value");
        addRow(label ? inlineContent(label) : [], value ? inlineContent(value) : []);
      } else if (hasClass(child, "pi-horizontal-group")) {
        const names = findElements(child, (cell) => hasClass(cell, "pi-data-label"));
        findElements(child, (cell) => hasClass(cell, "pi-data-value"))
          .forEach((value, index) => addRow(names[index] ? inlineContent(names[index]) : [], inlineContent(value)));
      } else if (hasClass(child, "pi-navigation")) addRow(inlineContent(child), []);
      else child.children.filter(isElement).forEach(read);
    };
    node.children.filter(isElement).forEach(read);
    // One whose values are fields by now may have a title left to show.
    return [...images, ...(rows.length > 0 || (mapped.has(node) && title.length > 0) ? [markdownTable([[title, []], ...rows], false)] : [])];
  }

  // ---- Everything else

  /** Writes `nodes` through `write` with any blanks around them moved outside, where Markdown needs them. */
  function withBlanksOutside(nodes: ElementContent[], write: (content: ElementContent[]) => ElementContent[]): ElementContent[] {
    const content = [...nodes];
    const [first] = content;
    if (first?.type === "text" && /^\s/.test(first.value)) {
      content[0] = text(first.value.trimStart());
      return [text(" "), ...withBlanksOutside(content.filter((node) => node.type !== "text" || node.value), write)];
    }
    const last = content.at(-1);
    if (last?.type === "text" && /\s$/.test(last.value)) {
      content[content.length - 1] = text(last.value.trimEnd());
      return [...withBlanksOutside(content.filter((node) => node.type !== "text" || node.value), write), text(" ")];
    }
    return write(content);
  }

  /** Inline formatting around words; around nothing but punctuation it would only confuse Markdown. */
  function formatted(node: Element, tagName: string): ElementContent[] {
    return withBlanksOutside(convertAll(node.children), (content) =>
      (content.some((child) => /[\p{L}\p{N}\p{S}]/u.test(plainText(element("span", {}, [child])))) || findElement(node, isMedia)
        ? [element(tagName, {}, content)]
        : content));
  }

  /** A wiki indents a paragraph with a definition list that defines nothing. */
  function definitions(node: Element): ElementContent[] {
    return node.children.filter(isElement).flatMap((child) => {
      if (child.tagName === "dt") return [element("p", {}, bold(inlineContent(child)))];
      return convertAll([element("div", {}, child.children)]);
    });
  }

  const LANGUAGE = /^(?:mw-highlight-lang-|lang-|language-)(.+)$/;
  function code(node: Element): ElementContent[] {
    const holder = findElements(body, (candidate) => candidate.children.includes(node))[0];
    const names = [node, ...(holder ? [holder] : [])].flatMap((candidate) => candidate.properties.className ?? []).map(String);
    const language = names.map((name) => LANGUAGE.exec(name)?.[1]).find(Boolean);
    let value = "";
    visit(node, (child) => {
      if (child.type === "text") value += child.value;
      else if (child.type === "element" && child.tagName === "br") value += "\n";
    });
    return [element("pre", {}, [element("code", language ? { className: [`language-${language}`] } : {}, [text(value)])])];
  }

  const DASH = /^\s*[-•]\s+/;
  const startsWithDash = (node: ElementContent | undefined) =>
    isElement(node) && node.tagName === "p" && node.children[0]?.type === "text" && DASH.test(node.children[0].value);

  /** Paragraphs in a row that each start with a dash are a list somebody typed by hand. */
  function gatherLists(nodes: ElementContent[]): ElementContent[] {
    const result: ElementContent[] = [];
    for (let index = 0; index < nodes.length; index++) {
      const items: Element[] = [];
      let next = index;
      for (; next < nodes.length && (startsWithDash(nodes[next]) || (items.length > 0 && isBlank(nodes[next]!))); next++) {
        if (startsWithDash(nodes[next])) items.push(nodes[next] as Element);
      }
      if (items.length < 2) {
        result.push(nodes[index]!);
        continue;
      }
      result.push(element("ul", {}, items.map((item) => {
        const [first, ...rest] = item.children;
        return element("li", {}, [text((first as { value: string }).value.replace(DASH, "")), ...rest]);
      })));
      index = next - 1;
    }
    return result;
  }

  const convertAll = (nodes: readonly ElementContent[]): ElementContent[] => gatherLists(nodes.flatMap(convert));

  function convert(node: ElementContent): ElementContent[] {
    if (node.type === "text") return [node];
    if (node.type !== "element" || DROPPED.has(node.tagName) || isHidden(node)) return [];
    if (isReference(node)) {
      const label = footnoteLabel(node);
      return label === undefined ? [] : [footnoteReference(label)];
    }
    if (isReferenceList(node)) return [element(REFERENCES, {}, [])];
    if (emptied.has(node)) return [];
    if (isInfobox(node)) return filledInfoboxes.has(node) ? fromFilled(node, infobox) : infobox(node);
    if (isGallery(node)) return gallery(node);
    if (node.tagName === "figure") return figure(node);
    if (isFile(node) && !findElement(node, isMedia)) {
      missingFile(node);
      return [];
    }
    if (hasClass(node, "mw-collapsible")) return collapsible(node);
    if (node.tagName === "table") return table(node);
    if (node.tagName === "dl") return definitions(node);
    if (node.tagName === "a") return link(node);
    if (isMedia(node)) return media(node, false);
    if (node.tagName === "iframe") return blockHtml(node);
    if (INLINE_HTML.has(node.tagName)) return plainText(node) || findElement(node, isMedia) ? inlineHtml(node) : [];
    if (EMPHASIS.has(node.tagName)) return formatted(node, node.tagName);
    if (["s", "strike", "del"].includes(node.tagName)) return formatted(node, "del");
    if (node.tagName === "tt") return [element("code", {}, node.children)];
    if (node.tagName === "pre") return code(node);
    if (UNWRAPPED.has(node.tagName)) return convertAll(node.children);
    const heading = HEADING.exec(node.tagName);
    if (heading) return [element(`h${Math.min(6, Number(heading[1]) + headingShift)}`, {}, convertAll(node.children))];
    return [element(node.tagName === "center" ? "div" : node.tagName, { ...node.properties, className: [] }, convertAll(node.children))];
  }

  // ---- The article

  /** Stands where the wiki listed its references; Svartz lists footnotes at the end of the page by itself. */
  const REFERENCES = "svartz-references";

  const filledInfoboxes = new Map<Element, Element>();
  if (filled) {
    const boxes = findElements(filled, isInfobox);
    findElements(body, isBlankInfobox).forEach((blank, index) => {
      const box = boxes[index];
      if (box) filledInfoboxes.set(blank, box);
    });
  }

  /** Reads the filled infobox that stands for `blank`, with its own numbering of footnotes. */
  function fromFilled(blank: Element, read: (box: Element) => ElementContent[]): ElementContent[] {
    notePrefix = FILLED;
    const content = read(filledInfoboxes.get(blank)!);
    notePrefix = "";
    return content;
  }

  // An infobox's headings become table rows, so they neither take a slug nor count for the shift.
  const headings: Element[] = [];
  const collectHeadings = (node: Element) => {
    if (isInfobox(node) || isHidden(node)) return;
    if (HEADING.test(node.tagName)) headings.push(node);
    node.children.filter(isElement).forEach(collectHeadings);
  };
  collectHeadings(body);
  /** The page's title is its only first-level heading, so an article that uses them moves down a level. */
  const headingShift = headings.some(({ tagName }) => tagName === "h1") ? 1 : 0;
  const headingSlugs = new Map<string, string>();
  const slugger = new GithubSlugger();
  for (const heading of headings) {
    const slug = slugger.slug(plainText(heading));
    for (const id of [heading, ...findElements(heading, () => true)].map((node) => attribute(node, "id"))) {
      if (id && !headingSlugs.has(id)) headingSlugs.set(id, slug);
    }
  }

  const userNamespace = wiki.namespaces.find(({ id }) => id === USER_NAMESPACE)?.name;
  /** Whose user page a link leads to. */
  function userName(link: Element): string | undefined {
    const address = readAddress(linkUrl(attribute(link, "href") ?? "") ?? "");
    // With a query it asks for something else, such as the page's history.
    const target = address?.title && (!address.hasQuery || hasClass(link, "new")) ? plan.find(address.title) : undefined;
    return target?.kind === "other" && target.title.startsWith(`${userNamespace}:`) ? wikilinkPart(target.title.slice(userNamespace!.length + 1)) : undefined;
  }

  /** A value of an infobox, piece by piece. */
  function piecesOf(node: Element): Piece[] {
    return node.children.flatMap((child): Piece[] => {
      if (child.type === "text") return [{ kind: "text", text: child.value.replace(/\s+/g, " ") }];
      if (!isElement(child) || DROPPED.has(child.tagName) || isHidden(child)) return [];
      const gap: Piece = { kind: "break", text: "" };
      if (child.tagName === "br") return [gap];
      if (isReference(child) || child.tagName === "table") return [{ kind: "other", text: isReference(child) ? "" : plainText(child) }];
      if (isMedia(child)) {
        const src = mediaSource(child), file = resourceFile(child);
        if (!src) return [];
        // The wiki shows a document as a picture of its first page. A field would get the document, and can't show that.
        const name = file ?? uploadedFile(wiki, src) ?? "";
        return [child.tagName === "img" && !/\.pdf$/i.test(name) ? { kind: "image", text: "", url: fileAddress(originalFile(src), file) } : { kind: "other", text: "", file: name }];
      }
      if (isFile(child) && !findElement(child, isMedia)) return [{ kind: "text", text: plainText(child).replace(/^[^:]+:/, "") }];
      if (child.tagName === "a" && !findElement(child, isMedia)) {
        const target = destination(child);
        // MediaWiki numbers a link without a label.
        const label = showsRefused(child) ? LEFT_OUT : plainText(child) || (target.kind === "url" ? target.url : "");
        const link = (to: Target): Piece[] => [{ kind: "link", text: label, to }];
        if (target.kind === "note") return link(target);
        if (target.kind === "unwritten") return link({ kind: "title", title: wikilinkPart(target.title) });
        const user = target.kind === "none" && target.isRefused ? undefined : userName(child);
        // Somebody's user page goes with the old wiki, and it's them that the link names.
        if (user !== undefined && plan.find(user).kind === "unwritten") return link({ kind: "title", title: user });
        // Only a web address is one that a field may hold.
        // When files come over, one of the wiki's own has another address here, and only the article can link to that.
        const isFileOf = target.kind === "url" && files !== undefined && (target.file ?? uploadedFile(wiki, target.url)) !== undefined;
        return link(target.kind === "url" && !isFileOf && /^https?:/i.test(target.url) ? { kind: "url", url: target.url } : { kind: "nowhere" });
      }
      const inside = piecesOf(child);
      return ["p", "div", "li", "dd", "dt", "h1", "h2", "h3", "h4", "h5", "h6"].includes(child.tagName) ? [gap, ...inside, gap] : inside;
    });
  }

  /** Infoboxes that a rule covers, and those of them with nothing left to show. */
  const mapped = new Set<Element>(), emptied = new Set<Element>();
  let fields: Fields = {};
  for (const infobox of findElements(body, isInfobox)) {
    const box = filledInfoboxes.get(infobox) ?? infobox;
    const { template, parameters } = infoboxSource(body, infobox);
    const rule = template === undefined ? undefined : ruleOf(template);
    if (!template || !rule) continue;
    const name = template.replace(/^[^:]+:/, "");
    if ("type" in fields || source.infoboxes?.raw) {
      // An article has one page type, and wikitext the wiki wouldn't render says nothing for sure.
      if ("type" in fields) found("unmapped-parameter", `${name}: a second infobox`);
      for (const node of findElements(box, (child) => attribute(child, UNSHOWN) !== undefined)) box.children = box.children.filter((child) => child !== node);
      continue;
    }
    const read = readInfobox(box, {
      rule, template: name, parameters, titles: [note.title, note.wikiTitle, ...(note.shownTitle ? [note.shownTitle] : [])], pieces: piecesOf, found,
      names: {
        findNote: (name) => {
          const target = plan.find(name);
          return target.kind === "note" && target.note !== note ? target.note : undefined;
        },
        mayLink: (name) => {
          const target = plan.find(name);
          return (target.kind === "unwritten" || (target.kind === "left-out" && !target.held)) && mayName(name);
        },
        mayName,
        isBlank: (word) => blank.has(word.toLowerCase()),
      },
    });
    fields = read.fields;
    mapped.add(box);
    if (read.isEmpty) emptied.add(infobox);
  }

  const converted = convertAll(body.children);
  const content = converted.filter((node, index) => {
    if (isElement(node) && node.tagName === REFERENCES) return false;
    if (!isElement(node) || !HEADING.test(node.tagName)) return true;
    // A heading over nothing but the wiki's list of references would stay behind empty.
    const after = converted.slice(index + 1).filter((next) => !isBlank(next));
    const isList = (next: ElementContent | undefined) => isElement(next) && next.tagName === REFERENCES;
    return !isList(after[0]) || !(after[1] === undefined || (isElement(after[1]) && HEADING.test(after[1].tagName)));
  });
  return { markdown: writeMarkdown(content, footnotes), fields, tags: [...tags], findings };
}
