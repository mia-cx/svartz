/**
 * core:index — single canonical index artifact producer.
 *
 * Builds the Index from ctx.files (with slugs, frontmatter, and resolved links).
 * Produces: entries (search), graph (forward links), backlinks (reverse links).
 *
 * Precondition: all transforms complete; files have slug, frontmatter, and links.
 * Postcondition: ctx.index is populated with the canonical Index artifact.
 */

import { definePlugin, matchThemeRoute, pageAccess } from "@svartz/core";
import type {
  DateSource,
  FolderIndexEntry,
  IndexEntry,
  IndexLink,
  PluginContext,
  Index,
  RouteIndex,
  SearchDocument,
  SvartzTheme,
  TagIndexEntry,
} from "@svartz/core";
import { countWords, extractDescription, stripMarkdownToText } from "./internal/parse";
import { hasImpossibleDay } from "./internal/calendar";
import { normalizeDateTime, publicationOverride } from "./internal/datetime";
import { allocateRedirects, alternateNames, hiddenSlugs, markdownHref, routeHref } from "./internal/routes";
import { folderNoteRank, isFolderNote, normalizeSlugSegment, tagAddress, tagFromTitle } from "./internal/slug";
import { portableMarkdown } from "./internal/agent-markdown";
import { createAssetResolver } from "./internal/asset-references";
import { targetFinder } from "./internal/embeds";
import { isOwnSection } from "./internal/link-spans";
import { mediaUrl } from "./media";
import { DERIVED_PROPERTIES, type DerivedProperties } from "./transform-description";

const INDEX_VERSION = "1.0.0";
const DEFAULT_INDEX_TIMESTAMP = new Date(0);

/**
 * Each public entry's body as Markdown that links to pages and attachments, for hosts that
 * render notes with their own renderer. Links to notes that aren't public become their label.
 */
function withMarkdown(ctx: PluginContext, entries: readonly IndexEntry[]): IndexEntry[] {
  const sources = (ctx.meta.get("sourceBodies") as ReadonlyMap<string, string> | undefined) ?? new Map<string, string>();
  const notes = ctx.files.filter((file) => isMarkdownFile(file.extension));
  const publicNotes = new Map(notes.filter((file) => !file.protection).map((file) => [file.slug, file]));
  const find = targetFinder(ctx);
  const publicAssets = ctx.meta.get("svartz:publicAssetPaths") as ReadonlySet<string> | undefined;
  const resolveAsset = createAssetResolver(ctx.files.filter((file) =>
    !isMarkdownFile(file.extension) && (!publicAssets || publicAssets.has(file.path))));
  const mountPath = ctx.config.mountPath ?? "";
  const hrefs = new Map(entries.filter((entry) => !entry.locked).map((entry) => [entry.slug, entry.href]));

  return entries.map((entry) => {
    const file = publicNotes.get(entry.slug);
    const source = file && sources.get(file.path);
    if (!file || entry.locked || source === undefined) return entry;
    const markdown = portableMarkdown(file, source, {
      note(link) {
        const slug = isOwnSection(link) ? find.heading(file.slug, link, file) && file.slug : find.note({ raw: "", ...link }, file);
        const anchor = slug ? find.anchor(slug, link, file) : undefined;
        const href = slug ? hrefs.get(slug) : undefined;
        return href && `${href}${anchor ? `#${anchor}` : ""}`;
      },
      label: (link) => find.words(link, file),
      asset(target) {
        const path = resolveAsset(file, target);
        return path && `${mountPath}/${path.split("/").map(encodeURIComponent).join("/")}`;
      },
      media: (name) => mediaUrl(mountPath, name),
    });
    return { ...entry, markdown };
  });
}

function isMarkdownFile(extension: string | undefined): boolean {
  return extension !== undefined && [".md", ".mdx", ".svx"].includes(extension);
}

function folderSlugsFromPath(path: string): string[] {
  const segments = path.replaceAll("\\", "/").split("/").slice(0, -1).map(normalizeSlugSegment);
  return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
}


function folderTitle(slug: string): string {
  return slug
    .split("/")
    .pop()
    ?.replace(/[-_]/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase())
    ?? "Folder";
}

