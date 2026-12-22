/** What the wiki's build plugins run in, for tests that take notes through the real pipeline. */
import type { PluginContext, ProcessedFile, RegisteredFieldKind } from '@svartz/core';

export const note = (path: string, frontmatter: string, body = ''): ProcessedFile => ({
	path,
	slug: path.replace(/\.md$/, '').toLowerCase(),
	extension: '.md',
	content: `---\n${frontmatter}\n---\n${body}`
});

export interface BuildOptions {
	readonly theme?: object;
	readonly frontmatter?: object;
	readonly passwordGroups?: object;
	readonly mountPath?: string;
	readonly meta?: object;
	readonly fieldKinds?: readonly RegisteredFieldKind[];
}

/** A build of `files` that has run no stage yet. */
export const contextOf = (files: ProcessedFile[], { theme, frontmatter, passwordGroups = {}, mountPath = '', meta, fieldKinds }: BuildOptions = {}) =>
	({
		config: {
			id: 'wiki',
			path: '/vault',
			include: [],
			exclude: [],
			publicationMode: 'exclusion',
			linkResolution: 'closest',
			theme: { base: '@svartz/theme-wiki', ...theme },
			frontmatter: {
				titleField: 'title',
				descriptionField: 'description',
				tagsField: 'tags',
				aliasesField: 'aliases',
				createdAtField: 'created_at',
				updatedAtField: 'updated_at',
				publishedField: 'published_at',
				...frontmatter
			},
			mountPath,
			site: { title: 'Wiki' },
			discovery: { socialImages: { enabled: false }, favicon: { enabled: false } },
			target: { type: 'static' },
			passwordGroups,
			plugins: []
		},
		fieldKinds,
		files,
		artifacts: new Map(),
		meta: new Map<string, unknown>([['svartz:theme', { routes: [] }], ...Object.entries({ ...meta })])
	}) as unknown as PluginContext;
