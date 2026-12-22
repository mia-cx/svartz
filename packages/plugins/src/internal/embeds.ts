/** What the notes' `![[…]]` embeds and links name, for the steps that show one or need to know what the page shows for it. */
import type { PluginContext, ProcessedFile } from "@svartz/core";
import { createAssetResolver } from "./asset-references";
import { renderAssetEmbed, splitEmbedInner } from "./attachments";
import { buildSlugMap, resolveLink, type NoteLink } from "./resolve";
import { alternateNames } from "./routes";

/** An embed's parts, with the path of the attachment it names, or else the slug of the note; neither when it is missing. */
export interface Embed extends ReturnType<typeof splitEmbedInner> {
  readonly asset?: string;
  readonly note?: string;
}

export const isNote = ({ extension }: ProcessedFile): boolean => extension !== undefined && [".md", ".mdx", ".svx"].includes(extension);

/** Finds what links and embeds in `ctx`'s notes name, by the paths and slugs its files have now. */
export function targetFinder(ctx: PluginContext) {
  const notes = ctx.files.filter(isNote);
  const slugMap = buildSlugMap(notes.map((file) => ({ slug: file.slug, path: file.path, aliases: alternateNames(file.frontmatter, ctx.config.frontmatter.aliasesField) })));
  const slugs = notes.map((file) => file.slug);
  const asset = createAssetResolver(ctx.files.filter((file) => !isNote(file)));
  const note = (link: NoteLink, from: ProcessedFile): string | null => resolveLink(link, slugMap, slugs, ctx.config.linkResolution, from.slug, notes);
  return {
    asset,
    note,
    embed(inner: string, from: ProcessedFile): Embed {
      const parts = splitEmbedInner(inner);
      const path = asset(from, parts.target);
      return path ? { ...parts, asset: path } : { ...parts, note: note({ raw: inner, target: parts.target, type: "wikilink" }, from) ?? undefined };
    },
  };
}

/** What the page shows for an embed of a file that isn't there. */
export const missingEmbed = ({ alias, target }: Embed): string => `<p>${alias ?? target}</p>`;

/** How what the page shows for `embed` starts, for reading the line it is on: a note is a block, and gives no words. */
export const embedStart = (embed: Embed): string =>
  embed.asset ? renderAssetEmbed("", embed.asset, embed.alias) : embed.note ? "<div></div>" : missingEmbed(embed);
