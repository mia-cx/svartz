// --- Utility types ---

type MaybePromise<T> = T | Promise<T>;

// --- Shared primitives ---

type LinkResolutionStrategy = "closest" | "shallowest" | "absolute";

interface TargetConfig {
  readonly type: string;
  readonly [key: string]: unknown;
}

// --- Resolved config contracts ---

interface ResolvedFrontmatterConfig {
  readonly titleField: string;
  readonly descriptionField: string;
  readonly tagsField: string;
  readonly aliasesField: string;
  readonly createdAtField: string;
  readonly updatedAtField: string;
  readonly publishedField: string;
  readonly dateFormat?: string;
}

interface ResolvedThemeConfig {
  /** One theme module, or several that theme-minimal composes; the first styles the site. */
  readonly base: string | readonly string[];
  readonly [key: string]: unknown;
}

interface ResolvedSiteConfig {
  readonly title: string;
  readonly description?: string;
  readonly url?: string;
  readonly author?: string;
  readonly image?: string;
  readonly favicon?: string;
  /** Set by the build, never authored: true when it publishes `rss.xml` at the vault root. */
  readonly feed?: boolean;
}

/** Public analytics settings shipped to the browser only when selected by a consumer. */
type AnalyticsConfig =
  | { readonly provider: "plausible"; readonly host?: string; readonly scriptSrc?: string }
  | { readonly provider: "google"; readonly tagId: string }
  | { readonly provider: "umami"; readonly websiteId: string; readonly host?: string }
  | { readonly provider: "goatcounter"; readonly websiteId: string; readonly host?: string; readonly scriptSrc?: string }
  | { readonly provider: "posthog"; readonly apiKey: string; readonly host?: string }
  | { readonly provider: "tinylytics"; readonly siteId: string }
  | { readonly provider: "cabin"; readonly host?: string }
  | { readonly provider: "clarity"; readonly projectId: string }
  | { readonly provider: "matomo"; readonly host: string; readonly siteId: string }
  | { readonly provider: "vercel" }
  | { readonly provider: "rybbit"; readonly siteId: string; readonly host?: string };

type DateSource = "frontmatter" | "git" | "filesystem";

interface ResolvedDiscoveryConfig {
  readonly feed: {
    readonly enabled: boolean;
    readonly limit: number;
    readonly content: "summary" | "full";
    readonly sort: "published" | "modified";
  };
  readonly sitemap: { readonly enabled: boolean };
  readonly socialImages: { readonly enabled: boolean };
  /** A Markdown copy of each public page plus `llms.txt` and `llms-full.txt`, for LLM agents. */
  readonly llms: {
    readonly enabled: boolean;
    /** `llms.txt` lists tag pages, folder listings and the feed under `## Optional`. */
    readonly optional: boolean;
  };
  readonly favicon: { readonly enabled: boolean };
  /**
   * The site's `robots.txt`, written for a vault at the site root. `bots` admits every crawler; `search` (search
   * engines and AI search and agent fetchers) and `training` (AI training crawlers) default to it.
   */
  readonly robots: {
    readonly enabled: boolean;
    readonly bots: boolean;
    readonly search: boolean;
    readonly training: boolean;
    readonly rules: readonly RobotsRule[];
    /** Cloudflare's Content Signals: how crawled content may be used. An unset signal is left out. */
    readonly contentSignals: { readonly search?: boolean; readonly aiInput?: boolean; readonly aiTrain?: boolean };
  };
  readonly dateSources: readonly DateSource[];
}

/** A raw robots.txt group: the paths its user agents may and may not crawl. */
interface RobotsRule {
  readonly userAgent: string | readonly string[];
  readonly allow?: readonly string[];
  readonly disallow?: readonly string[];
}

interface ResolvedBuildConfig {
  readonly concurrency: number;
  readonly maxRetries: number;
}

interface ResolvedVaultDefaults {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly publicationMode: "exclusion" | "inclusion";
  readonly linkResolution: LinkResolutionStrategy;
  readonly theme: ResolvedThemeConfig;
  readonly frontmatter: ResolvedFrontmatterConfig;
  readonly site: ResolvedSiteConfig;
  readonly analytics?: AnalyticsConfig;
  readonly discovery: ResolvedDiscoveryConfig;
  readonly mountPath: string;
}

