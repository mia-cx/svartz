/**
 * Notices: short banners that tell readers the state of a page or a section. A note in the vault's `notices/` folder
 * defines one, named by its file, and Svartz ships five. Definitions and pages are read from plain frontmatter, in the
 * build and the browser alike.
 *
 * ```yaml
 * # notices/Ongoing war.md, for `notices: [ongoing-war]` and `> [!ongoing-war]`
 * title: Ongoing war
 * icon: swords
 * tone: caution
 * text: "{page} is still being fought, so this may change from day to day."
 * ```
 */
import { pageAccess } from '@svartz/core';
import { isEmpty, plainText, type Properties } from '../page-types/kinds.js';
import type { PageSource, Problem } from '../page-types/page-types.js';

/** The vault folder notices are defined in, and the address their lists are under. */
const FOLDER = 'notices';

/** How much a notice matters to a reader, least first. */
export const NOTICE_TONES = ['info', 'caution', 'critical'] as const;
export type NoticeTone = (typeof NOTICE_TONES)[number];

/** The Lucide icons a notice can use. Named here, so a page carries these few and not Lucide's 1,600. */
export const NOTICE_ICONS = [
	...['book-open', 'calendar', 'clock', 'construction', 'eye-off', 'flag', 'hammer', 'heart', 'history'],
	...['image', 'info', 'languages', 'lock', 'map-pin', 'megaphone', 'octagon-alert', 'quote', 'scale'],
	...['shield', 'sprout', 'star', 'swords', 'triangle-alert', 'trophy', 'users']
] as const;
export type NoticeIconName = (typeof NOTICE_ICONS)[number];

const TONE_ICONS: Readonly<Record<NoticeTone, NoticeIconName>> = { info: 'info', caution: 'triangle-alert', critical: 'octagon-alert' };

export interface Notice {
	/** What pages put in `notices:`, and the callout type that flags a section. */
	readonly id: string;
	readonly title: string;
	readonly icon: NoticeIconName;
	readonly tone: NoticeTone;
	/** What it tells readers, with `{page}` standing for the page's title. */
	readonly text?: string;
	/** The note that defines it; absent for one Svartz ships that the vault leaves as it is. */
	readonly path?: string;
}

export type Notices = ReadonlyMap<string, Notice>;

/** The notices every wiki has. */
export const builtInNotices: Notices = new Map(
	(
		[
			{ id: 'stub', title: 'Stub', icon: 'sprout', tone: 'info', text: "There's more to say about {page}." },
			{ id: 'outdated', title: 'Outdated', icon: 'history', tone: 'caution', text: '{page} has changed since this was written.' },
			{ id: 'disputed', title: 'Disputed', icon: 'scale', tone: 'critical', text: 'Editors disagree about whether this is accurate.' },
			{ id: 'needs-sources', title: 'Needs sources', icon: 'quote', tone: 'caution', text: "Some of this doesn't say where it comes from." },
			{ id: 'ongoing', title: 'Ongoing', icon: 'clock', tone: 'info', text: '{page} is still in progress, so this may change.' }
		] satisfies Notice[]
	).map((notice) => [notice.id, notice])
);

/** A notice's name as an id, spelled as the pipeline spells a callout's type: `Needs sources` is `needs-sources`. */
export const noticeId = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');

const oneOf = <T extends string>(options: readonly T[], value: unknown) => options.find((option) => option === value);

/** A note that may define a notice. The published index holds its title apart from its frontmatter. */
export interface NoticeSource extends PageSource {
	readonly title?: string;
}

/** The id of the notice a note's file name would define, or undefined for one outside the folder and for its index. */
function idFrom(path: string): string | undefined {
	// Its URL is lowercase however the folder is written, and so is the shipped list's it replaces.
	if (!path.toLowerCase().startsWith(`${FOLDER}/`)) return undefined;
	const id = noticeId(path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, ''));
	return id === 'index' || id === '_index' ? undefined : id;
}

/**
 * The vault's notices by id: the ones Svartz ships, then each note in `notices/` that shares a shipped one's name or
 * sets `icon`, `tone` or `text`. What a note leaves out comes from the shipped notice it replaces. A setting that
 * can't be read is left out too, so one bad edit never hides a notice. A password-protected note defines nothing:
 * public pages can't show what only some readers can open.
 */
