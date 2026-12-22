/**
 * core:resolve-links — resolve raw wikilinks/markdown links to canonical slugs.
 *
 * Precondition: allocateRoutes has assigned final slugs to published files.
 * Derives allSlugs from ctx.files.map(f => f.slug).
 *
 * Postcondition: every ProcessedFile has `links` containing resolved slug strings.
 */

import { posix } from "node:path";
import { definePlugin, type PluginContext, type RawLink } from "@svartz/core";
import { referenceDefinitionSpans, roamMediaReferences } from "./internal/asset-references";
import { urlSuffix } from "./internal/attachments";
import { isNote, targetFinder } from "./internal/embeds";
import { findLinkSpans, isOwnSection, replaceHtmlNoteLinks } from "./internal/link-spans";
import { resolveLink, buildSlugMap } from "./internal/resolve";
import { alternateNames, routeHref } from "./internal/routes";
import { replaceSpans, tagSpans } from "./internal/spans";

const MARKDOWN_ASSET = /(\[[^[\]]*\]\()((?:(?!\]\()[^\s)])+)(\))/g;
const ASSET_TAGS = "a|audio|iframe|img|source|video";
const HTML_ASSET = /(\b(?:href|src)\s*=\s*["'])([^"']+)["']/gi;

function slugToRouteDirectory(slug: string): string {
  return slug === "index" ? "/" : `/${slug}/`;
}

function toRelativeNoteHref(
  sourceSlug: string,
  targetSlug: string,
  heading?: string,
): string {
  const relative = posix.relative(
    slugToRouteDirectory(sourceSlug),
    slugToRouteDirectory(targetSlug),
  );
  const baseHref =
    relative.length === 0 ? "./" : relative.endsWith("/") ? relative : `${relative}/`;

  return heading ? `${baseHref}#${heading}` : baseHref;
}

function toRelativeAssetHref(sourceSlug: string, assetPath: string): string {
  const relative = posix.relative(
    slugToRouteDirectory(sourceSlug),
    `/${assetPath}`,
  );
  return relative.length === 0
    ? "./"
    : relative.split("/").map(encodeURIComponent).join("/");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

/**
 * The note a wikilink target names from anywhere in the vault, as `core:resolve-links` resolves it, or null. A
 * target that `closest` would settle by the linking note's folder names no note here.
 */
export function wikilinkResolver(ctx: PluginContext): (target: string) => string | null {
  const notes = ctx.files.filter(isNote);
  const slugMap = buildSlugMap(notes.map((file) => ({
    slug: file.slug,
    path: file.path,
    aliases: alternateNames(file.frontmatter, ctx.config.frontmatter.aliasesField),
  })));
  const allSlugs = notes.map((file) => file.slug);
  return (target) => resolveLink({ raw: "", target, type: "wikilink" }, slugMap, allSlugs, "absolute", "", notes);
}

export const resolveLinks = definePlugin(() => ({
  id: "core:resolve-links",

  resolveLinks: {
    run(ctx) {
      const find = targetFinder(ctx);
      const roamMedia = ctx.meta.get("svartz:roamMedia") === true;

      for (const file of ctx.files) {
        if (!isNote(file)) {
          file.links = [];
          continue;
        }

        const resolved = new Set<string>();
        const linkTargets: Record<string, string> = {};
        let rewrittenContent = file.content;
        if (roamMedia) {
          for (const reference of roamMediaReferences(file.content).reverse()) {
            const assetPath = find.asset(file, reference.target);
            if (!assetPath) continue;
            rewrittenContent = rewrittenContent.slice(0, reference.start) +
              toRelativeAssetHref(file.slug, assetPath) + urlSuffix(reference.target) +
              rewrittenContent.slice(reference.end);
          }
        }
        for (const reference of referenceDefinitionSpans(rewrittenContent).reverse()) {
          const assetPath = find.asset(file, reference.target);
          if (!assetPath) continue;
          rewrittenContent = rewrittenContent.slice(0, reference.start) +
            toRelativeAssetHref(file.slug, assetPath) + urlSuffix(reference.target) +
            rewrittenContent.slice(reference.end);
        }
        rewrittenContent = rewrittenContent.replace(
          MARKDOWN_ASSET,
          (raw, start: string, target: string, end: string) => {
            const assetPath = find.asset(file, target);
            return assetPath
              ? `${start}${toRelativeAssetHref(file.slug, assetPath) + urlSuffix(target)}${end}`
              : raw;
          },
        );
        rewrittenContent = replaceSpans(rewrittenContent, tagSpans(rewrittenContent, ASSET_TAGS), (tag) => {
          const attribute = [...tag.matchAll(HTML_ASSET)].at(-1);
          const target = attribute?.[2];
          const assetPath = target && find.asset(file, target);
          if (!assetPath) return tag;
          const start = attribute.index + attribute[1]!.length;
          return `${tag.slice(0, start)}${toRelativeAssetHref(file.slug, assetPath) + urlSuffix(target)}${tag.slice(start + target.length)}`;
        });

        rewrittenContent = replaceHtmlNoteLinks(rewrittenContent, ({ target, section }) => {
          const slug = find.note({ raw: "", target, type: "html" }, file);
          return slug === null ? undefined : toRelativeNoteHref(file.slug, slug, find.anchor(slug, { type: "html", section }, file));
        });

        /** What takes the place of each link, by how it is written. */
        const shown = new Map<string, string>();
        const show = ({ type, raw }: RawLink, html: string) => void shown.set(`${type} ${raw}`, html);
        for (const rawLink of file.rawLinks ?? []) {
          const assetPath = find.asset(file, rawLink.target);
          const label = find.label(rawLink, file);
          const linkTo = (href: string) => show(rawLink, `<a href="${escapeHtml(href)}">${label}</a>`);

          if (assetPath) {
            linkTo(toRelativeAssetHref(file.slug, assetPath) + urlSuffix(rawLink.target + (rawLink.section ? `#${rawLink.section}` : "")));
            continue;
          }

          if (isOwnSection(rawLink) && find.heading(file.slug, rawLink, file)) {
            // The page doesn't count as one that links to itself.
            linkTargets[rawLink.raw] = routeHref(file.slug, ctx.config.mountPath);
            linkTo(`#${find.anchor(file.slug, rawLink, file) ?? ""}`);
            continue;
          }

          const target = find.note(rawLink, file);
          if (target !== null) {
            resolved.add(target);
            linkTargets[rawLink.raw] = routeHref(target, ctx.config.mountPath);
            linkTo(toRelativeNoteHref(file.slug, target, find.anchor(target, rawLink, file)));
          } else if (rawLink.type === "wikilink") {
            show(rawLink, `<span class="svartz-unresolved-link" role="link" aria-disabled="true">${label}</span>`);
          }
        }
        const links = shown.size ? findLinkSpans(rewrittenContent, roamMedia).filter(({ type, raw }) => shown.has(`${type} ${raw}`)) : [];
        rewrittenContent = replaceSpans(rewrittenContent, links, (_raw, { type, raw }) => shown.get(`${type} ${raw}`)!);

        file.links = [...resolved];
        file.linkTargets = linkTargets;
        file.content = rewrittenContent;
      }
    },
    options: { fatal: true },
  },
}));

export const RESOLVE_LINKS_ID = "core:resolve-links" as const;