/** Canonical single-vault build config consumed by the runner and @svartz/vite. */
interface ResolvedConfig {
  readonly version: string;
  readonly $schema?: string;
  readonly id: string;
  readonly path: string;
  readonly outDir: string;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly publicationMode: "exclusion" | "inclusion";
  readonly linkResolution: LinkResolutionStrategy;
  readonly theme: ResolvedThemeConfig;
  readonly frontmatter: ResolvedFrontmatterConfig;
  readonly site: ResolvedSiteConfig;
  readonly analytics?: AnalyticsConfig;
  readonly discovery: ResolvedDiscoveryConfig;
  /** Optional index contents; missing means the defaults. */
  readonly index?: { readonly markdown: boolean };
  /** Vault URL prefix within the host app, separate from SvelteKit's deployment base. */
  readonly mountPath: string;
  readonly target: TargetConfig;
  readonly plugins: readonly unknown[];
  /** Environment variable names only. Password values never enter resolved config. */
  readonly passwordGroups: Readonly<Record<string, { readonly env: string }>>;
}

// --- Artifact model ---

interface Artifact {
  readonly key: string;
  readonly path: string;
  readonly type: string;
  readonly pluginId: string;
  readonly contents: string | Uint8Array;
  readonly noteSlug?: string;
  readonly mimeType?: string;
  readonly meta?: Record<string, unknown>;
}

type ArtifactBag = Map<string, Artifact>;

// --- Pipeline types ---

interface TocEntry {
  readonly depth: number;
  readonly text: string;
  readonly slug: string;
}

interface SearchDocument {
  readonly id: string;
  readonly slug: string;
  readonly href: string;
  readonly title: string;
  readonly description?: string;
  readonly content: string;
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
}

interface TagIndexEntry {
  readonly slug: string;
  readonly title: string;
  readonly noteCount: number;
  readonly href: string;
}

interface FolderIndexEntry {
  readonly slug: string;
  /** The folder note's (`index.md`, `_index.md`, or one named after its folder) frontmatter title, else one generated from the folder name. */
  readonly title: string;
  readonly noteCount: number;
  /** Canonical slugs of published notes physically inside this folder. */
  readonly noteSlugs: readonly string[];
  /** Slug of the folder note (`index.md`, `_index.md`, or one named after its folder), which a URL collision may have suffixed. */
  readonly noteSlug?: string;
  readonly href: string;
}

interface RouteIndex {
  readonly mountPath: string;
  readonly notes: readonly string[];
  readonly redirects: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly folders: readonly string[];
  readonly feed: readonly string[];
  /** Optional for indexes produced by v1 plugin replacements before theme pages existed. */
  readonly theme?: readonly string[];
  /**
   * The pages the vault's server plugins render under `/-/`, such as `/-/changes/`; absent when none does. Not among
   * `all`, since they answer at runtime only.
   */
  readonly pluginPages?: readonly string[];
  readonly all: readonly string[];
}

interface AssetRecord {
  readonly path: string;
  readonly sourcePath: string;
  readonly mimeType?: string;
}

/**
 * A link extracted from markdown before resolution.
 * Mirrors vault's LinkMatch — kept Effect-free for plugin authors.
 */
interface RawLink {
  readonly raw: string;
  readonly target: string;
  readonly section?: string;
  readonly label?: string;
  readonly type: "wikilink" | "markdown";
}

/**
 * A file passing through the plugin pipeline.
 *
 * Postconditions by stage:
 *   - after discoverFiles: `slug` is provisional (vault-relative, extensionless, case-normalized)
 *   - after parseFrontmatter: `frontmatter` is populated
 *   - after parseFrontmatter: `rawLinks` is populated
 *   - after allocateRoutes: `slug` is the unique canonical route key
 *   - after resolveLinks: `links` contains resolved slug strings
 */