export function readNotices(pages: readonly NoticeSource[]): { notices: Notices; problems: readonly Problem[] } {
	const notices = new Map(builtInNotices);
	const problems: Problem[] = [];
	for (const { path, title, properties } of [...pages].sort((left, right) => (left.path < right.path ? -1 : 1))) {
		const id = idFrom(path);
		if (id === undefined) continue;
		const { icon, tone, text } = properties;
		const builtIn = builtInNotices.get(id);
		if (!builtIn && [icon, tone, text].every(isEmpty)) continue;
		const problem = (message: string, field?: string) => problems.push({ path, field, message });

		if (pageAccess(properties).protected) {
			problem(`is password-protected, so it doesn't define the notice "${id}"`);
			continue;
		}
		const other = notices.get(id)?.path;
		if (other) {
			problem(`defines the notice "${id}", which ${other} already defines`);
			continue;
		}
		const readTone = oneOf(NOTICE_TONES, tone);
		if (!isEmpty(tone) && !readTone) problem(`expected one of ${NOTICE_TONES.join(', ')}, got "${plainText(tone)}"`, 'tone');
		const readIcon = oneOf(NOTICE_ICONS, icon);
		if (!isEmpty(icon) && !readIcon) problem(`expected one of ${NOTICE_ICONS.join(', ')}, got "${plainText(icon)}"`, 'icon');
		const readText = typeof text === 'string' && !isEmpty(text) ? text.trim() : undefined;
		if (!isEmpty(text) && !readText) problem(`expected text in quotes, got "${plainText(text)}"`, 'text');

		const settledTone = readTone ?? builtIn?.tone ?? 'info';
		notices.set(id, {
			id,
			title: title?.trim() || builtIn?.title || id,
			// A new tone brings its own icon, unless the note or the shipped notice's own tone settles it.
			icon: readIcon ?? (builtIn?.tone === settledTone ? builtIn.icon : TONE_ICONS[settledTone]),
			tone: settledTone,
			text: readText ?? builtIn?.text,
			path
		});
	}
	return { notices, problems };
}

/** The notice the note at `path` defines. */
export const noticeAt = (path: string, notices: Notices) => [...notices.values()].find((notice) => notice.path === path);

/**
 * The notices a page's `notices:` names, in its order and each once, and what is wrong with the rest. One name needs no
 * list. A vault whose config writes its metadata in a field called `notices` keeps it for that.
 */
export function pageNotices(
	{ path, properties }: PageSource,
	notices: Notices,
	metadataFields: readonly string[] = []
): { notices: readonly Notice[]; problems: readonly Problem[] } {
	const raw = metadataFields.includes('notices') || isEmpty(properties.notices) ? [] : [properties.notices].flat();
	const found = new Set<Notice>();
	const problems: Problem[] = [];
	for (const name of raw) {
		if (isEmpty(name)) continue;
		const notice = typeof name === 'string' ? notices.get(noticeId(name)) : undefined;
		if (notice) found.add(notice);
		else problems.push({ path, field: 'notices', message: `names "${plainText(name)}", which isn't a notice; the notices are ${[...notices.keys()].join(', ')}` });
	}
	return { notices: [...found], problems };
}

/** Where the build puts the ids of the notices a page's sections carry, on the page's index entry. No frontmatter key looks like it. */
export const SECTION_NOTICES = 'svartz:sectionNotices';

/** The pages that carry `notice`, on the whole page or on a section, besides the note that defines it. */
export function pagesCarrying<Page extends PageSource>(notice: Notice, pages: readonly Page[], notices: Notices, metadataFields?: readonly string[]): Page[] {
	return pages.filter((page) => {
		if (page.path === notice.path) return false;
		const sections = page.properties[SECTION_NOTICES];
		return (Array.isArray(sections) && sections.includes(notice.id)) || pageNotices(page, notices, metadataFields).notices.includes(notice);
	});
}

/** Private-use characters that stand for `{page}` until a text's links and code are found: one that starts a sentence, and any other. */
const SENTENCE_START = '\uE000';
const MID_SENTENCE = '\uE001';
/** What comes before a `{page}` that starts a sentence, a link or code opening included. */
const STARTS_SENTENCE = /(?:^|[.!?]\s+)(?:`|\[\[(?:[^\]]*\|)?)?$/;

/**
 * A notice's text to read for links and code, and what then puts the page's title in the text shown, so that the title
 * stays as written wherever `{page}` sits. A page without a title is "this page".
 */
export function noticeText(text: string, title?: string): { readonly value: string; readonly fill: (shown: string) => string } {
	return {
		value: text.replace(/\{page\}/g, (_token, at: number) => (STARTS_SENTENCE.test(text.slice(0, at)) ? SENTENCE_START : MID_SENTENCE)),
		fill: (shown) => shown.replaceAll(SENTENCE_START, () => title ?? 'This page').replaceAll(MID_SENTENCE, () => title ?? 'this page')
	};
}

/** Each site's notices, read once: every page of the site asks for them. */
const noticesBySite = new WeakMap<readonly NoticeSource[], Notices>();

/** The notices of the site whose published pages are `entries`. */
export function siteNotices(entries: readonly NoticeSource[]): Notices {
	const known = noticesBySite.get(entries);
	if (known) return known;
	const { notices } = readNotices(entries);
	noticesBySite.set(entries, notices);
	return notices;
}

const ROUTE = 'wiki-notice:';

/** The list pages of the notices Svartz ships, at `/notices/<id>/`, each rendered by `component`. A note there wins. */
export const noticeRoutes = <Loader>(component: Loader) =>
	[...builtInNotices.keys()].map((id) => ({ id: `${ROUTE}${id}`, pattern: `/${FOLDER}/${id}`, layoutSlot: 'defaultPage', component, priority: 85 }));

/** The id of the notice whose list the route `routeId` shows. */
export const noticeOfRoute = (routeId = '') => (routeId.startsWith(ROUTE) ? routeId.slice(ROUTE.length) : undefined);

/** A notice's own address below the vault's mount: its list, or a redirect to the note that has it. */
export const noticeListPath = (id: string) => `/${FOLDER}/${id}/`;
