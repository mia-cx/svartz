import type { IndexEntry, VaultView } from '@svartz/core';
import { parseMediaReference, type MediaReference } from '@svartz/plugins/media';
import type { RendererSite } from '@svartz/theme-minimal/runtime';
import { noticeAt, pageNotices, siteNotices, type Notice } from './notices/notices.js';
import { isRecord, newestFirst, noteDate, type ExplorerNode } from '@svartz/ui';
import {
	bySection,
	definedBy,
	fieldKindsWith,
	fillList,
	isEmpty,
	pageLists,
	pageTypeOf,
	readFields,
	readPageTypes,
	sectionOf,
	typesFolder,
	type FieldValue,
	type ListGroup,
	type PageList,
	type PageSource,
	type PageType,
	type PageTypes
} from './page-types/index.js';
import { textKind } from './page-types/kinds.js';

type Properties = Readonly<Record<string, unknown>>;

interface Listable {
	readonly slug: string;
	readonly title: string;
	readonly tags: readonly string[];
	readonly properties: Properties;
	readonly modifiedAt?: Date;
	readonly publishedAt?: Date;
	readonly createdAt?: Date;
}

/**
 * The `infobox` frontmatter schema. Plugins that generate wiki pages emit this shape.
 *
 * ```yaml
 * infobox:
 *   image: station.svg
 *   caption: The station in September
 *   rows: { Location: Fence post }
 *   sections:
 *     - heading: Sensors
 *       rows: { Temperature: SHT45 }
 * ```
 */
export interface Infobox {
	readonly image?: string;
	readonly caption?: string;
	readonly sections: readonly InfoboxSection[];
}

export interface InfoboxSection {
	readonly heading?: string;
	readonly rows: readonly (readonly [label: string, value: string])[];
}

const scalar = (value: unknown) =>
	typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;

function readRows(value: unknown): InfoboxSection['rows'] | undefined {
	if (!isRecord(value)) return undefined;
	const rows = Object.entries(value).map(([label, raw]) => [label, scalar(raw)] as const);
	return rows.every((row): row is readonly [string, string] => row[1] !== undefined) ? rows : undefined;
}

/** The note's infobox, or undefined when the frontmatter has none or is malformed. */
export function readInfobox(properties: Properties): Infobox | undefined {
	const raw = properties.infobox;
	if (!isRecord(raw)) return undefined;
	const lead = raw.rows === undefined ? [] : readRows(raw.rows);
	if (!lead) return undefined;
	const extra = Array.isArray(raw.sections) ? raw.sections : [];
	const sections: InfoboxSection[] = lead.length ? [{ heading: undefined, rows: lead }] : [];
	for (const section of extra) {
		const rows = isRecord(section) ? readRows(section.rows) : undefined;
		if (!rows) return undefined;
		sections.push({ heading: scalar((section as Properties).heading), rows });
	}
	if (sections.length === 0 && !raw.image) return undefined;
	return { image: scalar(raw.image), caption: scalar(raw.caption), sections };
}

/** A disambiguation line shown in italics above the article ("For X, see Y."). */
export const readHatnote = (properties: Properties) =>
	typeof properties.hatnote === 'string' ? properties.hatnote : undefined;

/** The renderer that claims a wiki's articles, and shows their infoboxes and lists. */
export const ARTICLE_RENDERER = 'infobox';

/** A note's part in the vault's page types and notices: the ones it is a page of or carries, and the one it defines. */
export interface PageRole {
	readonly type?: PageType;
	readonly defines?: PageType;
	readonly notices?: readonly Notice[];
	readonly definesNotice?: Notice;
}

/** What the article renderer adds to a note: its infobox, hatnote and notices, and what it documents. */
export interface Article {
	readonly infobox?: Infobox;
	readonly hatnote?: string;
	/** The fields a typed page sets, which make its infobox. */
	readonly fields?: readonly FieldValue[];
	/** The page type this note defines, whose fields it lists. */
	readonly defines?: PageType;
	/** The notices above the article. */
	readonly notices?: readonly Notice[];
	/** The notice this note defines, whose pages it lists. */
	readonly definesNotice?: Notice;
}

/** The note's article, or undefined for a plain note. A page's type decides its infobox, over a nested `infobox`. */
export function readArticle(properties: Properties, { type, defines, notices, definesNotice }: PageRole = {}): Article | undefined {
	const hatnote = readHatnote(properties);
	if (type) return { hatnote, fields: readFields(type, properties), notices, definesNotice };
	const infobox = readInfobox(properties);
	// Its own lists make a page an article, so the wiki shows them in any composed site.
	const own = notices?.length || definesNotice || !isEmpty(properties.navboxes);
	return infobox || hatnote || defines || own ? { infobox, hatnote, defines, notices, definesNotice } : undefined;
}

interface SiteIndex {
	readonly types: PageTypes;
	/** Each page's title, by its address. A locked page's stays out of other pages. */
	readonly titles: ReadonlyMap<string, string>;
}

/** What each site's pages ask of all the others, read once. */
const siteIndexes = new WeakMap<RendererSite['entries'], SiteIndex>();