function staticThemeRoutes(theme: SvartzTheme | undefined, mountPath: string): string[] {
  return theme?.routes.flatMap((route) => {
    const dynamic = route.pattern.split("/").some((segment) =>
      segment === ":slug" || segment === "[slug]" || segment === "[...slug]");
    if (!route.component || route.prerender === false || dynamic) return [];
    if (matchThemeRoute(theme.routes, { pathname: route.pattern })?.route !== route) return [];
    return [routeHref(route.pattern.replace(/^\/+|\/+$/g, "") || "index", mountPath)];
  }) ?? [];
}

function chooseDate(
  sources: readonly DateSource[],
  frontmatter: unknown,
  git: Date | undefined,
  filesystem: Date | undefined,
  format?: string,
): Date {
  for (const source of sources) {
    const date = source === "frontmatter" ? normalizeDateTime(frontmatter, format)
      : source === "git" ? git : filesystem;
    if (date) return date;
  }
  return DEFAULT_INDEX_TIMESTAMP;
}

/** Route prefix config that themes may place under `theme.routes.*` in the vault config. */
interface ThemeRouteConfig {
  tags?: string;
  folders?: string;
  feed?: string;
}

function resolveThemeRouteConfig(theme: { readonly [key: string]: unknown }): Required<ThemeRouteConfig> {
  const routes = (theme as { routes?: ThemeRouteConfig }).routes;
  return {
    tags: routes?.tags ?? "tags",
    folders: routes?.folders ?? "folders",
    feed: routes?.feed ?? "feed",
  };
}

