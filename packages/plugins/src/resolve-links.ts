/**
 * core:resolve-links — resolve raw wikilinks/markdown links to canonical slugs.
 *
 * Precondition: allocateRoutes has assigned final slugs to published files.
 * Derives allSlugs from ctx.files.map(f => f.slug).
 *
 * Postcondition: every ProcessedFile has `links` containing resolved slug strings.
 */

import GithubSlugger from "github-slugger";
import { posix } from "node:path";
import { definePlugin, type PluginContext } from "@svartz/core";
import { createAssetResolver, referenceDefinitionSpans, roamMediaReferences } from "./internal/asset-references";
import { linkLabelHtml, replaceHtmlNoteLinks } from "./internal/link-spans";
import { findRawLinkSpans } from "./internal/parse";
import { resolveLink, buildSlugMap } from "./internal/resolve";
import { alternateNames, routeHref } from "./internal/routes";

const MARKDOWN_ASSET = /(!?\[[^\]]*\]\()([^\s)]+)(\))/g;
const HTML_ASSET = /(<(?:a|audio|iframe|img|source|video)\b[^>]*\b(?:href|src)\s*=\s*["'])([^"']+)(["'][^>]*>)/gi;

function isMarkdownFile(extension: string | undefined): boolean {
  return extension !== undefined && [".md", ".mdx", ".svx"].includes(extension);
}

function slugToRouteDirectory(slug: string): string {
  return slug === "index" ? "/" : `/${slug}/`;
}

