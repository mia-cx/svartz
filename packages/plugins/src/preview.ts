/**
 * Renders a note's Markdown in the browser as the build would, for the submissions editor's Split mode: GitHub
 * Flavored Markdown, Obsidian's comments, highlights, callouts and tags, and links resolved against the published
 * notes and attachments. What only the build can do falls back: code stays unhighlighted, math and diagrams stay their
 * source, and a note embed shows its link without the note's body.
 *
 * Browser-safe: nothing here reads files or imports Node built-ins.
 */
import type { LinkResolutionStrategy } from "@svartz/core";
import { slug as slugOf } from "github-slugger";
import type { Root } from "hast";
import { toHtml } from "hast-util-to-html";
import { visit } from "unist-util-visit";
import { attachmentResolver, encodeAttachmentPath, renderAssetEmbed, splitEmbedInner, urlSuffix } from "./internal/attachments";
import remarkGfm from "./internal/gfm";
import { findLinkSpans, isOwnSection, linkLabelHtml, literalMarkdown, mediaEmbeds, replaceEmbeds, replaceHtmlNoteLinks } from "./internal/link-spans";
import { markdownProcessor } from "./internal/markdown-processor";
import { NOTE_BLOCK } from "./internal/embeds";
import { buildSlugMap, resolveLink, type NoteLink } from "./internal/resolve";
import { extractFrontmatter, linkedHeading, noteHeadings, type SectionLink } from "./internal/parse";
import { pathRoute, routeHref } from "./internal/routes";
import { transformMarkdown } from "./internal/ofm";
import { rehypeMedia } from "./media";

/** A published note a preview's links can name. */
export interface PreviewNote {
  readonly slug: string;
  /** Its file's path inside the vault, `.md` included. */
  readonly path: string;
  /** Its URL path below the deployment base, as the index lists it. */
  readonly href: string;
  readonly title: string;
  readonly aliases?: readonly string[];
}

export interface PreviewOptions {
  /** The notes links resolve to; any other link shows unresolved. */
  readonly notes: readonly PreviewNote[];
  readonly linkResolution: LinkResolutionStrategy;
  /** The previewed note's path inside the vault, `.md` included: relative links and `closest` resolve from it. */
  readonly path: string;
  /** SvelteKit's deployment base, which every link's URL starts with. */
  readonly base: string;
  /** The vault's mount path, `""` at the site's root: attachment URLs start with it. */
  readonly mountPath: string;
  /** The vault paths of the attachments the site publishes; links and embeds naming any other file stay unresolved. */
  readonly attachments: readonly string[];
  /** File names of `attachments` that unpublished files share too: as on the site, they never resolve by name alone. */
  readonly sharedNames?: readonly string[];
  /** The theme's tags route, as `theme.routes.tags`. */
  readonly tagsRoute?: string;
}

/** As `parse.ts` reads it: YAML or TOML between fences on the first line. */
const FRONTMATTER = /^(---|\+\+\+)\s*\r?\n([\s\S]*?)\r?\n\1\s*(?:\r?\n|$)/;
/** A URL with a scheme, or protocol-relative: it leaves the site. */
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;
/** The key a new, unpublished note goes by among the notes links resolve against; no slug contains a NUL. */
const NEW_NOTE = "\u0000new-note";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

/** The attachment a link target names: its vault path, and the URL the build publishes it at. */
type Attachment = (target: string) => { readonly path: string; readonly href: string } | undefined;

/**
 * `markdown` as the build hands it to the Markdown compiler, for a preview of the note `sourceSlug`. Links resolve from
 * `from.slug`, the note's key among `from.sources`, the notes plus a new note's own file.
 */
