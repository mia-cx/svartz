import type { RendererSite } from '@svartz/theme-minimal/runtime';
import { noticeAt, pageNotices, siteNotices, type Notice } from './notices/notices.js';
import { isRecord, newestFirst, noteDate, type ExplorerNode } from '@svartz/ui';
import {
	bySection,
	definedBy,
	pageTypeOf,
	readFields,
	readPageTypes,
	sectionOf,
	typesFolder,
	type FieldValue,
	type PageSource,
	type PageType,
	type PageTypes
} from './page-types/index.js';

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
	return infobox || hatnote || defines || notices?.length || definesNotice ? { infobox, hatnote, defines, notices, definesNotice } : undefined;
}

/** Each site's page types, read once: every page of the site asks for them. */
const typesBySite = new WeakMap<RendererSite['entries'], PageTypes>();

/** The note's part in the page types and notices its site defines. */
export function pageRole(page: PageSource, site: RendererSite | undefined): PageRole {
	if (!site) return {};
	let types = typesBySite.get(site.entries);
	if (!types) typesBySite.set(site.entries, (types = readPageTypes(site.entries, { folder: typesFolder(site.themeConfig), metadataFields: site.metadataFields }).types));
	const notices = siteNotices(site.entries);
	return {
		type: pageTypeOf(page, types),
		defines: definedBy(page.path, types),
		notices: pageNotices(page, notices, site.metadataFields).notices,
		definesNotice: noticeAt(page.path, notices)
	};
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

/** An infobox ready to render, whichever frontmatter it came from. */
export interface InfoboxContent {
	readonly figure?: { readonly src: string; readonly alt: string; readonly caption?: string };
	readonly sections: readonly { readonly heading?: string; readonly rows: readonly InfoboxRow[] }[];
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
	const ownSrc = image ? imageSrc(image) : undefined;
	if (infobox) {
		const { caption } = infobox;
		return {
			figure: ownSrc ? { src: ownSrc, alt: caption ?? '', caption } : undefined,
			sections: infobox.sections.map(({ heading, rows }) => ({
				heading,
				rows: rows.map(([label, value]) => ({ label, text: value, kind: { name: 'text', value, settings: undefined } }))
			}))
		};
	}
	if (!fields) return undefined;

	const mediaSrc = ({ definition, result }: FieldValue) =>
		definition?.kind.name === 'media' && result.ok ? imageSrc(String(result.value)) : undefined;
	const lead = fields.find((field) => !field.definition?.section && mediaSrc(field));
	const leadSrc = lead ? mediaSrc(lead) : ownSrc;
	const rows = fields.filter((field) => field !== lead);
	if (rows.length === 0 && !leadSrc) return undefined;
	return {
		figure: leadSrc ? { src: leadSrc, alt: page.title } : undefined,
		sections: bySection(rows, sectionOf).map(({ heading, items }) => ({
			heading,
			rows: items.map(infoboxRow)
		}))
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
