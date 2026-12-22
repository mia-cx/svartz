/** The build's side of notices: warnings for what is wrong, the sections that carry one, and the lists for moderators. */
import type { IndexEntry, PluginContext, SvartzPlugin } from '@svartz/core';
import { NOTE, sourceOf, warn } from '../page-types/plugin.js';
import { noticeListPath, pageNotices, pagesCarrying, readNotices, SECTION_NOTICES, siteNotices, type Notices } from './notices.js';

/** The vault's notices, by the stages after routes. */
const NOTICES = 'theme-wiki:notices';
/** Each note's section notices by its path, from the callouts in it. */
const SECTIONS = 'theme-wiki:sectionNotices';
/** The notices' lists, which `@svartz/plugin-moderation` links from the dashboard: `{ title, href, count }[]`. */
const NOTICE_LISTS = 'svartz:noticeLists';

/** The marker the pipeline leaves for a callout, which code and comments never get. */
const CALLOUT = /<span class="callout-marker" data-callout="([^"]+)"/g;

/** Once unpublished notes are gone, and before any stage that repeats for each past version `@svartz/plugin-history` compiles. */
function check(ctx: PluginContext) {
	const notes = ctx.files.filter(({ path }) => NOTE.test(path)).map(sourceOf);
	const { notices, problems } = readNotices(notes);
	problems.forEach(warn);
	const metadataFields = Object.values(ctx.config.frontmatter).filter((field) => typeof field === 'string');
	for (const note of notes) pageNotices(note, notices, metadataFields).problems.forEach(warn);
	ctx.meta.set(NOTICES, notices);
	ctx.meta.set(SECTIONS, new Map());
}

/** Before embeds: a section belongs to the page it was written on, not to each page that embeds it. */
function findSections(ctx: PluginContext) {
	const notices = ctx.meta.get(NOTICES) as Notices;
	ctx.meta.set(
		SECTIONS,
		new Map(
			ctx.files.flatMap(({ path, content }) => {
				const ids = NOTE.test(path) ? [...content.matchAll(CALLOUT)].map((match) => match[1]!).filter((type) => notices.has(type)) : [];
				return ids.length > 0 ? [[path, [...new Set(ids)]] as const] : [];
			})
		)
	);
}

/** Protected notes get theirs in the entries only a password opens. */
function list(ctx: PluginContext) {
	const sections = ctx.meta.get(SECTIONS) as ReadonlyMap<string, readonly string[]>;
	const withSections = (entry: IndexEntry): IndexEntry => {
		const ids = sections.get(entry.path);
		return ids ? { ...entry, properties: { ...entry.properties, [SECTION_NOTICES]: ids } } : entry;
	};
	const index = { ...ctx.index!, entries: ctx.index!.entries.map(withSections) };
	ctx.index = index;
	const protectedEntries = ctx.meta.get('svartz:protectedEntries') as Map<string, IndexEntry[]> | undefined;
	for (const [group, entries] of protectedEntries ?? []) protectedEntries!.set(group, entries.map(withSections));

	const notices = siteNotices(index.entries);
	ctx.meta.set(
		NOTICE_LISTS,
		[...notices.values()].flatMap((notice) => {
			const generated = `${index.routes.mountPath}${noticeListPath(notice.id)}`;
			// A route of the host app, or a note only a password opens, may hold the generated list's address.
			const listed = index.routes.theme?.includes(generated) && !index.routes.notes.includes(generated);
			const href = notice.path ? index.entries.find(({ path }) => path === notice.path)?.href : listed && generated;
			const count = pagesCarrying(notice, index.entries, notices, index.metadataFields).length;
			return href ? [{ title: notice.title, href, count }] : [];
		})
	);
}

export const noticeLists = (): SvartzPlugin => ({
	id: 'theme-wiki:notices',
	allocateRoutes: { run: check, options: { enforce: 'post', fatal: true } },
	transformOfm: { run: findSections, options: { enforce: 'post', fatal: true } },
	indexContent: { run: list, options: { enforce: 'post', fatal: true } }
});
