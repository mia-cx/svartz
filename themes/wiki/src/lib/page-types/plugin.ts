/** The build's side of page types: warnings for what is wrong, and backlinks from link fields. */
import { posix } from 'node:path';
import type { PluginContext, ProcessedFile, RawLink, SvartzPlugin } from '@svartz/core';
import { definedBy, pageProblems, pageTypeOf, readFields, readPageTypes, typesFolder, type PageSource, type Problem } from './page-types.js';

const NOTE = /\.(?:md|mdx|svx)$/i;
/** The frontmatter `core:emit-images` takes a page's preview image from. */
const PREVIEW_IMAGES = new Set(['image', 'cover', 'socialImage']);

/** `Map%202.png` as `Map 2.png`; a name with a bare `%` stays as written. */
function decoded(name: string): string {
	try {
		return decodeURIComponent(name);
	} catch {
		return name;
	}
}

/** Whether `name`, on the note at `path`, names one of the published `attachments`, by the rules `assetHref` resolves by. */
function isPublished(name: string, path: string, attachments: readonly string[]): boolean {
	return [name, decoded(name)].some((spelling) => {
		const relative = posix.join(posix.dirname(path), spelling).toLowerCase();
		const fromRoot = spelling.replace(/^\/+/, '').toLowerCase();
		const sameName = attachments.filter((attachment) => posix.basename(attachment) === posix.basename(fromRoot));
		return sameName.length === 1 || attachments.includes(relative) || attachments.includes(fromRoot);
	});
}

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
	problems.forEach(warn);
	// `type:` may mean anything to a vault that defines no page types.
	if (types.size === 0) return;

	const attachments = ctx.files.filter(({ path }) => !NOTE.test(path)).map(({ path }) => path.toLowerCase());
	// A missing image in these fields is one of the warnings below, so it doesn't fail the build as in other fields.
	const checkedImages = new Map<string, ReadonlySet<string>>();
	ctx.meta.set('svartz:checkedImages', checkedImages);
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
		const images = type.fields.filter(({ name, kind }) => PREVIEW_IMAGES.has(name) && kind.attachment);
		checkedImages.set(file.path, new Set(images.map(({ name }) => name)));

		const links = new Map<string, RawLink>((file.rawLinks ?? []).map((link) => [link.raw, link]));
		for (const { name, definition, result } of readFields(type, page.properties)) {
			if (!definition || !result.ok) continue;
			for (const link of definition.kind.links?.(result.value) ?? []) {
				if (!links.has(link.raw)) links.set(link.raw, { ...link, type: 'wikilink' });
			}
			const attachment = definition.kind.attachment?.(result.value);
			if (attachment !== undefined && !isPublished(attachment, file.path, attachments)) {
				warn({ path: file.path, field: name, message: `names the file "${attachment}", which isn't published; use its web address` });
			}
		}
		file.rawLinks = [...links.values()];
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
