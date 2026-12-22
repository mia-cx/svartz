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
	for (const { id, path } of notices.values()) {
		const holder = path ? undefined : ctx.files.find((file) => NOTE.test(file.path) && `/${file.slug}/` === noticeListPath(id));
		if (holder) warn({ path: holder.path, message: `has the address of the notice "${id}", so the pages that carry it are listed nowhere; give the note another name` });
	}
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

/**
 * Adds each page's section notices to its index entry, a protected note's to the one only a password opens, and settles
 * where each notice's list is: the note that defines it, which the notice's own address redirects to, or the theme's
 * page there. A shipped notice whose address something else has gets no list, and nothing links one.
 */
function list(ctx: PluginContext) {
	const sections = ctx.meta.get(SECTIONS) as ReadonlyMap<string, readonly string[]>;
	const withSections = (entry: IndexEntry): IndexEntry => {
		const ids = sections.get(entry.path);
		return ids ? { ...entry, properties: { ...entry.properties, [SECTION_NOTICES]: ids } } : entry;
	};
	const index = { ...ctx.index!, entries: ctx.index!.entries.map(withSections) };
	const protectedEntries = ctx.meta.get('svartz:protectedEntries') as Map<string, IndexEntry[]> | undefined;
	for (const [group, entries] of protectedEntries ?? []) protectedEntries!.set(group, entries.map(withSections));

	const notices = siteNotices(index.entries);
	const { mountPath, theme = [] } = index.routes;
	const reserved = ctx.meta.get('reservedRoutes') as ReadonlySet<string> | undefined;
	const redirects = new Map<string, string>();
	const lists = [...notices.values()].flatMap((notice) => {
		const own = `${mountPath}${noticeListPath(notice.id)}`;
		// The theme's list there is gone from its routes when the host app or a hidden note has the address, and gives way to any other note.
		const generated = theme.includes(own) && !index.routes.notes.includes(own);
		// The theme's routes are fixed, so its list also answers before a category or folder the vault's `theme.routes` puts there.
		const listing = generated ? [...index.tags, ...index.folders].find(({ href }) => href === own) : undefined;
		if (listing) warn({ path: own, message: `lists the pages with the notice "${notice.id}", so the category or folder "${listing.slug}" can't be opened there; set \`theme.routes\` to another path than \`notices\`` });
		const defined = index.entries.find(({ path }) => notice.path !== undefined && path === notice.path)?.href;
		const free = generated || !(index.routes.all.includes(own) || reserved?.has(noticeListPath(notice.id).slice(1, -1)));
		if (defined && free) redirects.set(own, defined);
		const href = defined ?? (generated ? own : undefined);
		return href ? [{ title: notice.title, href, count: pagesCarrying(notice, index.entries, notices, index.metadataFields).length }] : [];
	});
	ctx.meta.set(NOTICE_LISTS, lists);
	ctx.index = {
		...index,
		routes: {
			...index.routes,
			theme: theme.filter((route) => !redirects.has(route)),
			redirects: { ...index.routes.redirects, ...Object.fromEntries(redirects) },
			all: [...new Set([...index.routes.all, ...redirects.keys()])].sort()
		}
	};
}

export const noticeLists = (): SvartzPlugin => ({
	id: 'theme-wiki:notices',
	allocateRoutes: { run: check, options: { enforce: 'post', fatal: true } },
	transformOfm: { run: findSections, options: { enforce: 'post', fatal: true } },
	indexContent: { run: list, options: { enforce: 'post', fatal: true } }
});
