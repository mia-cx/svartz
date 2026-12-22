import { posix } from "node:path";
import { definePlugin } from "@svartz/core";
import { selfContained } from "./internal/agent-markdown";
import { encodeAttachmentPath, renderAssetEmbed, urlSuffix } from "./internal/attachments";
import { isNote, missingEmbed, targetFinder } from "./internal/embeds";
import { embedScope } from "./internal/footnotes";
import { DEEPEST, nestsTooDeeply } from "./internal/nesting";
import { hiddenSlugs } from "./internal/routes";
import { findLinkSpans, isOwnSection, replaceEmbeds, replaceHtmlNoteLinks, type PositionedLink } from "./internal/link-spans";
import { sectionMarkdown } from "./internal/parse";
import { replaceSpans } from "./internal/spans";
import { transformMarkdown } from "./transform-ofm";

function routeDirectoryForSlug(slug: string): string {
  return slug === "index" ? "/" : `/${slug}/`;
}

function relativeHref(sourceSlug: string, targetPath: string): string {
  const relative = posix.relative(routeDirectoryForSlug(sourceSlug), targetPath);
  return relative.length === 0 ? "./" : relative;
}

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

      /** How many embeds may hold each other. A link stands in for one below that. */
      let embedLevels = DEEPEST;

      const expandEmbed = (
        sourceSlug: string,
        sourceGroup: string | undefined,
        targetSlug: string,
        section: string | undefined,
        alias: string | undefined,
        seen: Set<string>,
        hostTags: Set<string>,
        scoped: (markdown: string) => string,
      ): string => {
        const from = noteBySlug.get(targetSlug)!;
        const source = noteBySlug.get(sourceSlug)!;
        const target = noteBySlug.get(targetSlug);
        const address = escapeHtml(relativeNoteHref(sourceSlug, targetSlug, find.anchor(targetSlug, { type: "wikilink", section }, source)));
        if (target?.protection && target.protection.group !== sourceGroup) {
          const title = target.protection.hidden
            ? "Locked note"
            : String(target.frontmatter?.[ctx.config.frontmatter.titleField] ?? targetSlug);
          return `<div class="svartz-embed svartz-embed-locked" data-svartz-locked><a href="${address}">${escapeHtml(alias ?? title)}</a></div>`;
        }

        const visitKey = `${targetSlug}#${section ?? ""}`;
        if (seen.has(visitKey) || seen.size > embedLevels) {
          return `<p><a href="${address}">${alias ?? targetSlug}</a></p>`;
        }

        seen.add(visitKey);
        const targetSource = sourceBodies.get(noteBySlug.get(targetSlug)?.path ?? "") ?? noteBySlug.get(targetSlug)?.content;
        if (!targetSource) {
          return `<p><a href="${address}">${alias ?? targetSlug}</a></p>`;
        }

        const heading = section ? find.heading(targetSlug, { type: "wikilink", section }, from) : undefined;

        // Seen from the page that shows it.
        const placed = replaceHtmlNoteLinks(heading ? sectionMarkdown(targetSource, find.headings(targetSlug), heading, from.extension === ".svx") : targetSource, (link) => {
          const resolved = find.note({ raw: "", target: link.target, type: "html" }, from);
          return resolved === null ? undefined : relativeNoteHref(sourceSlug, resolved, find.anchor(resolved, { type: "html", section: link.section }, from));
        });

        // The target's raw source skipped link resolution and the OFM transforms; apply both here.
        // Spans come from parsed Markdown, so code, escapes, and raw HTML keep their wikilink text.
        /** Where `link` leads from the page that shows it, or nothing when that is nowhere. */
        const linkHref = (link: PositionedLink): string | undefined => {
          if (isOwnSection(link)) return find.heading(targetSlug, link, from) && relativeNoteHref(sourceSlug, targetSlug, find.anchor(targetSlug, link, from));
          // A Markdown link to a place on its own page names the id itself.
          if (!link.target) return link.section && relativeNoteHref(sourceSlug, targetSlug, link.section);
          const assetPath = find.asset(from, link.target);
          if (assetPath) return relativeHref(sourceSlug, `/${assetPath}`) + urlSuffix(link.section ? `${link.target}#${link.section}` : link.target);
          const resolved = find.note(link, from);
          return resolved ? relativeNoteHref(sourceSlug, resolved, find.anchor(resolved, link, from)) : undefined;
        };
        const linked = replaceSpans(placed, findLinkSpans(placed), (raw, link) => {
          const href = linkHref(link);
          if (link.type === "markdown") {
            // It keeps its label and title.
            const { start, end } = link.destination ?? link;
            return href && link.destination ? raw.slice(0, start - link.start) + href.replace(/[\s()<>]/g, (character) => `%${character.charCodeAt(0).toString(16).padStart(2, "0")}`) + raw.slice(end - link.start) : raw;
          }
          const label = find.label(link, from);
          return href ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
        });

        // After the links, since those of a nested embed already lead where their own note says.
        const expanded = replaceEmbeds(linked, (_raw, inner) => {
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
            scoped,
          );
        });
        const tagged = transformMarkdown(expanded, sourceSlug, tagsRoute, false, hidden);
        for (const tag of tagged.tags) hostTags.add(tag);

        return [
          `<div class="svartz-embed" data-embed="${escapeHtml(targetSlug)}">`,
          `<p class="svartz-embed-source"><a href="${address}">${alias ?? noteBySlug.get(targetSlug)?.frontmatter?.[ctx.config.frontmatter.titleField] ?? targetSlug}</a></p>`,
          "",
          scoped(tagged.content),
          "",
          "</div>",
        ].join("\n");
      };

      for (const file of noteFiles) {
        const written = file.content.toLowerCase();
        let embeds = 0;
        /** An embedded note's Markdown with labels that no other note on the page has, the page's own included. */
        const scoped = (markdown: string): string => {
          // mdsvex has no footnotes: it reads one as a link, and would show the longer label.
          if (file.extension === ".svx") return markdown;
          do embeds++; while (written.includes(`${embedScope(embeds)}:`));
          return selfContained(markdown, embedScope(embeds));
        };
        let hasNotes = false;
        const fill = () => {
          const hostTags = new Set(file.inlineTags ?? []);
          const content = replaceEmbeds(file.content, (_raw, inner) => {
            const embed = find.embed(inner, file);
            if (embed.asset) return embedAsset(file.slug, embed.asset, embed.alias);
            if (!embed.note) return missingEmbed(embed);

            hasNotes = true;
            return expandEmbed(
              file.slug,
              file.protection?.group,
              embed.note,
              embed.section,
              embed.alias,
              new Set([file.slug]),
              hostTags,
              scoped,
            );
          });
          return { content, inlineTags: [...hostTags] };
        };
        embedLevels = DEEPEST;
        let filled = fill();
        if (hasNotes && file.extension !== ".svx" && nestsTooDeeply(filled.content)) {
          console.warn(`[svartz:nesting] ${file.path} would be nested too deeply with the notes it embeds, so it links to them`);
          embedLevels = 0;
          filled = fill();
        }
        Object.assign(file, filled);
      }
    },
    options: { fatal: true },
  },
}));

export const TRANSFORM_EMBEDS_ID = "core:transform-embeds" as const;
