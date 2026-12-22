import GithubSlugger from "github-slugger";
import { posix } from "node:path";
import { definePlugin } from "@svartz/core";
import { encodeAttachmentPath, renderAssetEmbed } from "./internal/attachments";
import { embedStart, isNote, missingEmbed, targetFinder } from "./internal/embeds";
import { hiddenSlugs } from "./internal/routes";
import { linkLabelHtml, replaceEmbeds, replaceHtmlNoteLinks } from "./internal/link-spans";
import { extractSectionMarkdown, findWikilinkSpans, pageHeadings, type PositionedLink } from "./internal/parse";
import { transformMarkdown } from "./transform-ofm";

function routeDirectoryForSlug(slug: string): string {
  return slug === "index" ? "/" : `/${slug}/`;
}

function relativeHref(sourceSlug: string, targetPath: string): string {
  const relative = posix.relative(routeDirectoryForSlug(sourceSlug), targetPath);
  return relative.length === 0 ? "./" : relative;
}

/** The id the page gives a heading that says `section`. */
const sectionId = (section: string | undefined): string | undefined => (section ? new GithubSlugger().slug(section) : undefined);

/** The address of a note, or of its heading with the id `heading`, seen from the note at `sourceSlug`. */
function relativeNoteHref(
  sourceSlug: string,
  targetSlug: string,
  heading?: string,
): string {
  const basePath = targetSlug === "index" ? "/" : `/${targetSlug}/`;
  const baseHref = relativeHref(sourceSlug, basePath);
  if (!heading) return baseHref.endsWith("/") ? baseHref : `${baseHref}/`;

  const normalizedBase =
    baseHref === "./" ? baseHref : baseHref.endsWith("/") ? baseHref : `${baseHref}/`;
  return `${normalizedBase}#${heading}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

/** An attachment embed in the note at `sourceSlug`, linking the attachment relative to the note's page. */
function embedAsset(sourceSlug: string, assetPath: string, alias: string | undefined): string {
  return renderAssetEmbed(encodeAttachmentPath(relativeHref(sourceSlug, `/${assetPath}`)), assetPath, alias);
}

export const transformEmbeds = definePlugin(() => ({
  id: "core:transform-embeds",

  transformEmbeds: {
    run(ctx) {
      const noteFiles = ctx.files.filter(isNote);
      const find = targetFinder(ctx);
      const sourceBodies =
        (ctx.meta.get("sourceBodies") as Map<string, string> | undefined) ?? new Map();
      const routes = ctx.config.theme.routes as { tags?: string } | undefined;
      const tagsRoute = routes?.tags ?? "tags";
      const hidden = hiddenSlugs(ctx.files);
      const noteBySlug = new Map(noteFiles.map((file) => [file.slug, file] as const));
      // As the contents list reads them, before an embed brings a note its own.
      const contents = new Map(noteFiles.map((file) => [file.slug, file.content] as const));

      const expandEmbed = (
        sourceSlug: string,
        sourceGroup: string | undefined,
        targetSlug: string,
        section: string | undefined,
        alias: string | undefined,
        seen: Set<string>,
        hostTags: Set<string>,
      ): string => {
        const target = noteBySlug.get(targetSlug);
        if (target?.protection && target.protection.group !== sourceGroup) {
          const title = target.protection.hidden
            ? "Locked note"
            : String(target.frontmatter?.[ctx.config.frontmatter.titleField] ?? targetSlug);
          return `<div class="svartz-embed svartz-embed-locked" data-svartz-locked><a href="${relativeNoteHref(sourceSlug, targetSlug, sectionId(section))}">${escapeHtml(alias ?? title)}</a></div>`;
        }

        const visitKey = `${targetSlug}#${section ?? ""}`;
        if (seen.has(visitKey)) {
          return `<p><a href="${relativeNoteHref(sourceSlug, targetSlug, sectionId(section))}">${alias ?? targetSlug}</a></p>`;
        }

        seen.add(visitKey);
        const targetSource = sourceBodies.get(noteBySlug.get(targetSlug)?.path ?? "") ?? noteBySlug.get(targetSlug)?.content;
        if (!targetSource) {
          return `<p><a href="${relativeNoteHref(sourceSlug, targetSlug, sectionId(section))}">${alias ?? targetSlug}</a></p>`;
        }

        const from = noteBySlug.get(targetSlug)!;
        const shown = section
          ? extractSectionMarkdown(targetSource, sectionId(section)!, pageHeadings(contents.get(targetSlug)!, (inner) => embedStart(find.embed(inner, from))), from.extension === ".svx")
          : undefined;

        // Seen from the page that shows it, before a nested embed adds links of its own.
        const placed = replaceHtmlNoteLinks(shown?.markdown ?? targetSource, (link) => {
          const resolved = find.note({ raw: "", target: link.target, type: "html" }, from);
          return resolved === null ? undefined : relativeNoteHref(sourceSlug, resolved, sectionId(link.section));
        });

        const expanded = replaceEmbeds(placed, (_raw, inner) => {
          const embed = find.embed(inner, from);
          if (embed.asset) return embedAsset(sourceSlug, embed.asset, embed.alias);
          if (!embed.note) return missingEmbed(embed);

          return expandEmbed(
            sourceSlug,
            sourceGroup,
            embed.note,
            embed.section,
            embed.alias,
            new Set(seen),
            hostTags,
          );
        });

        // The target's raw source skipped link resolution and the OFM transforms; apply both here.
        // Spans come from parsed Markdown, so code, escapes, and raw HTML keep their wikilink text.
        const linkHtml = (link: PositionedLink) => {
          const label = linkLabelHtml(link);
          const assetPath = find.asset(from, link.target);
          if (assetPath) return `<a href="${relativeHref(sourceSlug, `/${assetPath}`)}">${label}</a>`;
          const resolved = find.note(link, from);
          return resolved ? `<a href="${relativeNoteHref(sourceSlug, resolved, sectionId(link.section))}">${label}</a>` : label;
        };
        const linked = findWikilinkSpans(expanded).reduceRight(
          (markdown, link) => markdown.slice(0, link.start) + linkHtml(link) + markdown.slice(link.end),
          expanded,
        );
        const tagged = transformMarkdown(linked, sourceSlug, tagsRoute, false, hidden);
        for (const tag of tagged.tags) hostTags.add(tag);

        return [
          `<div class="svartz-embed" data-embed="${targetSlug}">`,
          `<p class="svartz-embed-source"><a href="${relativeNoteHref(sourceSlug, targetSlug, shown ? shown.id : sectionId(section))}">${alias ?? noteBySlug.get(targetSlug)?.frontmatter?.[ctx.config.frontmatter.titleField] ?? targetSlug}</a></p>`,
          "",
          tagged.content,
          "",
          "</div>",
        ].join("\n");
      };

      for (const file of noteFiles) {
        const hostTags = new Set(file.inlineTags ?? []);
        file.content = replaceEmbeds(file.content, (_raw, inner) => {
          const embed = find.embed(inner, file);
          if (embed.asset) return embedAsset(file.slug, embed.asset, embed.alias);
          if (!embed.note) return missingEmbed(embed);

          return expandEmbed(
            file.slug,
            file.protection?.group,
            embed.note,
            embed.section,
            embed.alias,
            new Set([file.slug]),
            hostTags,
          );
        });
        file.inlineTags = [...hostTags];
      }
    },
    options: { fatal: true },
  },
}));

export const TRANSFORM_EMBEDS_ID = "core:transform-embeds" as const;