function siteIndex({ entries, themeConfig, metadataFields, fieldKinds }: RendererSite): SiteIndex {
	let index = siteIndexes.get(entries);
	if (!index) {
		const { types } = readPageTypes(entries, { folder: typesFolder(themeConfig), kinds: fieldKindsWith(fieldKinds), metadataFields });
		siteIndexes.set(entries, (index = { types, titles: new Map(entries.filter(({ locked }) => !locked).map(({ href, title }) => [href, title])) }));
	}
	return index;
}

/** The page types a site defines, for {@link RendererSite}'s readers and an editor's forms. */
export const siteTypes = (site: RendererSite): PageTypes => siteIndex(site).types;

/** The note's part in the page types and notices its site defines. */
export function pageRole(page: PageSource, site: RendererSite | undefined): PageRole {
	if (!site) return {};
	const { types } = siteIndex(site);
	const notices = siteNotices(site.entries);
	return {
		type: pageTypeOf(page, types),
		defines: definedBy(page.path, types),
		notices: pageNotices(page, notices, site.metadataFields).notices,
		definesNotice: noticeAt(page.path, notices)
	};
}

/** A list at an article's foot, with the pages that fill it. */
export interface ArticleList {
	readonly title: string;
	readonly groups: readonly ListGroup<IndexEntry>[];
	readonly count: number;
}

const listsByEntry = new WeakMap<IndexEntry, readonly ArticleList[]>();
/** A list of every page of a type holds the same pages wherever it shows. */
const wholeLists = new WeakMap<PageList, ListGroup<IndexEntry>[]>();

/**
 * The lists that show at the foot of `entry`, less the empty ones. They come from the entries every page already has,
 * when the page renders: a list through a field looks only at the pages that link here. The view decides who sees what,
 * so a protected page is in one once the reader unlocks it, as it is in search and "What links here".
 */
export function articleLists(entry: IndexEntry, vault: VaultView, themeConfig: Properties = {}): readonly ArticleList[] {
	const known = listsByEntry.get(entry);
	if (known) return known;
	const { types, titles } = siteIndex({ entries: vault.entries, metadataFields: vault.metadataFields, fieldKinds: vault.fieldKinds, themeConfig });
	const context = { href: entry.href, types, titleAt: (href: string) => titles.get(href) };
	// A notice's own page documents the notice, whatever its `type`, so it has only the lists it gives itself.
	const isNotice = noticeAt(entry.path, siteNotices(vault.entries)) !== undefined;
	const page = isNotice ? { path: entry.path, properties: { ...entry.properties, type: undefined } } : entry;
	const lists = pageLists(page, types).flatMap((list): ArticleList[] => {
		let groups = list.via.length > 0 ? fillList(list, vault.note(entry.slug)?.backlinks ?? [], context) : wholeLists.get(list);
		if (!groups) wholeLists.set(list, (groups = fillList(list, vault.entries, context)));
		const count = groups.reduce((total, { pages }) => total + pages.length, 0);
		return count > 0 ? [{ title: list.title, groups, count }] : [];
	});
	listsByEntry.set(entry, lists);
	return lists;
}

/** One line of an infobox. */
export interface InfoboxRow {
	readonly label: string;
	/** The value as plain text, shown when it has no `kind`. */
	readonly text: string;
	/** The field kind that renders the value. */
	readonly kind?: { readonly name: string; readonly value: unknown; readonly settings: unknown };
}

/** A typed page's field as a line of its infobox. */
export const infoboxRow = ({ label, text, definition, result }: FieldValue): InfoboxRow => ({
	label,
	text,
	kind: definition && result.ok ? { name: definition.kind.name, value: result.value, settings: definition.settings } : undefined
});

/** What kinds have read of `fields`, by field name. A field whose definition fell back to text has no value: no kind of its own read it. */
export const fieldValues = (fields: readonly FieldValue[]): ReadonlyMap<string, unknown> =>
	new Map(fields.flatMap(({ name, definition, result }) => (definition && definition.kind !== textKind && result.ok ? [[name, result.value]] : [])));

/** An infobox ready to render, whichever frontmatter it came from. */
export interface InfoboxContent {
	/** An uploaded image comes with its size, which holds its space on the page while it loads. */
	readonly figure?: { readonly src: string; readonly size?: MediaReference['size']; readonly alt: string; readonly caption?: string };
	readonly sections: readonly { readonly heading?: string; readonly rows: readonly InfoboxRow[] }[];
	/** The values of the page's fields, for a plugin's kind that shows several together. */
	readonly values: ReadonlyMap<string, unknown>;
}

/**
 * The infobox for an article, or undefined when it has nothing to show. A typed page's first image leads the box, out
 * of its row; the page's own top-level `image` leads otherwise, unless its type defines that field. `imageSrc` gives an image's URL, or undefined for a
 * file the site doesn't publish.
 */