export const indexContent = definePlugin(() => ({
  id: "core:index",

  indexContent: {
    run(ctx) {
      const fm = ctx.config.frontmatter;
      const routeConfig = resolveThemeRouteConfig(ctx.config.theme);
      const mountPath = ctx.config.mountPath ?? "";
      const reservedPaths = (ctx.meta.get("reservedRoutes") as ReadonlySet<string> | undefined) ?? new Set<string>();
      const entries: IndexEntry[] = [];
      const derived = ctx.meta.get(DERIVED_PROPERTIES) as DerivedProperties | undefined;
      const protectedEntries = new Map<string, IndexEntry[]>();
      const search: SearchDocument[] = [];
      const tagCounts = new Map<string, number>();
      // How public notes' categories read, by tag. One only protected notes have stays out of the public index.
      const categoryTitles = new Map<string, string>();
      // Every title that makes each tag, whatever its case: two of them share one page.
      const spellings = new Map<string, Map<string, string>>();
      const readTitle = (title: string, isPublic: boolean, tag = tagFromTitle(title)): string => {
        if (!tag) return tag;
        const titles = spellings.get(tag) ?? new Map<string, string>();
        const key = title.toLowerCase().replace(/\s+/g, " ");
        if (!titles.has(key)) spellings.set(tag, titles.set(key, title));
        if (isPublic && !categoryTitles.has(tag)) categoryTitles.set(tag, title);
        return tag;
      };
      for (const file of ctx.files) {
        for (const title of file.categories ?? []) readTitle(title, !file.protection);
      }
      // Whether authors write categories by their titles too, as a plugin decides from the vault's configuration. It
      // can't depend on which categories notes are in now, or editing one note would move another's tag page.
      const readsTitles = ctx.meta.get("svartz:categoryTitles") === true;
      const readTag = (authored: string, isPublic: boolean): string => {
        const tag = authored.trim().replace(/^#/, "");
        // A tag has no spaces, so this is a title. Others keep their spelling: `c++` and `c#` are two tags.
        if (readsTitles && /\s/.test(tag)) return readTitle(tag, isPublic);
        const address = tagAddress(tag);
        return address === tag.toLowerCase() ? address : readTitle(tag, isPublic, address);
      };
      const folderMembers = new Map<string, string[]>();
      const folderNotes = new Map<string, { slug: string; rank: number; title?: string }>();
      const noteRouteSet = new Set<string>();
      const publicAssetPaths = ctx.meta.get("svartz:publicAssetPaths") as ReadonlySet<string> | undefined;
      const assetRecords = ctx.files
        .filter((file) => !isMarkdownFile(file.extension))
        .filter((file) => !publicAssetPaths || publicAssetPaths.has(file.path))
        .map((file) => ({
          path: file.path,
          sourcePath: file.sourcePath ?? file.path,
        }))
        .sort((left, right) => left.path.localeCompare(right.path));

      for (const file of ctx.files) {
        if (!isMarkdownFile(file.extension)) continue;

        const frontmatter = file.frontmatter ?? {};
        const properties = { ...frontmatter };
        const metadata = derived?.get(file);
        // Restore only values this transform generated. Later plugin metadata stays published.
        for (const [field, value] of Object.entries(metadata?.generated ?? {})) {
          if (!metadata || properties[field] !== value) continue;
          if (Object.hasOwn(metadata.original, field)) properties[field] = metadata.original[field];
          else delete properties[field];
        }

        const fmTitle = frontmatter[fm.titleField];
        const title =
          typeof fmTitle === "string" && fmTitle.length > 0
            ? fmTitle
            : "Untitled";

        const tags = [...new Set([
          ...(Array.isArray(frontmatter[fm.tagsField]) ? frontmatter[fm.tagsField] as unknown[] : [])
            .filter((tag): tag is string => typeof tag === "string")
            .map((tag) => readTag(tag, !file.protection))
            .filter(Boolean),
          ...(file.inlineTags ?? []).map((tag) => readTag(tag, !file.protection)),
          ...(file.categories ?? []).map(tagFromTitle).filter(Boolean),
        ])];

        const aliases = alternateNames(frontmatter, fm.aliasesField);

        const fmDesc = frontmatter[fm.descriptionField];
        const description =
          typeof fmDesc === "string" && fmDesc.length > 0
            ? fmDesc
            : extractDescription(file.content);
        // What this holds is back to what the note says itself, without what `core:transform-description` filled in.
        const writtenDescription = properties[fm.descriptionField];
        const isDescriptionGenerated = !(typeof writtenDescription === "string" && writtenDescription.length > 0);
        const plainTextContent = stripMarkdownToText(file.content);

        for (const field of new Set([fm.createdAtField, fm.updatedAtField, "published_at", fm.publishedField])) {
          const value = frontmatter[field];
          // `dateFormat` may put the day before the month, as in 2026-30-02.
          if (typeof value !== "string" || !hasImpossibleDay(value) || normalizeDateTime(value, fm.dateFormat)) continue;
          console.warn(`[svartz:index] ${file.path}: field "${field}" names a day the calendar doesn't have, so it gives the note no date`);
        }
        const sources = ctx.config.discovery?.dateSources ?? ["frontmatter", "git", "filesystem"];
        const createdAt = chooseDate(sources, frontmatter[fm.createdAtField], file.gitCreatedAt, file.createdAt, fm.dateFormat);
        const modifiedAt = chooseDate(sources, frontmatter[fm.updatedAtField], file.gitModifiedAt, file.modifiedAt, fm.dateFormat);

        let publishedAt: Date | undefined;
        if (fm.publishedField) {
          const { date, unclear } = publicationOverride(frontmatter, fm);
          // The note is public by now, so its date may be read as leniently as any other.
          publishedAt = date === true ? createdAt : date ?? normalizeDateTime(unclear?.value, fm.dateFormat) ?? undefined;
        }

        const wc = countWords(file.content);

        const links: IndexLink[] = (file.rawLinks ?? []).map((rl) => ({
          raw: rl.raw,
          href: file.linkTargets?.[rl.raw] ?? null,
          section: rl.section,
          label: rl.label,
        }));

        const entry: IndexEntry = {
          slug: file.slug,
          href: routeHref(file.slug, mountPath),
          path: file.path,
          properties,
          page: {
            toc: frontmatter.enableToc !== false && frontmatter.toc !== false,
            comments: frontmatter.comments !== false,
          },
          title,
          tags,
          aliases,
          description,
          ...(isDescriptionGenerated && { isDescriptionGenerated }),
          // Protected notes never get a plain-text copy; emit-discovery writes one for each href set here.
          // The encrypted and hidden properties match what the feed and sitemap leave out, and a host route keeps its URL.
          ...(ctx.config.discovery?.llms?.enabled && !file.protection && !pageAccess(frontmatter).unlisted &&
            !reservedPaths.has(markdownHref(file.slug).slice(1))
            ? { markdownHref: markdownHref(file.slug, mountPath) }
            : {}),
          content: plainTextContent,
          links,
          toc: file.toc ?? [],
          wordCount: wc,
          readingTimeMinutes: Math.ceil(wc / 200) || 1,
          createdAt,
          modifiedAt,
          publishedAt,
        };

        if (file.protection) {
          const groupEntries = protectedEntries.get(file.protection.group) ?? [];
          groupEntries.push(entry);
          protectedEntries.set(file.protection.group, groupEntries);
          if (!file.protection.hidden) {
            entries.push({
              slug: file.slug,
              href: entry.href,
              path: "",
              properties: {},
              page: { toc: false, comments: false },
              title,
              locked: true,
              tags: [],
              aliases: [],
              content: "",
              links: [],
              toc: [],
              wordCount: 0,
              readingTimeMinutes: 0,
            });
          }
          noteRouteSet.add(entry.href);
          if (file.protection.hidden) continue;
        } else {
          entries.push(entry);
        }

        if (!file.protection) search.push({
          id: file.slug,
          slug: file.slug,
          href: routeHref(file.slug, mountPath),
          title,
          description,
          content: plainTextContent,
          tags,
          aliases,
        });

        for (const tag of file.protection ? [] : tags) {
          tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }

        if (!file.protection?.hidden) {
          const folderSlugs = folderSlugsFromPath(file.path);
          for (const folderSlug of folderSlugs) {
            const members = folderMembers.get(folderSlug) ?? [];
            members.push(file.slug);
            folderMembers.set(folderSlug, members);
          }
          // A folder note names its folder. When several share one, the one that kept the folder's URL wins; when
          // another note holds that URL, the strongest by `folderNoteRank` does.
          const own = folderSlugs.at(-1);
          const rank = folderNoteRank(file.path);
          const current = own ? folderNotes.get(own) : undefined;
          if (own && isFolderNote(file.path) &&
            (!current || file.slug === own || (current.slug !== own && rank < current.rank))) {
            folderNotes.set(own, { slug: file.slug, rank, title: typeof fmTitle === "string" && fmTitle.length > 0 ? fmTitle : undefined });
          }
        }

        noteRouteSet.add(routeHref(file.slug, mountPath));
      }

      ctx.meta.set("svartz:protectedEntries", protectedEntries);
      for (const [tag, titles] of spellings) {
        if (titles.size < 2) continue;
        const names = [...titles.values()].map((title) => `"${title}"`);
        const href = routeHref(`${routeConfig.tags}/${tag}`, mountPath);
        console.warn(`[svartz:index] The categories ${names.slice(0, -1).join(", ")} and ${names.at(-1)} share the address ${href}, so one page lists ${titles.size === 2 ? "both" : "them all"}`);
      }

      entries.sort((a, b) => a.slug.localeCompare(b.slug));
      if (ctx.config.index?.markdown) entries.splice(0, entries.length, ...withMarkdown(ctx, entries));
      search.sort((a, b) => a.slug.localeCompare(b.slug));

      const graph: Record<string, readonly string[]> = {};
      const backlinks: Record<string, string[]> = {};

      for (const entry of entries) {
        backlinks[entry.slug] = [];
      }

      const publicSlugs = new Set(ctx.files
        .filter((file) => isMarkdownFile(file.extension) && !file.protection)
        .map((file) => file.slug));
      for (const file of ctx.files) {
        if (!isMarkdownFile(file.extension) || file.protection) continue;
        const resolvedLinks = (file.links ?? []).filter((target) => publicSlugs.has(target));
        graph[file.slug] = [...resolvedLinks].sort();

        for (const target of resolvedLinks) {
          if (!backlinks[target]) {
            backlinks[target] = [];
          }
          backlinks[target].push(file.slug);
        }
      }

      for (const slug of Object.keys(backlinks)) {
        backlinks[slug]!.sort();
      }

      const sortedBacklinks: Record<string, readonly string[]> = {};
      for (const slug of Object.keys(backlinks).sort()) {
        sortedBacklinks[slug] = backlinks[slug]!;
      }

      const sortedGraph: Record<string, readonly string[]> = {};
      for (const slug of Object.keys(graph).sort()) {
        sortedGraph[slug] = graph[slug]!;
      }

      // A hidden note's page wins at its address, and naming the address as a listing would point readers at it.
      const hiddenHrefs = new Set([...hiddenSlugs(ctx.files)].map((slug) => routeHref(slug, mountPath)));
      const tags: TagIndexEntry[] = [...tagCounts.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([slug, noteCount]) => ({
          slug,
          title: categoryTitles.get(slug) ?? slug,
          noteCount,
          href: routeHref(`${routeConfig.tags}/${slug}`, mountPath),
        }))
        .filter(({ href }) => !hiddenHrefs.has(href));

      const folders: FolderIndexEntry[] = [...folderMembers.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([slug, noteSlugs]) => ({
          slug,
          title: folderNotes.get(slug)?.title ?? folderTitle(slug),
          noteCount: noteSlugs.length,
          noteSlugs: noteSlugs.sort(),
          noteSlug: folderNotes.get(slug)?.slug,
          href: routeHref(`${routeConfig.folders}/${slug}`, mountPath),
        }));

      const tagsRoot = routeHref(routeConfig.tags, mountPath);
      const foldersRoot = routeHref(routeConfig.folders, mountPath);
      const feedRoot = routeHref(routeConfig.feed, mountPath);
      const home = routeHref("index", mountPath);
      const isManualRoute = (href: string) =>
        reservedPaths.has(href.slice(mountPath.length).replace(/^\/+|\/+$/g, ""));
      const isTaken = (href: string) => isManualRoute(href) || hiddenHrefs.has(href);
      const themeRoutes = staticThemeRoutes(ctx.meta.get("svartz:theme") as SvartzTheme | undefined, mountPath)
        .filter((href) => !isTaken(href));
      const naturalFolderRoutes = folders
        .map((folder) => routeHref(folder.slug, mountPath))
        .filter((href) => !isTaken(href));
      const tagRoutes = [tagsRoot, ...tags.map((entry) => entry.href)].filter((href) => !isTaken(href));
      const folderRoutes = [foldersRoot, ...folders.map((entry) => entry.href), ...naturalFolderRoutes]
        .filter((href) => !isTaken(href));
      const feedRoutes = entries.length > 0 && !isTaken(feedRoot) ? [feedRoot] : [];
      // Every note's address is taken, a protected one's and a hidden one's too, which `allocateRedirects` isn't told of.
      const takenPaths = [home, ...noteRouteSet, ...tagRoutes, ...folderRoutes, ...feedRoutes, ...themeRoutes]
        .map((href) => href.slice(mountPath.length).replace(/^\/+|\/+$/g, ""));
      const redirects = allocateRedirects(
        ctx.files.filter((file) => !file.protection), mountPath,
        new Set([...reservedPaths, ...takenPaths]), fm.aliasesField,
      );

      const pluginPages = (ctx.plugins ?? []).flatMap(({ server }) => server?.pages ?? []).map((name) => `${mountPath}/-/${name}/`);
      const routes: RouteIndex = {
        mountPath,
        notes: [...noteRouteSet].sort(),
        redirects,
        tags: tagRoutes,
        folders: folderRoutes,
        feed: feedRoutes,
        theme: themeRoutes,
        ...(pluginPages.length > 0 ? { pluginPages } : {}),
        all: [...new Set([
          ...(!isManualRoute(home) ? [home] : []),
          ...noteRouteSet,
          ...tagRoutes,
          ...folderRoutes,
          ...feedRoutes,
          ...themeRoutes,
          ...Object.keys(redirects),
        ])].sort(),
      };

      const index: Index = {
        version: INDEX_VERSION,
        entries,
        graph: sortedGraph,
        backlinks: sortedBacklinks,
        search,
        tags,
        folders,
        routes,
        assets: assetRecords,
        metadataFields: [
          fm.titleField, fm.descriptionField, fm.tagsField, fm.aliasesField,
          fm.createdAtField, fm.updatedAtField, fm.publishedField,
        ],
      };

      ctx.index = index;
    },
    options: { fatal: true },
  },
}));

export const INDEX_CONTENT_ID = "core:index" as const;
