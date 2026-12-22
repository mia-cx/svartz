declare module 'virtual:svartz/theme' {
	import type { Component } from 'svelte';

	type ThemeComponentLoader =
		| (() => Promise<{ default: Component<any> }>)
		| { readonly default: Component<any> };

	export interface RuntimeRouteMatch {
		readonly route: {
			readonly id: string;
			readonly pattern: string;
			readonly layoutSlot?: string;
			readonly component?: ThemeComponentLoader;
		};
		readonly pathname: string;
		readonly params: {
			readonly slug?: string;
		};
		readonly layoutSlot?: string;
		readonly artifactKey?: string;
	}

	export const theme: {
		readonly id: string;
		readonly version: string;
		readonly contractVersion: string;
		readonly layouts: Record<string, ThemeComponentLoader | undefined>;
		readonly components?: Record<string, ThemeComponentLoader | undefined>;
		readonly routes: readonly RuntimeRouteMatch['route'][];
		readonly structuredData?: import('@svartz/core').SvartzTheme['structuredData'];
		/** The theme's forms for its pages' frontmatter, for an editor. */
		readonly pageForms?: import('@svartz/core').SvartzTheme['pageForms'];
	};

	export const routes: readonly RuntimeRouteMatch['route'][];
	export const ready: Promise<void>;

	export function resolveRuntimeRoute(input: {
		pathname: string;
		slug?: string;
	}): RuntimeRouteMatch | undefined;

	export function resolveRouteToArtifactKey(input: {
		pathname: string;
		slug?: string;
	}): string | undefined;
}

declare module 'virtual:svartz/artifacts' {
	import type { Component } from 'svelte';
	import type { IndexEntry, ProtectedGroupPayload } from '@svartz/core';

	export interface RuntimeArtifactRecord {
		readonly key: string;
		readonly path: string;
		readonly type: string;
		readonly noteSlug?: string;
	}

	export type RuntimeIndexEntry = IndexEntry;

	export interface RuntimeSearchDocument {
		readonly id: string;
		readonly slug: string;
		readonly href: string;
		readonly title: string;
		readonly description?: string;
		readonly content: string;
		readonly tags: readonly string[];
		readonly aliases: readonly string[];
	}

	export interface RuntimeTagEntry {
		readonly slug: string;
		readonly title: string;
		readonly noteCount: number;
		readonly href: string;
	}

	export interface RuntimeFolderEntry {
		readonly slug: string;
		readonly title: string;
		readonly noteCount: number;
		readonly noteSlugs: readonly string[];
		readonly noteSlug?: string;
		readonly href: string;
	}

	export const artifacts: ReadonlyMap<string, RuntimeArtifactRecord>;
	export const browserResources: Readonly<Record<string, string>>;
	/**
	 * Mount the vault's browser scripts for `pathname`; `note` is the host-rendered note body they belong to, and
	 * `mountContent` renders HTML through the page's content components, and `pageForms` loads the theme's forms.
	 */
	export function mountBrowserResources(
		pathname: string,
		note?: HTMLElement,
		mountContent?: import("@svartz/core").BrowserScriptContext["mountContent"],
		pageForms?: import("@svartz/core").BrowserScriptContext["pageForms"],
	): Promise<() => void>;
	export function loadProtectedBridgeUrls(ids: readonly string[]): Promise<Readonly<Record<string, string>>>;
	export function hasNoteArtifact(key: string): boolean;
	export function prepareNoteArtifact(key: string): Promise<{ default: Component<any>; svartzProtected?: { slug: string; payloadId: string; payloadPath: string } }>;
	export function getNoteArtifact(
		key: string
	): { default: Component<any>; svartzProtected?: { slug: string; payloadId: string; payloadPath: string } };
	export const index: {
		readonly version: string;
		readonly entries: readonly RuntimeIndexEntry[];
		readonly graph: Readonly<Record<string, readonly string[]>>;
		readonly backlinks: Readonly<Record<string, readonly string[]>>;
		readonly search: readonly RuntimeSearchDocument[];
		readonly tags: readonly RuntimeTagEntry[];
		readonly folders: readonly RuntimeFolderEntry[];
		readonly routes: {
			readonly mountPath: string;
			readonly notes: readonly string[];
			readonly redirects: Readonly<Record<string, string>>;
			readonly tags: readonly string[];
			readonly folders: readonly string[];
			readonly feed: readonly string[];
			readonly theme?: readonly string[];
			readonly all: readonly string[];
		};
		readonly assets: readonly {
			readonly path: string;
			readonly sourcePath: string;
			readonly mimeType?: string;
		}[];
		readonly favicon?: {
			readonly svg?: string;
			readonly png: string;
			readonly appleTouch: string;
			readonly inline: string;
		};
	};
	/** The index with the deployment base applied (`createVaultView`). */
	export const vault: import('@svartz/core').VaultView;
	export const searchOptions: {
		readonly fields: readonly string[];
		readonly storeFields: readonly string[];
		readonly idField: string;
	};
	export const graph: typeof index.graph;
	export const backlinks: typeof index.backlinks;
	export const search: typeof index.search;
	export const tags: typeof index.tags;
	export const folders: typeof index.folders;
	export const routes: typeof index.routes;
	export const assets: typeof index.assets;
	export const searchDocuments: readonly RuntimeSearchDocument[];
	export const searchIndex: unknown;
	export function createUnlockedVault(groups: readonly ProtectedGroupPayload[]): {
		index: typeof index;
		vault: typeof vault;
		searchDocuments: readonly RuntimeSearchDocument[];
		searchIndex: unknown;
	};
	/** Vault-level theme config (everything under `theme:` in svartz.config, minus `base`). */
	export const themeConfig: Readonly<Record<string, unknown>>;
	export const siteConfig: Readonly<{
		title: string;
		description?: string;
		url?: string;
		author?: string;
		image?: string;
		/** True when the build publishes `rss.xml` at the vault root. */
		feed?: boolean;
	}>;
	export const deploymentBasePath: string;
}

declare module 'virtual:svartz/host' {
	interface HostVaultMetadata {
		readonly id: string;
		readonly mountPath: string;
		readonly basePath: string;
		readonly artifacts: Pick<typeof import('virtual:svartz/artifacts'), 'index' | 'siteConfig'>;
	}
	interface PreparedHostVault extends HostVaultMetadata {
		readonly artifacts: typeof import('virtual:svartz/artifacts');
		readonly theme: typeof import('virtual:svartz/theme');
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