export function infoboxContent(
	{ infobox, fields }: Article,
	page: { readonly title: string; readonly properties: Properties },
	imageSrc: (name: string) => string | undefined
): InfoboxContent | undefined {
	const image = infobox?.image ?? (fields?.some(({ name, definition }) => definition && name === 'image') ? undefined : scalar(page.properties.image));
	const picture = (name: string | undefined) => {
		const src = name ? imageSrc(name) : undefined;
		return src ? { src, size: parseMediaReference(name!)?.size } : undefined;
	};
	const own = picture(image);
	if (infobox) {
		const { caption } = infobox;
		return {
			figure: own && { ...own, alt: caption ?? '', caption },
			sections: infobox.sections.map(({ heading, rows }) => ({
				heading,
				rows: rows.map(([label, value]) => ({ label, text: value, kind: { name: 'text', value, settings: undefined } }))
			})),
			values: new Map()
		};
	}
	if (!fields) return undefined;

	const pictureIn = ({ definition, result }: FieldValue) =>
		definition?.kind.name === 'media' && result.ok ? picture(String(result.value)) : undefined;
	const lead = fields.find((field) => !field.definition?.section && pictureIn(field));
	const figure = lead ? pictureIn(lead) : own;
	const rows = fields.filter((field) => field !== lead);
	if (rows.length === 0 && !figure) return undefined;
	return {
		figure: figure && { ...figure, alt: page.title },
		sections: bySection(rows, sectionOf).map(({ heading, items }) => ({
			heading,
			rows: items.map(infoboxRow)
		})),
		values: fieldValues(fields)
	};
}

/** The list pages' URL prefixes, from `theme.routes`; the pipeline reads the same keys. */
export function wikiRoutes(themeConfig?: Properties) {
	const routes = isRecord(themeConfig?.routes) ? themeConfig.routes : {};
	const prefix = (key: string) => (typeof routes[key] === 'string' ? routes[key] : key);
	return { tags: prefix('tags'), folders: prefix('folders'), feed: prefix('feed') };
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Pages grouped under their first letter, A–Z; digits and symbols go under `#` first. */
export function alphabetical<T extends Listable>(entries: readonly T[]): { letter: string; entries: T[] }[] {
	const groups = new Map<string, T[]>();
	for (const entry of [...entries].sort((left, right) => collator.compare(left.title, right.title))) {
		const first = entry.title.charAt(0).toLocaleUpperCase();
		const letter = /\p{L}/u.test(first) ? first : '#';
		groups.set(letter, [...(groups.get(letter) ?? []), entry]);
	}
	return [...groups]
		.sort(([left], [right]) => (left === '#' ? -1 : right === '#' ? 1 : collator.compare(left, right)))
		.map(([letter, grouped]) => ({ letter, entries: grouped }));
}

/** Recent changes: dated pages grouped by calendar day (UTC), newest first. */
export function byDay<T extends Listable>(entries: readonly T[]): { date: string; entries: T[] }[] {
	const days = new Map<string, T[]>();
	for (const entry of newestFirst(entries)) {
		const date = noteDate(entry);
		if (!date) continue;
		const day = new Date(date).toISOString().slice(0, 10);
		days.set(day, [...(days.get(day) ?? []), entry]);
	}
	return [...days].map(([date, grouped]) => ({ date, entries: grouped }));
}

/** The note marked `featured: true`, for the main page. */
export const featuredNote = <T extends Listable>(entries: readonly T[]) =>
	entries.find((entry) => entry.properties.featured === true);

// --- Section menu ------------------------------------------------------------

/** Pages a dropdown shows before it links to the folder's full list. */
export const MENU_LIMIT = 12;
/** The bar, its dropdowns, and one level of flyouts, as on Fandom. */
const MENU_DEPTH = 2;

export interface MenuLink {
	readonly id: string;
	readonly title: string;
	readonly href: string;
	/** Set on a subfolder that opens as a flyout. */
	readonly folder?: MenuFolder;
}

export interface MenuFolder extends MenuLink {
	/** The folder's generated list page, where every page is listed. */
	readonly allHref: string;
	readonly items: readonly MenuLink[];
	/** Children past the limit, reachable through `allHref`. */
	readonly more: number;
}

/**
 * The header's section menu, from the vault's folders: each top-level folder is a
 * bar item, its notes and subfolders fill the dropdown, and a subfolder opens as a
 * flyout. Deeper folders are plain links. Notes at the vault root stay out.
 */
export function sectionMenu(
	tree: readonly ExplorerNode[],
	folders: readonly { readonly slug: string; readonly href: string }[],
	limit = MENU_LIMIT
): MenuFolder[] {
	const toFolder = (node: ExplorerNode, depth: number): MenuFolder => ({
		id: node.id,
		title: node.title,
		href: node.href,
		allHref: folders.find((folder) => `folder:${folder.slug}` === node.id)?.href ?? node.href,
		items: node.children.slice(0, limit).map((child): MenuLink =>
			child.isFolder && child.children.length > 0 && depth < MENU_DEPTH
				? { id: child.id, title: child.title, href: child.href, folder: toFolder(child, depth + 1) }
				: { id: child.id, title: child.title, href: child.href }
		),
		more: Math.max(0, node.children.length - limit)
	});
	return tree.filter((node) => node.isFolder).map((node) => toFolder(node, 1));
}
