import type { IndexEntry, VaultView } from '@svartz/core';
import type { PageChoice, PageRenderer, ThemeExtension } from './extension.js';

type Page = Pick<IndexEntry, 'slug' | 'path' | 'properties'>;

/** A composed site's themes: the first styles the site; all of them render pages. */
export interface Composition {
	readonly primary: ThemeExtension;
	readonly extensions: readonly ThemeExtension[];
	/** The vault's `theme` settings, for renderers. */
	readonly themeConfig?: Readonly<Record<string, unknown>>;
}

/** @deprecated Nothing throws it: a mistake in a page's theme gives a warning in the build. */
export class ThemeSelectionError extends Error {
	override readonly name = 'ThemeSelectionError';
}

const shortName = (extension: ThemeExtension) => extension.name ?? extension.id.replace(/^@svartz\/theme-/, '');

/** The composed theme a `theme:` value names, by short name or package name. */
export function themeNamed(composition: Composition, value: string): ThemeExtension | undefined {
	return composition.extensions.find((extension) => value === extension.id || value === shortName(extension));
}

const themeKey = (page: Page | undefined) => {
	const value = page?.properties?.theme;
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

const warned = new Set<string>();

/** Says a mistake once, in the build's log and never in a reader's browser: many pages ask for one page's theme. */
function warnOnce(message: string): void {
	if (typeof window !== 'undefined' || warned.has(message)) return;
	warned.add(message);
	console.warn(`[svartz:theme] ${message}`);
}

/** The nearest of `pages` whose `theme:` names a theme the site has, and that theme. The others' are ignored. */
function namedTheme(composition: Composition, pages: readonly Page[]): ThemeExtension | undefined {
	for (const page of pages) {
		const named = themeKey(page);
		if (named === undefined) continue;
		const theme = themeNamed(composition, named);
		if (theme) return theme;
		const names = composition.extensions.map(shortName).join(', ');
		warnOnce(`${page.path ?? page.slug}: \`theme: ${named}\` isn't one of this site's themes (${names}), so it is ignored`);
	}
	return undefined;
}

/**
 * The theme and renderer for a page. The page's own `theme:` wins, then the
 * nearest folder note's (`folderNotes`, nearest first), then whichever
 * renderer detects the page from its frontmatter. A page none of that picks is
 * a plain note in the primary theme, and gets `undefined`. `vault` is the
 * page's vault, for renderers that read more than the page itself.
 *
 * A mistake never stops the page: the build warns, naming it, and a `theme:`
 * the site doesn't compose is ignored. A page two renderers detect, or whose
 * metadata one rejects, is a plain note.
 */
export function choosePage(composition: Composition, page: Page, folderNotes: readonly Page[] = [], vault?: Pick<VaultView, 'entries' | 'metadataFields' | 'fieldKinds'>): PageChoice | undefined {
	const site = vault && { entries: vault.entries, metadataFields: vault.metadataFields, fieldKinds: vault.fieldKinds, themeConfig: composition.themeConfig ?? {} };
	const where = page.path ?? page.slug;
	const chosen = namedTheme(composition, [page, ...folderNotes]);

	const plain = chosen && chosen !== composition.primary ? { theme: chosen } : undefined;
	const claims: { theme: ThemeExtension; renderer: PageRenderer; data: unknown }[] = [];
	for (const theme of chosen ? [chosen] : composition.extensions) {
		for (const renderer of theme.renderers ?? []) {
			try {
				const data = renderer.detect(page.properties, page as IndexEntry, site);
				if (data !== undefined) claims.push({ theme, renderer, data });
			} catch (error) {
				warnOnce(`${where}: the ${renderer.id} renderer rejected its metadata, so the page shows as a plain note: ${error instanceof Error ? error.message : String(error)}`);
				return plain;
			}
		}
	}
	// One renderer listed by two themes (a shared schema renderer) is one claim.
	const distinct = [...new Map(claims.map((claim) => [claim.renderer, claim])).values()];
	if (distinct.length === 1) return distinct[0];
	if (distinct.length > 1) {
		warnOnce(`${where}: ${distinct.map((claim) => `${claim.renderer.id} (${claim.theme.id})`).join(' and ')} both render it, so it shows as a plain note. Set \`theme:\` to choose one`);
	}
	return plain;
}

/**
 * The theme that lists a folder's page: the folder note's `theme:`, then its
 * ancestors' (`folderNotes`, nearest first), then the primary theme.
 */
export const folderTheme = (composition: Composition, folderNotes: readonly Page[]): ThemeExtension =>
	namedTheme(composition, folderNotes) ?? composition.primary;