interface ProcessedFile {
  readonly path: string;
  readonly sourcePath?: string;
  readonly extension?: string;
  slug: string;
  content: string;
  frontmatter?: Record<string, unknown>;
  /** Set only after publication filtering has confirmed this note is public. */
  protection?: { readonly group: string; readonly hidden: boolean };
  rawLinks?: RawLink[];
  links?: string[];
  /** Inline Obsidian tags found in the note body after OFM transformation. */
  inlineTags?: string[];
  /** Categories a plugin files the note under, by title. Each becomes a tag, as if the note's author had written it. */
  categories?: readonly string[];
  linkTargets?: Record<string, string>;
  createdAt?: Date;
  modifiedAt?: Date;
  gitCreatedAt?: Date;
  gitModifiedAt?: Date;
  toc?: readonly TocEntry[];
}

interface ChangeEvent {
  type: "add" | "change" | "unlink";
  file: string;
  timestamp?: number;
  [key: string]: unknown;
}

// --- Index/Graph contracts ---

interface IndexLink {
  readonly raw: string;
  readonly href: string | null;
  readonly section?: string;
  readonly label?: string;
}

interface IndexEntry {
  readonly slug: string;
  readonly href: string;
  readonly path: string;
  /** Published frontmatter, preserving authored values without generated title/description defaults. */
  readonly properties: Readonly<Record<string, unknown>>;
  readonly page: {
    readonly toc: boolean;
    readonly comments: boolean;
  };
  readonly title: string;
  /** Public shell for a protected note. Only its title and URL are authored metadata. */
  readonly locked?: boolean;
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
  readonly description?: string;
  /** Whether the build made the description from the note's text, as it does when nobody wrote one. */
  readonly isDescriptionGenerated?: boolean;
  readonly socialImage?: string;
  /** The page's Markdown copy for LLM agents; absent when the vault disables it or the note is protected. */
  readonly markdownHref?: string;
  /**
   * The body as Markdown, with wikilinks, embeds and Markdown links resolved to page and attachment URLs
   * and Obsidian comments removed. Set only when the vault enables `index.markdown`; protected notes never carry it.
   */
  readonly markdown?: string;
  readonly content: string;
  readonly links: readonly IndexLink[];
  readonly toc: readonly TocEntry[];
  readonly wordCount: number;
  readonly readingTimeMinutes: number;
  readonly createdAt?: Date;
  readonly modifiedAt?: Date;
  readonly publishedAt?: Date;
}

/**
 * Canonical index artifact produced by `core:index`.
 * Single source of truth for search, backlinks, and graph projections.
 */
interface Index {
  readonly version: string;
  readonly entries: readonly IndexEntry[];
  readonly graph: Readonly<Record<string, readonly string[]>>;
  readonly backlinks: Readonly<Record<string, readonly string[]>>;
  readonly search: readonly SearchDocument[];
  readonly tags: readonly TagIndexEntry[];
  readonly folders: readonly FolderIndexEntry[];
  readonly routes: RouteIndex;
  readonly assets: readonly AssetRecord[];
  /** The frontmatter keys this vault's title, tags, dates and other metadata are written in, as `frontmatter` in the config names them. */
  readonly metadataFields?: readonly string[];
  readonly favicon?: {
    readonly svg?: string;
    readonly png: string;
    readonly appleTouch: string;
    /** Small inlined icon for builds without a public site URL. */
    readonly inline: string;
  };
}

/** Rich graph node for UI consumers (projection of Index). */
interface GraphTarget {
  readonly slug: string;
  readonly title: string;
  readonly tags: readonly string[];
}

type Graph = Readonly<Record<string, readonly GraphTarget[]>>;

export type {
  Artifact,
  DateSource,
  RobotsRule,
  ResolvedDiscoveryConfig,
  AssetRecord,
  AnalyticsConfig,
  ArtifactBag,
  ChangeEvent,
  FolderIndexEntry,
  Graph,
  GraphTarget,
  Index,
  IndexEntry,
  IndexLink,
  LinkResolutionStrategy,
  MaybePromise,
  ProcessedFile,
  RawLink,
  ResolvedBuildConfig,
  ResolvedConfig,
  ResolvedFrontmatterConfig,
  ResolvedSiteConfig,
  ResolvedThemeConfig,
  ResolvedVaultDefaults,
  RouteIndex,
  SearchDocument,
  TargetConfig,
  TagIndexEntry,
  TocEntry,
};
