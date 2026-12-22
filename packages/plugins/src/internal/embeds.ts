/** What the notes' `![[…]]` embeds and links name, for the steps that show one or need to know what the page shows for it. */
import type { PluginContext, ProcessedFile, RawLink } from "@svartz/core";
import GithubSlugger from "github-slugger";
import { createAssetResolver } from "./asset-references";
import { renderAssetEmbed, splitEmbedInner } from "./attachments";
import { isOwnSection, linkLabelHtml, literalMarkdown, wikilinkLabel } from "./link-spans";
import { linkedHeading, noteHeadings, type NoteHeading, type SectionLink } from "./parse";
import { buildSlugMap, resolveLink, type NoteLink } from "./resolve";
import { alternateNames } from "./routes";

/** An embed's parts, with the path of the attachment it names, or else the slug of the note; neither when it is missing. */
export interface Embed extends ReturnType<typeof splitEmbedInner> {
  readonly asset?: string;
  readonly note?: string;
}

export const isNote = ({ extension }: ProcessedFile): boolean => extension !== undefined && [".md", ".mdx", ".svx"].includes(extension);

/** The slug a heading's words have as a link names them. */
export const sectionSlug = (section: string): string => new GithubSlugger().slug(section);

/**
 * Finds what links and embeds in `ctx`'s notes name: attachments, notes and the headings in them. It reads the files
 * as they are now, and headings from the notes' sources, so every step finds the same ones.
 */
export function targetFinder(ctx: PluginContext) {
  const notes = ctx.files.filter(isNote);
  const slugMap = buildSlugMap(notes.map((file) => ({ slug: file.slug, path: file.path, aliases: alternateNames(file.frontmatter, ctx.config.frontmatter.aliasesField) })));
  const slugs = notes.map((file) => file.slug);
  const bodies = ctx.meta.get("sourceBodies") as ReadonlyMap<string, string> | undefined;
  const sources = new Map(notes.map((file) => [file.slug, { file, markdown: bodies?.get(file.path) ?? file.content }] as const));
  const read = new Map<string, readonly NoteHeading[]>();
  const asset = createAssetResolver(ctx.files.filter((file) => !isNote(file)));
  const note = (link: NoteLink, from: ProcessedFile): string | null => resolveLink(link, slugMap, slugs, ctx.config.linkResolution, from.slug, notes);
  const embed = (inner: string, from: ProcessedFile): Embed => {
    const parts = splitEmbedInner(inner);
    const path = asset(from, parts.target);
    return path ? { ...parts, asset: path } : { ...parts, note: note({ raw: inner, target: parts.target, type: "wikilink" }, from) ?? undefined };
  };
  /** The headings of the note at `slug`. */
  const headings = (slug: string): readonly NoteHeading[] => {
    const known = read.get(slug);
    if (known) return known;
    const { file, markdown } = sources.get(slug)!;
    const found = noteHeadings(markdown, (inner) => embedStandIn(embed(inner, file)), file.extension === ".svx");
    read.set(slug, found);
    return found;
  };
  /** The heading that `link` names in the note at `slug`. A locked note tells nobody outside its group which it has. */
  const heading = (slug: string, link: SectionLink, from: ProcessedFile): NoteHeading | undefined => {
    const lock = sources.get(slug)?.file.protection;
    return lock && lock.group !== from.protection?.group ? undefined : linkedHeading(headings(slug), link);
  };
  /** The id to link to for the section `link` names in the note at `slug`: the heading's own, or else what the words would have. */
  const anchor = (slug: string, link: SectionLink, from: ProcessedFile): string | undefined => {
    if (!link.section) return undefined;
    const found = heading(slug, link, from);
    return found ? found.id : sectionSlug(link.section);
  };
  /** The words of the heading that `link` names on its own page, when it has no label to show instead. */
  const ownWords = (link: RawLink, from: ProcessedFile): string | undefined => {
    const own = isOwnSection(link) && link.label === undefined ? heading(from.slug, link, from) : undefined;
    return own && literalMarkdown(own.text);
  };
  return {
    asset, note, embed, headings, heading, anchor,
    /** What a page shows for `link`, to stand between HTML tags in Markdown. */
    label: (link: RawLink, from: ProcessedFile): string => ownWords(link, from) ?? linkLabelHtml(link),
    /** What a Markdown copy shows for the wikilink `link`. */
    words: (link: RawLink, from: ProcessedFile): string => ownWords(link, from) ?? wikilinkLabel(link),
  };
}

/** What the page shows for an embed of a file that isn't there. */
export const missingEmbed = ({ alias, target }: Embed): string => `<p>${alias ?? target}</p>`;

/** What the page shows for a note, for reading the line it is on: a block without words, which ends that line. */
export const NOTE_BLOCK = "<div>\n\n</div>";
/** What the page shows for `embed`, for reading the line it is on. */
export const embedStandIn = (embed: Embed): string =>
  embed.asset ? renderAssetEmbed("", embed.asset, embed.alias) : embed.note ? NOTE_BLOCK : missingEmbed(embed);
