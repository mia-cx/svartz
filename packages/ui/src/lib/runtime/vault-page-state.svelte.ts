import type { Component } from 'svelte';
import { createVaultEntryView, decodeRoutePath, type BrowserScriptContext, type ProtectedGroupPayload } from '@svartz/core';
import { getContentPage, setContentPage } from '../content-page.js';
import { setDeploymentBase } from '../deployment-base.js';
import { browser } from '$app/environment';
import {
	resolveContentComponents,
	type ContentComponentOverrides,
	type ContentComponents
} from './content-components.js';
import type { ProtectedNoteReference } from './protected-client.js';

type ThemeModule = typeof import('virtual:svartz/theme');
type ArtifactsModule = typeof import('virtual:svartz/artifacts');

export interface VaultPageInput {
	/** The encoded app URL pathname with the deployment base already removed. */
	readonly appPathname: string;
	readonly runtimeTheme: ThemeModule;
	readonly artifacts: ArtifactsModule;
	readonly contentComponents: ContentComponentOverrides;
	/** A plugin page under `/-/`: it matches no theme route and renders no note. */
	readonly pluginPage?: boolean;
}

export type PageModule = {
	default: Component<any>;
	svartzProtected?: ProtectedNoteReference;
};

export function normalizeSlug(currentPathname: string): string | undefined {
	if (currentPathname === '/') return undefined;
	return currentPathname.replace(/^\/+|\/+$/g, '');
}

