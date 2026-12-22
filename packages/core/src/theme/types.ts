import type { PageForms, PageFormsSite } from "../page-forms";
import type { SvartzPlugin } from "../plugin/types";
import type { IndexEntry } from "../types";
import type { VaultView } from "../vault-view";

/**
 * Current contract version. Themes must declare a contractVersion and plugins may; `defineTheme` and plugin
 * normalization fail one whose semver major differs from this constant.
 */
const CONTRACT_VERSION = "1.0.0" as const;

// --- Theme Component Loader ---

/**
 * Reference to a Svelte component — sync or lazy.
 *
 * Lazy: `() => Promise<{ default: Component }>` (dynamic import).
 * Sync: `{ default: Component }` (static import namespace or wrapper).
 */
type ThemeComponentLoader =
  | (() => Promise<{ default: unknown }>)
  | { readonly default: unknown };

// --- Theme Layout Map ---

/**
 * Maps named layout slots to component loaders.
 * Required: `defaultPage` and `notePage`.
 * Custom slots are extensible via the index signature.
 */
interface ThemeLayoutMap {
  readonly defaultPage: ThemeComponentLoader;
  readonly notePage: ThemeComponentLoader;
  readonly root?: ThemeComponentLoader;
  readonly tagPage?: ThemeComponentLoader;
  readonly folderPage?: ThemeComponentLoader;
  readonly feedPage?: ThemeComponentLoader;
  readonly notFoundPage?: ThemeComponentLoader;
  readonly [key: string]: ThemeComponentLoader | undefined;
}

// --- Theme Route Definition ---

interface ThemeRouteDefinition {
  readonly id: string;
  readonly pattern: string;
  readonly layoutSlot?: string;
  readonly component?: ThemeComponentLoader;
  readonly prerender?: boolean;
  readonly priority?: number;
  readonly meta?: Record<string, unknown>;
}

// --- Theme Component Registry ---

/**
 * Named component entries the theme provides for the runner/shell.
 * All entries are optional; custom components extend via the index signature.
 */
interface ThemeComponentRegistry {
  readonly callout?: ThemeComponentLoader;
  readonly codeBlock?: ThemeComponentLoader;
  readonly image?: ThemeComponentLoader;
  readonly link?: ThemeComponentLoader;
  readonly embed?: ThemeComponentLoader;
  readonly backlinks?: ThemeComponentLoader;
  readonly graphPanel?: ThemeComponentLoader;
  readonly searchBox?: ThemeComponentLoader;
  readonly toc?: ThemeComponentLoader;
  readonly noteHeader?: ThemeComponentLoader;
  readonly [key: string]: ThemeComponentLoader | undefined;
}

// --- Theme Artifact Requirements ---

/**
 * Declares which pipeline artifacts the theme needs.
 * `search` and `toc` are derived from the canonical `index` — not independent.
 */
interface ThemeArtifactRequirements {
  readonly index?: boolean;
  readonly graph?: boolean;
  readonly backlinks?: boolean;
  readonly custom?: readonly string[];
}

// --- Theme Render Capabilities ---

/** Declarative flags indicating what the theme can render. */
interface ThemeRenderCapabilities {
  readonly callouts?: boolean;
  readonly wikilinks?: boolean;
  readonly embeds?: boolean;
  readonly codeBlocks?: boolean;
  readonly syntaxHighlighting?: boolean;
  readonly math?: boolean;
  readonly toc?: boolean;
  readonly backlinks?: boolean;
  readonly graph?: boolean;
  readonly search?: boolean;
}

/** Explicit feature requirements are distinct from rendering capabilities. */
const THEME_FEATURE_STAGES = {
  gfm: "transformGfm",
  ofm: "transformOfm",
  syntaxHighlighting: "transformSyntax",
  math: "transformLatex",
  embeds: "transformEmbeds",
  toc: "transformToc",
} as const;

type ThemeRequiredFeature = keyof typeof THEME_FEATURE_STAGES;

// --- Theme Plugin Preset ---

/**
 * Plugins the theme ships with. Merged into the pipeline using standard
 * plugin merge semantics: replace by id if existing, append if new.
 */
interface ThemePluginPreset {
  readonly plugins?: readonly SvartzPlugin[];
}

/** Public metadata a theme may place on a generated social preview. */
interface SocialImageMetadata {
  readonly title: string;
  readonly description?: string;
  readonly siteTitle: string;
}

/** One schema.org node in a page's JSON-LD graph, without `@context`. */
interface JsonLdNode {
  readonly "@type": string;
  readonly [property: string]: unknown;
}

/** A page's JSON-LD beside the site's `WebSite`: the note it renders, and its breadcrumb trail. */
interface PageStructuredData {
  /** A note's `Article`, with headline, description, dates, URL, author and image. List pages have none. */
  readonly article?: JsonLdNode;
  readonly breadcrumbs?: JsonLdNode;
}

// --- Main Theme Interface ---

interface SvartzTheme {
  readonly id: string;
  readonly version: string;
  readonly contractVersion: string;
  readonly layouts: ThemeLayoutMap;
  readonly routes: readonly ThemeRouteDefinition[];

  // Optional metadata
  readonly displayName?: string;
  readonly description?: string;
  readonly author?: string;
  readonly homepage?: string;

  // Optional functional sections
  readonly components?: ThemeComponentRegistry;
  readonly capabilities?: ThemeRenderCapabilities;
  readonly requiredFeatures?: readonly ThemeRequiredFeature[];
  readonly artifactRequirements?: ThemeArtifactRequirements;
  readonly pluginPreset?: ThemePluginPreset;
  /** Return a complete SVG document; Svartz rasterizes it at build time. */
  readonly socialImage?: (metadata: SocialImageMetadata) => string;
  /**
   * Maps each page's JSON-LD to what the theme shows: `TechArticle` for a guide, `BlogPosting` for a post.
   * It returns the nodes to publish, so it can retype the article, add what the page shows, or drop
   * breadcrumbs the theme doesn't show. `entry` is the note the page renders, absent on list pages.
   */
  readonly structuredData?: (
    nodes: PageStructuredData,
    page: { readonly entry?: IndexEntry; readonly vault: VaultView },
  ) => PageStructuredData;
  /** What the theme knows about its pages' frontmatter, for an editor to show as a form. Asked only when one opens. */
  readonly pageForms?: (site: PageFormsSite) => Promise<PageForms>;
  /** Default scalable favicon when no vault source is configured. */
  readonly faviconSvg?: string;
  readonly defaults?: Record<string, unknown>;
  readonly hooks?: Record<string, unknown>;
}

export { CONTRACT_VERSION, THEME_FEATURE_STAGES };
export type {
  ThemeComponentLoader,
  ThemeLayoutMap,
  ThemeRouteDefinition,
  ThemeComponentRegistry,
  ThemeArtifactRequirements,
  ThemeRenderCapabilities,
  ThemeRequiredFeature,
  ThemePluginPreset,
  SocialImageMetadata,
  JsonLdNode,
  PageStructuredData,
  SvartzTheme,
};
