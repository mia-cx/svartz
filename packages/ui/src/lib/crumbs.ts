import type { IndexEntry, VaultView } from '@svartz/core';
import { buildBreadcrumbs, folderBreadcrumbs, type Breadcrumb } from './navigation.js';
import type { ThemeRouteMatch } from './runtime/theme-props.js';

/** The URL of a tag's page, including the mount path; undefined for a tag without one, as when a hidden note has the address. */
export const tagPageHref = (vault: VaultView) => (tag: string): string | undefined => vault.tags.find((candidate) => candidate.slug === tag)?.href;

/**
 * The URL of a tag's page, including the mount path, for tags the index knows or not.
 * @deprecated Use {@link tagPageHref} and leave the link out when it gives none: this one also gives an address to a
 * tag without a page, where a hidden note may ask for its password.
 */
export const tagHrefFor = (vault: VaultView) => (tag: string): string => tagPageHref(vault)(tag) ?? `${vault.routes.mountPath}/tags/${tag}/`;

/**
 * The URL of the listing at `path` below the vault's mount, such as `feed`; undefined where a hidden note has the
 * address, since a link would show readers its password prompt. The index gives every note's address, a hidden one's
 * too, but no entry for a hidden note until the reader unlocks it.
 */
export function listingHref(vault: VaultView, path: string): string | undefined {
	const href = `${vault.routes.mountPath}/${path}/`;
	return vault.routes.notes.includes(href) && !vault.entries.some((entry) => entry.href === href) ? undefined : href;
}

const LIST_TITLES: Record<string, string> = {
	'tags-index': 'Tags',
	tag: 'Tags',
	'folders-index': 'Folders',
	feed: 'Recent notes'
};

/**
 * Breadcrumbs for any page, ending with the page itself (Quartz's `showCurrentPage`).
 * List pages walk through their index route; home and missing pages have none.
 * Themes with other list routes pass their own `titles`.
 */
export function pageCrumbs(
	vault: VaultView,
	entry: IndexEntry | undefined,
	match: ThemeRouteMatch | undefined,
	titles: Readonly<Record<string, string>> = LIST_TITLES
): Breadcrumb[] {
	const home = `${vault.routes.mountPath}/`;
	if (entry) {
		return entry.slug === 'index' ? [] : buildBreadcrumbs(entry.slug, vault.entries, home, vault.folders);
	}
	const id = match?.route.id;
	const slug = match?.params.slug;
	if (id === 'folder' && slug) return folderBreadcrumbs(slug, vault.entries, home, vault.folders);
	const title = id ? titles[id] : undefined;
	if (!title) return [];

	// `/tags/:slug` and `/tags` share a prefix; detail pages link back to the index.
	const prefix = match!.route.pattern.replace(/\/:slug$/, '');
	const crumbs: Breadcrumb[] = [{ title: 'Home', href: home }];
	const index = listingHref(vault, prefix.slice(1));
	if (index) crumbs.push({ title, href: index });
	if (id === 'tag' && slug) {
		const tag = vault.tags.find((candidate) => candidate.slug === slug);
		crumbs.push({ title: tag?.title ?? slug, href: tag?.href ?? `${vault.routes.mountPath}${prefix}/${slug}/` });
	}
	return crumbs;
}