function prepare(
  markdown: string,
  options: PreviewOptions,
  sourceSlug: string,
  from: { readonly slug: string; readonly sources: readonly { readonly slug: string; readonly path: string }[] },
  attachment: Attachment,
  generated: Set<string>,
): string {
  const { notes, linkResolution, base } = options;
  // As in the build, a new note's own path names it: `[[Guides/Guides]]` in `Guides/Guides.md` is a link to itself.
  const slugMap = buildSlugMap(from.sources);
  const slugs = notes.map((note) => note.slug);
  const hrefs = new Map(notes.map((note) => [note.slug, note.href]));
  const resolve = (link: Pick<NoteLink, "target" | "type">) =>
    resolveLink({ raw: "", ...link }, slugMap, slugs, linkResolution, from.slug, from.sources);
  const source = mediaEmbeds(markdown.replace(FRONTMATTER, ""));
  // The note's own headings, as the build finds them. Another note's source isn't here, so its id is the words' own.
  const headings = noteHeadings(source, (inner) => {
    const { target, alias } = splitEmbedInner(inner);
    const asset = attachment(target);
    if (asset !== undefined) return renderAssetEmbed("", asset.path, alias);
    return resolve({ target, type: "wikilink" }) === null ? `<p>${alias ?? target}</p>` : NOTE_BLOCK;
  });
  const url = (slug: string, link: SectionLink) => {
    const { section } = link;
    const own = section && slug === sourceSlug ? linkedHeading(headings, link) : undefined;
    const href = `${base}${hrefs.get(slug)}${section ? `#${own ? own.id ?? "" : slugOf(section)}` : ""}`;
    generated.add(href);
    return href;
  };

  // core:parse-frontmatter, then core:resolve-links: attachments and published notes link, other wikilinks show
  // unresolved. Markdown links to attachments resolve with the page's other URLs, in renderPreview.
  const body = replaceHtmlNoteLinks(source, ({ target, section }) => {
    const slug = resolve({ target, type: "html" });
    return slug === null || slug === NEW_NOTE ? undefined : url(slug, { type: "html", section });
  });
  const linked = findLinkSpans(body).reduceRight((content, link) => {
    const own = isOwnSection(link) ? linkedHeading(headings, link) : undefined;
    const label = own && link.label === undefined ? literalMarkdown(own.text) : linkLabelHtml(link);
    if (own) return `${content.slice(0, link.start)}<a href="#${own.id ?? ""}">${label}</a>${content.slice(link.end)}`;
    const asset = link.type === "wikilink" ? attachment(link.section ? `${link.target}#${link.section}` : link.target)?.href : undefined;
    const slug = asset === undefined ? resolve(link) : null;
    // A link to the new note itself, wikilink or Markdown, shows unresolved: the build settles its URL only once it
    // is published.
    const self = slug === NEW_NOTE;
    const href = asset ?? (slug !== null && !self ? url(slug, link) : undefined);
    const html = href !== undefined
      ? `<a href="${escapeHtml(href)}">${label}</a>`
      : link.type === "wikilink" || self
      ? `<span class="svartz-unresolved-link" role="link" aria-disabled="true">${label}</span>`
      : undefined;
    return html === undefined ? content : content.slice(0, link.start) + html + content.slice(link.end);
  }, body);

  // core:transform-ofm, then core:transform-embeds without the embedded body, which only the build can read.
  const { content } = transformMarkdown(linked, sourceSlug, options.tagsRoute ?? "tags", false);
  return replaceEmbeds(content, (raw, inner) => {
    const { target, section, alias } = splitEmbedInner(inner);
    const asset = attachment(target);
    if (asset !== undefined) return renderAssetEmbed(asset.href, asset.path, alias);
    const slug = resolve({ target, type: "wikilink" });
    // An embed of the new note itself, like any unresolved embed, shows as written.
    if (slug === null || slug === NEW_NOTE) return `\`${raw}\``;
    const title = alias ?? notes.find((note) => note.slug === slug)!.title;
    return `<div class="svartz-embed" data-embed="${escapeHtml(slug)}"><p class="svartz-embed-source"><a href="${escapeHtml(url(slug, { type: "wikilink", section }))}">${escapeHtml(title)}</a></p></div>`;
  });
}

/**
 * The note's HTML, rendered from `markdown` (frontmatter and all) as the site would render its body. A URL naming one
 * of `options.attachments`, by the build's rules, links to where the build publishes it: `<base><mount>/<vault path>`.
 * Any other relative URL resolves from the note's page, as on the site.
 */
export async function renderPreview(markdown: string, options: PreviewOptions): Promise<string> {
  const { notes, path, base, mountPath } = options;
  const note = notes.find((candidate) => candidate.path === path);
  // A new note publishes where its path asks, `Guides/Guides.md` at its folder's URL, so URLs it makes start there.
  const sourceSlug = note?.slug ?? pathRoute(path);
  const resolveAttachment = attachmentResolver(options.attachments, options.sharedNames);
  // URLs the preview wrote itself: they name pages and attachments already, so the pass below leaves them alone.
  const generated = new Set<string>();
  const attachment: Attachment = (target) => {
    const asset = resolveAttachment(path, target);
    if (asset === undefined) return;
    const href = `${base}${mountPath}/${encodeAttachmentPath(asset)}${urlSuffix(target)}`;
    generated.add(href);
    return { path: asset, href };
  };

  const processor = markdownProcessor([remarkGfm], [[rehypeMedia, { root: `${base}${mountPath}` }]]);
  // A new note's file joins the sources links resolve from under a key no slug can be, so they resolve from its own
  // folder even when its path's slug names another note.
  const from = note ? { slug: note.slug, sources: notes } : { slug: NEW_NOTE, sources: [...notes, { slug: NEW_NOTE, path }] };
  const tree = await processor.run(processor.parse(prepare(markdown, options, sourceSlug, from, attachment, generated))) as Root;
  const page = new URL(`${base}${note?.href ?? routeHref(sourceSlug, mountPath)}`, "https://preview.invalid");
  visit(tree, "element", (node) => {
    for (const name of ["href", "src"] as const) {
      const value = node.properties[name];
      if (typeof value !== "string" || !value || value.startsWith("#") || generated.has(value) || EXTERNAL.test(value)) continue;
      const asset = attachment(value);
      if (asset !== undefined) {
        node.properties[name] = asset.href;
      } else if (!value.startsWith("/")) {
        const resolved = new URL(value, page);
        node.properties[name] = `${resolved.pathname}${resolved.search}${resolved.hash}`;
      }
    }
  });
  return toHtml(tree);
}

/**
 * The title `markdown` gives itself in the frontmatter field `titleField`, read as the build reads it; `undefined` when
 * it has none, or while its frontmatter can't be read, as halfway through typing.
 */
export function previewTitle(markdown: string, titleField = "title"): string | undefined {
  try {
    const title = extractFrontmatter(markdown).frontmatter?.[titleField];
    return typeof title === "string" && title ? title : undefined;
  } catch {
    return undefined;
  }
}
