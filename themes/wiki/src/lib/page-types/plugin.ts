/** The build's side of page types: warnings for what is wrong, backlinks from link fields, and categories. */
import { attachmentPath, type PluginContext, type ProcessedFile, type RawLink, type SvartzPlugin } from '@svartz/core';
import { listProblems } from './lists.js';
import { fieldKindsWith } from './plugin-kinds.js';
import {
	definedBy,
	pageCategories,
	pageProblems,
	pageTypeOf,
	readFields,
	readPageTypes,
	typesFolder,
	withRecords,
	type FieldDefinition,
	type PageSource,
	type PageType,
	type Problem
} from './page-types.js';

/** A note's file, as opposed to an attachment's. */
export const NOTE = /\.(?:md|mdx|svx)$/i;

/** Prints what is wrong with a note's frontmatter, naming the note and the field. */
export const warn = ({ path, field, message }: Problem) =>
	console.warn(`[svartz:theme-wiki] ${path}: ${field === undefined ? '' : `field "${field}" `}${message}`);

export const sourceOf = ({ path, frontmatter }: ProcessedFile): PageSource => ({ path, properties: frontmatter ?? {} });

/** The typed notes' types, by the note's path, from {@link readNotes} to {@link fileIntoCategories}. */
const TYPED_NOTES = 'theme-wiki:typedNotes';

function readNotes(ctx: PluginContext) {
	const notes = ctx.files.filter(({ path }) => NOTE.test(path));
	const { dateFormat: _, ...metadataKeys } = ctx.config.frontmatter;
	const { types, problems } = readPageTypes(notes.map(sourceOf), {
		folder: typesFolder(ctx.config.theme),
		kinds: fieldKindsWith(ctx.fieldKinds),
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
	// Asked of the types, not the pages: see `core:index`.
	const givesCategories = (field: FieldDefinition): boolean => field.category !== undefined || (field.kind.fields?.(field.settings) ?? []).some(givesCategories);
	ctx.meta.set('svartz:categoryTitles', [...types.values()].some(({ fields }) => fields.some(givesCategories)));
	const typedNotes = new Map<string, PageType>();
	ctx.meta.set(TYPED_NOTES, typedNotes);

	// Files only protected pages publish stay encrypted, so no field can show them.
	const published = ctx.meta.get('svartz:publicAssetPaths') as ReadonlySet<string> | undefined;
	const attachments = ctx.files.map(({ path }) => path).filter((path) => !NOTE.test(path) && (!published || published.has(path)));
	for (const file of notes) {
		const page = sourceOf(file);
		listProblems(page, types).forEach(warn);
		// `type:` may mean anything to a vault that defines no page types.
		if (types.size === 0) continue;
		const type = pageTypeOf(page, types);
		if (!type) {
			const named = page.properties.type;
			if (typeof named === 'string' && named.trim() && !definedBy(file.path, types)) {
				warn({ path: file.path, message: `has the type "${named}", which no page in the types folder defines` });
			}
			continue;
		}
		typedNotes.set(file.path, type);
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
	}
}

/**
 * Files typed notes under the categories their fields give. Links are resolved by now, so a category made from one is
 * named by the title of the page it leads to, unless that page is protected.
 */
function fileIntoCategories(ctx: PluginContext) {
	const typedNotes = ctx.meta.get(TYPED_NOTES) as ReadonlyMap<string, PageType>;
	if (typedNotes.size === 0) return;
	const { mountPath, frontmatter: keys } = ctx.config;
	const publicNotes = new Map(ctx.files.filter(({ path, protection }) => NOTE.test(path) && !protection).map((file) => [file.slug, file]));
	for (const file of ctx.files) {
		const type = typedNotes.get(file.path);
		if (!type) continue;
		const categories = pageCategories(type, file.frontmatter ?? {}, ({ raw }) => {
			const href = file.linkTargets?.[raw];
			const slug = href?.slice((mountPath ?? '').length).replace(/^\/|\/$/g, '');
			const title = slug === undefined ? undefined : publicNotes.get(slug || 'index')?.frontmatter?.[keys.titleField];
			return typeof title === 'string' && title ? title : undefined;
		});
		file.categories = [...(file.categories ?? []), ...categories];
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
	allocateRoutes: { run: readNotes, options: { enforce: 'post', fatal: true } },
	indexContent: { run: fileIntoCategories, options: { enforce: 'pre', fatal: true } }
});