function toRelativeNoteHref(
  sourceSlug: string,
  targetSlug: string,
  section?: string,
): string {
  const relative = posix.relative(
    slugToRouteDirectory(sourceSlug),
    slugToRouteDirectory(targetSlug),
  );
  const baseHref =
    relative.length === 0 ? "./" : relative.endsWith("/") ? relative : `${relative}/`;

  if (!section) return baseHref;
  const slugger = new GithubSlugger();
  return `${baseHref}#${slugger.slug(section)}`;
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

function preserveAssetSuffix(href: string, authoredTarget: string): string {
  return href + (/[?#].*$/.exec(authoredTarget)?.[0] ?? "");
}

/** Puts a link to `href` that shows `label`, which is HTML, in place of each `raw`. */
function replaceLinkMarkup(
  markdown: string,
  raw: string,
  href: string,
  label: string,
  type: "wikilink" | "markdown",
  roamReserved: boolean,
): string {
  return replaceAuthoredLinkMarkup(markdown, raw, type, `<a href="${escapeHtml(href)}">${label}</a>`, roamReserved);
}

function replaceAuthoredLinkMarkup(markdown: string, raw: string, type: "wikilink" | "markdown", html: string, roamReserved: boolean): string {
  let content = markdown;
  for (const replacement of findRawLinkSpans(markdown, raw, type, roamReserved).reverse()) {
    content = content.slice(0, replacement.start) + html + content.slice(replacement.end);
  }
  return content;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

function replaceMissingWikilink(markdown: string, raw: string, label: string, roamReserved: boolean): string {
  return replaceAuthoredLinkMarkup(markdown, raw, "wikilink",
    `<span class="svartz-unresolved-link" role="link" aria-disabled="true">${label}</span>`, roamReserved);
}

/**
 * The note a wikilink target names from anywhere in the vault, as `core:resolve-links` resolves it, or null. A
 * target that `closest` would settle by the linking note's folder names no note here.
 */
export function wikilinkResolver(ctx: PluginContext): (target: string) => string | null {
  const notes = ctx.files.filter((file) => isMarkdownFile(file.extension));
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
      const strategy = ctx.config.linkResolution;
      const noteFiles = ctx.files.filter((file) => isMarkdownFile(file.extension));
      const allSlugs = noteFiles.map((f) => f.slug);
      const assetFiles = ctx.files.filter((file) => !isMarkdownFile(file.extension));

      const slugSources = noteFiles.map((file) => {
        const aliases = alternateNames(file.frontmatter, ctx.config.frontmatter.aliasesField);
        return { slug: file.slug, path: file.path, aliases };
      });

      const slugMap = buildSlugMap(slugSources);
      const resolveAsset = createAssetResolver(assetFiles);
      const roamMedia = ctx.meta.get("svartz:roamMedia") === true;

      for (const file of ctx.files) {
        if (!isMarkdownFile(file.extension)) {
          file.links = [];
          continue;
        }

        const resolved = new Set<string>();
        const linkTargets: Record<string, string> = {};
        let rewrittenContent = file.content;
        if (roamMedia) {
          for (const reference of roamMediaReferences(file.content).reverse()) {
            const assetPath = resolveAsset(file, reference.target);
            if (!assetPath) continue;
            rewrittenContent = rewrittenContent.slice(0, reference.start) +
              preserveAssetSuffix(toRelativeAssetHref(file.slug, assetPath), reference.target) +
              rewrittenContent.slice(reference.end);
          }
        }
        for (const reference of referenceDefinitionSpans(rewrittenContent).reverse()) {
          const assetPath = resolveAsset(file, reference.target);
          if (!assetPath) continue;
          rewrittenContent = rewrittenContent.slice(0, reference.start) +
            preserveAssetSuffix(toRelativeAssetHref(file.slug, assetPath), reference.target) +
            rewrittenContent.slice(reference.end);
        }
        rewrittenContent = rewrittenContent.replace(
          MARKDOWN_ASSET,
          (raw, start: string, target: string, end: string) => {
            const assetPath = resolveAsset(file, target);
            return assetPath
              ? `${start}${preserveAssetSuffix(toRelativeAssetHref(file.slug, assetPath), target)}${end}`
              : raw;
          },
        );
        rewrittenContent = rewrittenContent.replace(
          HTML_ASSET,
          (raw, start: string, target: string, end: string) => {
            const assetPath = resolveAsset(file, target);
            return assetPath
              ? `${start}${preserveAssetSuffix(toRelativeAssetHref(file.slug, assetPath), target)}${end}`
              : raw;
          },
        );

        rewrittenContent = replaceHtmlNoteLinks(rewrittenContent, ({ target, section }) => {
          const slug = resolveLink({ raw: "", target, type: "html" }, slugMap, allSlugs, strategy, file.slug, noteFiles);
          return slug === null ? undefined : toRelativeNoteHref(file.slug, slug, section);
        });

        for (const rawLink of file.rawLinks ?? []) {
          const assetPath = resolveAsset(file, rawLink.target);
          const label = linkLabelHtml(rawLink);

          if (assetPath) {
            rewrittenContent = replaceLinkMarkup(
              rewrittenContent,
              rawLink.raw,
              preserveAssetSuffix(toRelativeAssetHref(file.slug, assetPath),
                rawLink.target + (rawLink.section ? `#${rawLink.section}` : "")),
              label,
              rawLink.type,
              roamMedia,
            );
            continue;
          }

          const target = resolveLink(
            rawLink,
            slugMap,
            allSlugs,
            strategy,
            file.slug,
            noteFiles,
          );
          if (target !== null) {
            resolved.add(target);
            linkTargets[rawLink.raw] = routeHref(target, ctx.config.mountPath);
            rewrittenContent = replaceLinkMarkup(
              rewrittenContent,
              rawLink.raw,
              toRelativeNoteHref(file.slug, target, rawLink.section),
              label,
              rawLink.type,
              roamMedia,
            );
          } else if (rawLink.type === "wikilink") {
            rewrittenContent = replaceMissingWikilink(rewrittenContent, rawLink.raw, label, roamMedia);
          }
        }

        file.links = [...resolved];
        file.linkTargets = linkTargets;
        file.content = rewrittenContent;
      }
    },
    options: { fatal: true },
  },
}));

export const RESOLVE_LINKS_ID = "core:resolve-links" as const;
