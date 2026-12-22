/**
 * Link resolution utilities — ported from @svartz/vault indexer.ts.
 * Deterministic tie-break: shared depth -> path depth -> lexicographic.
 */

// pathe, not node:path: the editor preview runs this in the browser.
import { dirname, join, normalize } from "pathe";
import type { RawLink, LinkResolutionStrategy } from "@svartz/core";
import { fileToSlug } from "./slug";
import { routeSlug } from "./routes";

const sharedDepth = (a: string, b: string): number => {
  const aParts = a.split("/");
  const bParts = b.split("/");
  let depth = 0;
  while (
    depth < aParts.length - 1 &&
    depth < bParts.length - 1 &&
    aParts[depth] === bParts[depth]
  ) {
    depth++;
  }
  return depth;
};

const byPathDepth = (a: string, b: string) =>
  a.split("/").length - b.split("/").length;

const decodePath = (path: string): string => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/** The note at a path from the vault's root. */
const noteAt = (vaultPath: string, slugMap: Record<string, string>): string | undefined =>
  slugMap[vaultPath.toLowerCase()] ?? slugMap[fileToSlug(vaultPath)];

/**
 * Markdown links name a file path, like a browser would: relative to the linking
 * note's physical folder, or to the vault root with a leading slash. Takes the path decoded.
 */
const resolveMarkdownPath = (
  target: string,
  slugMap: Record<string, string>,
  sourceSlug: string,
  sources: readonly { slug: string; path: string }[],
): string | undefined => {
  const path = target.replaceAll("\\", "/");
  const sourcePath = sources.find((entry) => entry.slug === sourceSlug)?.path ?? sourceSlug;
  const vaultPath = path.startsWith("/")
    ? normalize(path).slice(1)
    : join(dirname(sourcePath), path);
  if (vaultPath.startsWith("../")) return;
  return noteAt(vaultPath, slugMap);
};

/**
 * A link to resolve. `html` is an `<a href>` in raw HTML that names a note's file. It finds its note as a wikilink does,
 * by vault path and then by name, so it keeps naming the same note when either one moves. `./` or `../` in front makes
 * it start from the linking note's folder, as a Markdown link does.
 */
export type NoteLink = Omit<RawLink, "type"> & { readonly type: RawLink["type"] | "html" };

export const resolveLink = (
  link: NoteLink,
  slugMap: Record<string, string>,
  allSlugs: readonly string[],
  strategy: LinkResolutionStrategy,
  sourceSlug: string,
  sources: readonly { slug: string; path: string }[] = [],
): string | null => {
  const target = link.target.trim();
  if (!target) return null;

  if (link.type === "html") {
    // A file name can hold a percent sign, `100% map.md`, so what's written counts before what it decodes to.
    const names = [...new Set([target, decodePath(target)])];
    for (const name of names) {
      const slug = /^\.\.?\//.test(target) ? resolveMarkdownPath(name, slugMap, sourceSlug, sources) : noteAt(name, slugMap);
      if (slug !== undefined) return slug;
    }
    for (const name of names) {
      const slug = resolveLink({ ...link, target: name, type: "wikilink" }, slugMap, allSlugs, strategy, sourceSlug, sources);
      if (slug !== null) return slug;
    }
    return null;
  }

  if (link.type === "markdown") {
    const resolved = resolveMarkdownPath(decodePath(target), slugMap, sourceSlug, sources);
    if (resolved !== undefined) return resolved;
  }

  const authored = slugMap[target.toLowerCase()];
  if (authored !== undefined) return authored;

  const normalized = fileToSlug(target);

  if (slugMap[normalized] !== undefined) return slugMap[normalized]!;

  if (strategy === "absolute") return null;

  const baseName = normalized.split("/").pop();
  if (!baseName) return null;

  // A frontmatter slug changes the URL, but wikilinks still name physical files.
  const candidates = [...new Set([
    ...allSlugs.filter((slug) => slug.split("/").pop() === baseName),
    ...sources.filter((entry) => fileToSlug(entry.path).split("/").pop() === baseName)
      .map((entry) => entry.slug),
  ])];
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;

  // Rank by where files sit, not by URL: a folder note's URL drops its own name, `Guides/Guides.md` at `guides`.
  const locations = new Map(sources.map((entry) => [entry.slug, entry.path]));
  const located = (slug: string): string => {
    const path = locations.get(slug);
    return path ? fileToSlug(path) : slug;
  };
  if (strategy === "closest") {
    const from = located(sourceSlug);
    return [...candidates].sort((a, b) => {
      const depthDiff = sharedDepth(from, located(b)) - sharedDepth(from, located(a));
      if (depthDiff !== 0) return depthDiff;
      const depth = byPathDepth(located(a), located(b));
      return depth !== 0 ? depth : a.localeCompare(b);
    })[0]!;
  }

  // shallowest
  return [...candidates].sort(
    (a, b) => byPathDepth(located(a), located(b)) || a.localeCompare(b),
  )[0]!;
};

