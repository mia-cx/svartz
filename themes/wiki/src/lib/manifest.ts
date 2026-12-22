import type { MinimalThemeConfig } from '@svartz/theme-minimal';

/** The vault's `theme` settings for the wiki. */
export interface WikiThemeConfig extends MinimalThemeConfig {
	/** The vault folder whose pages define page types. Default: `types`. */
	typesFolder?: string;
}

/** Who the wiki theme is, shared by its runtime and build extensions. The release script keeps `version` in step with the package. */
export const wikiIdentity = {
	id: '@svartz/theme-wiki',
	name: 'wiki',
	displayName: 'Svartz Wiki',
	description: 'A wiki: infoboxes, categories, recent changes, and references.',
	version: '2.7.0',
} as const;