export function artifactKeyToSlug(artifactKey: string | undefined): string | undefined {
	if (!artifactKey) return undefined;
	return artifactKey.replace(/^pages\//, '').replace(/\.svelte$/, '');
}

/** Per-page vault state shared by the full theme page and the single-note body renderer. */
export class VaultPageState {
	#input: () => VaultPageInput;

	/** Construct during component init: it gives descendants the vault's deployment base, and content components their page. */
	constructor(input: () => VaultPageInput) {
		this.#input = input;
		setDeploymentBase(() => this.artifacts.deploymentBasePath);
		setContentPage(() => ({
			vault: this.vault,
			title: this.entry?.title,
			titleOf: (slug) => this.vault.note(slug)?.entry.title ?? this.#unlockedHidden(slug)?.title
		}));
	}

	unlockedGroups = $state<ReadonlyMap<string, ProtectedGroupPayload>>(new Map());

	revealGroup = (id: string, payload: ProtectedGroupPayload): void => {
		this.unlockedGroups = new Map([...this.unlockedGroups, [id, payload]]);
	};

	hideGroup = (id: string): void => {
		const next = new Map(this.unlockedGroups);
		next.delete(id);
		this.unlockedGroups = next;
	};

	artifacts = $derived.by(() => this.#input().artifacts);
	// Decode only for index/artifact matching; the page keeps the request URL for relative assets and metadata.
	appPathname = $derived.by(() => decodeRoutePath(this.#input().appPathname) ?? '');
	discovery = $derived(this.artifacts.createUnlockedVault([...this.unlockedGroups.values()]));
	vault = $derived(this.discovery.vault);
	index = $derived(this.discovery.index);
	theme = $derived.by(() => this.#input().runtimeTheme.theme);
	contentComponents = $derived.by(() =>
		resolveContentComponents(
			this.#input().contentComponents,
			this.theme.components as Parameters<typeof resolveContentComponents>[1]
		)
	);

	vaultPathname = $derived.by(() => {
		const appPathname = this.appPathname;
		const mountPath = this.artifacts.routes.mountPath;
		return mountPath && appPathname.startsWith(`${mountPath}/`)
			? appPathname.slice(mountPath.length)
			: appPathname === mountPath
				? '/'
				: appPathname;
	});

	canonicalEntry = $derived.by(() => {
		const appPathname = this.appPathname;
		return this.index.entries.find(
			(candidate) =>
				candidate.href === (appPathname.endsWith('/') ? appPathname : `${appPathname}/`)
		);
	});

	runtimeRoute = $derived.by(() => {
		if (this.#input().pluginPage) return undefined;
		const match = this.#input().runtimeTheme.resolveRuntimeRoute({
			pathname: this.vaultPathname,
			slug: normalizeSlug(this.vaultPathname)
		});
		// A note wins over a page the theme has at its address. A hidden one isn't in the index, so its artifact tells.
		const key = match?.route.component ? match.artifactKey : undefined;
		const slug = this.canonicalEntry?.slug ?? (key && this.artifacts.hasNoteArtifact(key) ? artifactKeyToSlug(key) : undefined);
		if (!slug || match?.route.id === 'note') return match;
		const noteRoute = this.theme.routes.find((route) => route.id === 'note');
		return noteRoute
			? {
					route: noteRoute,
					pathname: this.vaultPathname,
					params: { slug },
					layoutSlot: noteRoute.layoutSlot,
					artifactKey: `pages/${slug}.svelte`
				}
			: match;
	});

	/** An unlocked group's note that no list names, so the vault doesn't have it. */
	#unlockedHidden(slug: string) {
		return [...this.unlockedGroups.values()].flatMap((group) => group.entries).find((candidate) => candidate.slug === slug);
	}

	entry = $derived.by(() => {
		const slug = artifactKeyToSlug(this.runtimeRoute?.artifactKey);
		if (!slug) return undefined;
		const listed = this.vault.entries.find((candidate) => candidate.slug === slug);
		if (listed) return listed;
		const hidden = this.#unlockedHidden(slug);
		return hidden ? createVaultEntryView(hidden, this.artifacts.deploymentBasePath) : undefined;
	});

	/** The common props every theme layout and page body receive. */
	themeProps = $derived({
		assets: this.artifacts.assets,
		themeConfig: this.artifacts.themeConfig,
		site: this.artifacts.siteConfig,
		route: this.runtimeRoute?.route,
		match: this.runtimeRoute,
		entry: this.entry,
		index: this.index,
		vault: this.vault,
		graph: this.index.graph,
		backlinks: this.index.backlinks,
		folders: this.vault.folders,
		routes: this.artifacts.routes,
		search: this.index.search,
		searchDocuments: this.discovery.searchDocuments,
		searchIndex: this.discovery.searchIndex,
		searchOptions: this.artifacts.searchOptions,
		tags: this.vault.tags
	});

	#loadPageForms = () => this.theme.pageForms!({ vault: this.vault, themeConfig: this.artifacts.themeConfig });
	/** Loads the theme's forms for its pages' frontmatter, when it has them. */
	pageForms: BrowserScriptContext['pageForms'] = $derived(this.theme.pageForms && this.#loadPageForms);

	noteModule: PageModule | undefined = $derived(
		this.runtimeRoute &&
			!this.runtimeRoute.route.component &&
			this.runtimeRoute.artifactKey &&
			this.artifacts.hasNoteArtifact(this.runtimeRoute.artifactKey)
			? this.artifacts.getNoteArtifact(this.runtimeRoute.artifactKey)
			: undefined
	);
}

/**
 * Mount the vault's plugin browser scripts while rendered. Returning `undefined` mounts nothing.
 * They remount when `pathname` or the rendered note (`noteHref`) changes: unlocking a hidden
 * note renders its header, and the page-actions region in it, without navigating. `note` is the
 * body a host page's `SvartzNoteContent` renders, which scripts then work on instead of the document's.
 * `contentComponents` are the page's, which scripts render HTML through (`context.mountContent`), on the page's site.
 * `pageForms` loads the theme's forms, for a script that edits frontmatter.
 * Call it during component init, after the page's `VaultPageState` is constructed.
 */
export function useBrowserResources(
	input: () =>
		| {
				artifacts: ArtifactsModule;
				pathname: string;
				contentComponents: ContentComponents;
				pageForms?: BrowserScriptContext['pageForms'];
				noteHref?: string;
				note?: HTMLElement;
		  }
		| undefined
): void {
	const page = getContentPage();
	$effect(() => {
		if (!browser) return;
		// Calling `input` tracks everything it reads, `noteHref` included; scripts get the pathname and note.
		const resources = input();
		if (!resources) return;
		const { artifacts, pathname, note, contentComponents, pageForms } = resources;
		// The renderer loads only when a script first shows content.
		const mountContent = async (target: HTMLElement) =>
			(await import('./mount-content.svelte.js')).mountContent(target, contentComponents, () => page()?.vault);
		let released = false;
		let dispose: (() => void) | undefined;
		void artifacts
			.mountBrowserResources(pathname, note, mountContent, pageForms)
			.then((cleanup) => {
				if (released) cleanup();
				else dispose = cleanup;
			})
			.catch((error: unknown) =>
				console.error('[svartz:web] browser resource mount failed', error)
			);
		return () => {
			released = true;
			dispose?.();
		};
	});
}
