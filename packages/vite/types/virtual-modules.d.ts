declare module "virtual:svartz/theme" {
  import type { SvartzTheme, ThemeRouteDefinition } from "@svartz/core";

  export const theme: SvartzTheme;
  export const routes: readonly ThemeRouteDefinition[];
  export const ready: Promise<void>;
  export function resolveRuntimeRoute(input: {
    pathname: string;
    slug?: string;
  }):
    | {
        route: ThemeRouteDefinition;
        layoutSlot?: string;
        artifactKey?: string;
      }
    | undefined;
  export function resolveRouteToArtifactKey(input: {
    pathname: string;
    slug?: string;
  }): string | undefined;
}

declare module "virtual:svartz/artifacts" {
  import type { ProtectedGroupPayload } from "@svartz/core";
  import type { Graph, Index, VaultView } from "@svartz/core";

  export interface RuntimeArtifactRecord {
    readonly key: string;
    readonly path: string;
    readonly type: string;
    readonly noteSlug?: string;
  }

  export const artifacts: ReadonlyMap<string, RuntimeArtifactRecord>;
  export const browserResources: Readonly<Record<string, string>>;
  /**
   * Mount the vault's browser scripts for `pathname`; `note` is the host-rendered note body they belong to, and
   * `mountContent` renders HTML through the page's content components.
   */
  export function mountBrowserResources(
    pathname: string,
    note?: HTMLElement,
    mountContent?: import("@svartz/core").BrowserScriptContext["mountContent"],
  ): Promise<() => void>;
  export function loadProtectedBridgeUrls(ids: readonly string[]): Promise<Readonly<Record<string, string>>>;
  export function hasNoteArtifact(key: string): boolean;
  export function prepareNoteArtifact(key: string): Promise<{ default: unknown; svartzProtected?: { slug: string; payloadId: string; payloadPath: string } }>;
  export function getNoteArtifact(
    key: string,
  ): { default: unknown; svartzProtected?: { slug: string; payloadId: string; payloadPath: string } };
  export const index: Index;
  export const vault: VaultView;
  export const deploymentBasePath: string;
  export const searchOptions: typeof import("@svartz/core").SEARCH_INDEX_OPTIONS;
  export const graph: Graph;
  export const backlinks: Index["backlinks"];
  export const search: Index["search"];
  export const tags: Index["tags"];
  export const folders: Index["folders"];
  export const routes: Index["routes"];
  export const assets: Index["assets"];
  export const searchDocuments: Index["search"];
  export const searchIndex: unknown;
  export function createUnlockedVault(groups: readonly ProtectedGroupPayload[]): {
    index: Index;
    vault: VaultView;
    searchDocuments: Index["search"];
    searchIndex: unknown;
  };
  export const themeConfig: Readonly<Record<string, unknown>>;
  export const siteConfig: Readonly<{
    title: string;
    description?: string;
    url?: string;
    author?: string;
    image?: string;
  }>;
}

declare module "virtual:svartz/host" {
  interface HostVaultMetadata {
    readonly id: string;
    readonly mountPath: string;
    readonly basePath: string;
    readonly artifacts: Pick<typeof import("virtual:svartz/artifacts"), "index" | "siteConfig">;
  }
  interface PreparedHostVault extends HostVaultMetadata {
    readonly artifacts: typeof import("virtual:svartz/artifacts");
    readonly theme: typeof import("virtual:svartz/theme");
  }
  /** SvelteKit's `paths.base`. Use it in place of `$app/paths`, which has no `base` in SvelteKit 3. */
  export const base: string;
  /** SvelteKit's `paths.assets`, or `base` when unset: the prefix for `hostStylesheets` files. */
  export const assets: string;
  export const vaults: readonly HostVaultMetadata[];
  export const routes: {
    readonly all: readonly string[];
    /** Each alias, decoded like `all`, to its page's URL-encoded path, ready for a `Location` header. */
    readonly redirects: Readonly<Record<string, string>>;
    /** The latest version's own id to its pages, `/v2/pets/` to `/pets/`: answer these with a temporary redirect. */
    readonly temporaryRedirects: Readonly<Record<string, string>>;
  };
  export function resolveHostVault(pathname: string): PreparedHostVault | undefined;
  export function prepareHostVault(pathname: string): Promise<PreparedHostVault | undefined>;
  /** Built CSS assets needed by a direct SSR response for the selected vault. */
  export function hostStylesheets(pathname: string): readonly string[];
  /**
   * The `svartzMount` param matcher: whether `param` is the mount, without its leading slash, of a vault with plugin
   * pages. It keeps that vault for {@link isPluginPageName}, which SvelteKit runs next.
   */
  export function isPluginPageMount(param: string): boolean;
  /**
   * The `svartzPage` param matcher: whether a plugin of the vault {@link isPluginPageMount} just accepted claims the
   * first segment of `param`, the path below `/-/`.
   */
  export function isPluginPageName(param: string): boolean;
}

/**
 * Every vault's published index, without Svartz's page runtime: a host that lists notes or links their Markdown
 * imports this instead of `virtual:svartz/host`. Select a vault by `id`; the order follows the config.
 */
declare module "virtual:svartz/index" {
  interface PublishedVault {
    readonly id: string;
    readonly mountPath: string;
    /** SvelteKit's `paths.base`. Entry hrefs start at the app root, so prefix them with it. */
    readonly basePath: string;
    readonly index: import("@svartz/core").Index;
    readonly siteConfig: typeof import("virtual:svartz/artifacts").siteConfig;
  }
  export const vaults: readonly PublishedVault[];
}

/**
 * Server-only. Add `svartzHandle` to `hooks.server` to route `/_svartz/<id>/` to every vault's server plugins.
 * `svartzPage` renders plugin pages under `/-/` from the plugin page route's server `load`.
 */
declare module "virtual:svartz/server" {
  export const svartzHandle: import("@sveltejs/kit").Handle;
  /** The plugin page at `event.url`, or `undefined` when no plugin renders one there. */
  export function svartzPage(event: import("@sveltejs/kit").RequestEvent): Promise<import("@svartz/core").PageResult | undefined>;
}
