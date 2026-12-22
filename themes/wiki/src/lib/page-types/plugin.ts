/** The build's side of page types: warnings for what is wrong, backlinks from link fields, and categories. */
import { attachmentPath, type PluginContext, type ProcessedFile, type RawLink, type SvartzPlugin } from '@svartz/core';
import {
	definedBy,
	pageCategories,
	pageProblems,
	pageTypeOf,
	readFields,
	readPageTypes,
	typesFolder,
	withRecords,
	type PageSource,
	type Problem
} from './page-types.js';

const NOTE = /\.(?:md|mdx|svx)$/i;

const warn = ({ path, field, message }: Problem) =>
	console.warn(`[svartz:theme-wiki] ${path}: ${field === undefined ? '' : `field "${field}" `}${message}`);

const sourceOf = ({ path, frontmatter }: ProcessedFile): PageSource => ({ path, properties: frontmatter ?? {} });

function run(ctx: PluginContext) {
	const notes = ctx.files.filter(({ path }) => NOTE.test(path));
	const { dateFormat: _, ...metadataKeys } = ctx.config.frontmatter;
	const { types, problems } = readPageTypes(notes.map(sourceOf), {
		folder: typesFolder(ctx.config.theme),
		metadataFields: Object.values(metadataKeys)
	});
	problems.filter(({ fatal }) => !fatal).forEach(warn);
	const fatal = problems.filter((problem) => problem.fatal);
	if (fatal.length > 0) throw new Error(fatal.map(({ path, message }) => `${path} ${message}`).join('\n'));
	// A page type decides what its fields hold, so one the preview can't use doesn't fail the build: its kind has
	// refused it with a warning, or it was never meant as a file, such as a book's `cover: soft`.
	const checkedImages = new Map<string, ReadonlySet<string>>();
	// Set even without page types: a dev server keeps `ctx.meta` from build to build.
	ctx.meta.set('svartz:checkedImages', checkedImages);
	// `type:` may mean anything to a vault that defines no page types.
	if (types.size === 0) return;

	// Files only protected pages publish stay encrypted, so no field can show them.
	const published = ctx.meta.get('svartz:publicAssetPaths') as ReadonlySet<string> | undefined;
	const attachments = ctx.files.map(({ path }) => path).filter((path) => !NOTE.test(path) && (!published || published.has(path)));
	for (const file of notes) {
		const page = sourceOf(file);
		const type = pageTypeOf(page, types);
		if (!type) {
			const named = page.properties.type;
			if (typeof named === 'string' && named.trim() && !definedBy(file.path, types)) {
				warn({ path: file.path, message: `has the type "${named}", which no page in the types folder defines` });
			}
			continue;
		}
		pageProblems(page, type).forEach(warn);
		checkedImages.set(file.path, new Set(type.fields.map(({ name }) => name)));

		const links = new Map<string, RawLink>((file.rawLinks ?? []).map((link) => [link.raw, link]));
		for (const { name, definition, result } of withRecords(readFields(type, page.properties))) {
			if (!definition || !result.ok) continue;
			for (const link of definition.kind.links?.(result.value) ?? []) {
				if (!links.has(link.raw)) links.set(link.raw, { ...link, type: 'wikilink' });
			}
			const attachment = definition.kind.attachment?.(result.value);
			if (attachment !== undefined && !attachmentPath(attachments, file.path, attachment)) {
				warn({ path: file.path, field: name, message: `names the file "${attachment}", which isn't published; use its web address` });
			}
		}
		file.rawLinks = [...links.values()];
		file.categories = pageCategories(type, page.properties);
	}
}

/**
 * Checks every typed page and hands the pages its link fields name to `core:resolve-links`, which resolves them as it
 * does links in the body: they reach the graph and "What links here", and unpublished or protected pages stay out.
 *
 * It runs once routes are allocated, after unpublished notes are gone. A later stage would repeat every warning for
 * each past version `@svartz/plugin-history` compiles.
 */
export const pageTypes = (): SvartzPlugin => ({
	id: 'theme-wiki:page-types',
	allocateRoutes: { run, options: { enforce: 'post', fatal: true } }
});