/**
 * Build a resolution map from allocated slugs, physical filenames, and aliases.
 * Alias collisions are excluded. Duplicate authored stems prefer their canonical winner,
 * then the first authored path when another filename owns the natural route.
 */
export const buildSlugMap = (
  entries: ReadonlyArray<{ slug: string; path?: string; aliases?: readonly string[] }>,
): Record<string, string> => {
  const map: Record<string, string> = {};
  const ambiguousBasenames = new Set<string>();
  const ambiguousAliases = new Set<string>();
  const canonicalSlugs = new Set<string>();
  const authoredNames = new Set<string>();
  const authoredStems = new Map<string, typeof entries[number][]>();

  for (const entry of entries) {
    const normalized = entry.slug.toLowerCase();
    canonicalSlugs.add(normalized);
    map[normalized] = entry.slug;
  }

  // A literal authored filename wins over a normalized slug when names collide.
  // The normalized physical path keys the same way, so [[b/setup-notes]] still
  // names b/Setup Notes.md after a frontmatter slug changes its URL.
  for (const entry of entries) {
    if (!entry.path) continue;
    const stem = entry.path.replace(/\.(md|mdx|svx)$/i, "").toLowerCase();
    const normalizedPath = fileToSlug(entry.path);
    for (const key of new Set([stem, normalizedPath])) {
      const sameStem = authoredStems.get(key) ?? [];
      sameStem.push(entry);
      authoredStems.set(key, sameStem);
    }
    map[entry.path.toLowerCase()] = entry.slug;
    authoredNames.add(stem);
    authoredNames.add(normalizedPath);
    authoredNames.add(entry.path.toLowerCase());
  }

  for (const [stem, sameStem] of authoredStems) {
    const winner = sameStem.find((entry) => routeSlug(fileToSlug(entry.path!)) === entry.slug)
      ?? [...sameStem].sort((a, b) => a.path!.localeCompare(b.path!) || a.slug.localeCompare(b.slug))[0]!;
    map[stem] = winner.slug;
  }

  for (const entry of entries) {
    const sourceStem = entry.path?.replace(/\.(md|mdx|svx)$/i, "");
    const basenames = new Set([
      entry.slug.split("/").pop(),
      sourceStem?.split("/").pop(),
      entry.path ? fileToSlug(entry.path).split("/").pop() : undefined,
    ]);
    for (const baseName of basenames) {
      if (!baseName || baseName === entry.slug) continue;
      const normalized = baseName.toLowerCase();
      if (ambiguousBasenames.has(normalized)) continue;
      if (map[normalized] === undefined) {
        map[normalized] = entry.slug;
      } else if (map[normalized] !== entry.slug) {
        if (!canonicalSlugs.has(normalized) && !authoredNames.has(normalized)) {
          delete map[normalized];
        }
        ambiguousBasenames.add(normalized);
      }
    }

    if (entry.aliases) {
      for (const alias of entry.aliases) {
        const normalizedAlias = alias.toLowerCase();
        if (authoredNames.has(normalizedAlias)) continue;
        if (ambiguousAliases.has(normalizedAlias)) continue;
        const existing = map[normalizedAlias];
        if (existing !== undefined && existing !== entry.slug) {
          delete map[normalizedAlias];
          ambiguousAliases.add(normalizedAlias);
          continue;
        }
        if (existing === undefined) {
          map[normalizedAlias] = entry.slug;
        }
      }
    }
  }

  return map;
};
