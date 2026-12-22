/**
 * Lists that fill themselves: `navboxes` in a page type's definition gives each of its pages a list of the pages that
 * link to it through a field, and `navboxes` on any other page gives that page one of its own.
 *
 * ```yaml
 * # types/Alliance.md
 * navboxes:
 *   - { title: Artworks, from: artwork, via: alliance, groupBy: status }
 * ```
 *
 * ```yaml
 * # features/Frames.md
 * navboxes:
 *   - { title: Frames, from: cosmetic, where: { kind: frame }, sortBy: price }
 * ```
 */
import type { IndexEntry } from '@svartz/core';
import { isEmpty, isRecord, plainText, type FieldKind, type Properties } from './kinds.js';
import {
	countsAs,
	definedBy,
	pageTypeOf,
	readFields,
	string,
	upperFirst,
	valueNames,
	valueText,
	withRecords,
	type FieldDefinition,
	type FieldValue,
	type PageSource,
	type PageType,
	type PageTypes,
	type Problem,
	type TitleOf
} from './page-types.js';

/** A field a list groups or orders its pages by. */
interface ListField {
	readonly name: string;
	readonly label: string;
	/** What the field can hold, in the order its type gives them, when that is a fixed set. */
	readonly options: readonly string[];
}

/** One list, as its definition gives it. */
export interface PageList {
	readonly title: string;
	/** The page type it lists, those that extend it included. */
	readonly from: string;
	/** The fields a listed page may link here through. None lists every page of the type. */
	readonly via: readonly string[];
	/** The values a listed page must have, by field: one of each. Types may define a field apart, so each definition has its own. */
	readonly where: ReadonlyMap<string, ReadonlyMap<FieldDefinition, ReadonlySet<string>>>;
	readonly groupBy?: ListField;
	readonly sortBy?: ListField;
	/** Whether the highest or latest `sortBy` leads. Groups keep their own order, and blank values stay last. */
	readonly descending: boolean;
}

/** What a list reads of a page: an index entry, or anything as full. */
export type ListedPage = Pick<IndexEntry, 'path' | 'title' | 'href' | 'properties' | 'links'>;

export interface ListGroup<Page> {
	/** The value its pages share; absent in a list without groups. */
	readonly heading?: string;
	readonly pages: readonly Page[];
}

const holdsLinks = (kind: FieldKind, settings: unknown): boolean =>
	kind.links !== undefined || (kind.fields?.(settings) ?? []).some((field) => holdsLinks(field.kind, field.settings));

const holdsSeveral = ({ kind }: FieldDefinition) => kind.fields !== undefined || kind.name === 'links';

const KEYS = ['title', 'from', 'via', 'where', 'groupBy', 'sortBy', 'order'];

/** Reads one entry of `navboxes`. A mistake that would change which pages it lists drops it; any other only itself. */
function readList(raw: unknown, types: PageTypes, report: (problem: string) => void): PageList | undefined {
	const drop = (problem: string) => void report(problem);
	if (!isRecord(raw)) return drop('must be a map, such as { title: Artworks, from: artwork, via: alliance }');
	const unknown = Object.keys(raw).find((key) => !KEYS.includes(key));
	// A misspelled `via` or `where` would fill the list with every page.
	if (unknown !== undefined) return drop(`has the unknown key "${unknown}"; the keys are ${KEYS.join(', ')}`);
	const title = string(raw.title);
	if (!title) return drop('needs a `title`');
	const from = string(raw.from);
	if (!from) return drop('`from` must name a page type');
	if (!types.has(from)) return drop(`\`from\` names the page type "${from}", which no page in the types folder defines`);

	// A type that extends `from` may add the field that matters, as a Conflict's `belligerents`.
	const family = [types.get(from)!, ...[...types.values()].filter((type) => type.name !== from && countsAs(type, from))];
	const definitionsOf = (field: string) => family.flatMap(({ fields }) => fields.filter(({ name }) => name === field));
	const missing = (field: string) => `names "${field}", which isn't a field of "${from}"`;

	// Left blank it is a slip, which would fill the list with every page.
	if (Object.hasOwn(raw, 'via') && isEmpty(raw.via)) return drop('`via` is blank; leave it out to list every page');
	const via = [raw.via ?? []].flat();
	for (const field of via) {
		if (typeof field !== 'string') return drop('`via` must name a field, or list several');
		const definitions = definitionsOf(field);
		if (definitions.length === 0) return drop(`\`via\` ${missing(field)}`);
		if (!definitions.some(({ kind, settings }) => holdsLinks(kind, settings))) return drop(`\`via\` names "${field}", which holds no links`);
	}

	const where = new Map<string, ReadonlyMap<FieldDefinition, ReadonlySet<string>>>();
	const isBlank = isEmpty(raw.where) && !(isRecord(raw.where) && Object.keys(raw.where).length > 0);
	if (Object.hasOwn(raw, 'where') && isBlank) return drop('`where` is blank; leave it out to list every page');
	if (!isRecord(raw.where) && !isEmpty(raw.where)) return drop('`where` must map a field to the value it asks for, such as { kind: frame }');
	for (const [field, wanted] of Object.entries(isRecord(raw.where) ? raw.where : {})) {
		const definitions = definitionsOf(field);
		if (definitions.length === 0) return drop(`\`where\` ${missing(field)}`);
		// Types that extend `from` may each define the field in their own way: a page is found through a plain value alone.
		const plain = definitions.filter((definition) => !holdsLinks(definition.kind, definition.settings) && !holdsSeveral(definition));
		if (plain.length === 0) return drop(`\`where\` names "${field}", which holds links or records; a list finds pages by their links through \`via\``);
		if (isEmpty(wanted)) return drop(`\`where\` needs a value for "${field}"`);
		const accepted = new Map(plain.map((definition) => [definition, new Set<string>()]));
		for (const value of [wanted].flat()) {
			const problems: string[] = [];
			for (const [definition, names] of accepted) {
				const result = definition.kind.parse(value, definition.settings);
				if (result.ok) names.add(valueText(definition.kind, result.value, plainText(value)));
				else problems.push(result.problem);
			}
			if (problems.length === accepted.size) {
				return drop(`\`where\` asks for a "${field}" that no page can have: ${[...new Set(problems)].join('; or ')}`);
			}
		}
		where.set(field, accepted);
	}

	const readField = (key: 'groupBy' | 'sortBy'): ListField | undefined => {
		const ignore = (problem: string) => void report(`\`${key}\` ${problem}; it is ignored`);
		if (isEmpty(raw[key])) return undefined;
		const name = string(raw[key]);
		if (!name) return ignore('must name a field');
		const definitions = definitionsOf(name);
		if (!definitions[0]) return ignore(missing(name));
		if (definitions.some(holdsSeveral)) return ignore(`names "${name}", which can hold several values`);
		return { name, label: definitions[0].label, options: [...new Set(definitions.flatMap(({ kind, settings }) => kind.options?.(settings) ?? []))] };
	};
	const { order } = raw;
	if (!isEmpty(order)) {
		if (order !== 'ascending' && order !== 'descending') report(`\`order\` must be ascending or descending, got "${plainText(order)}"; it is ignored`);
		else if (isEmpty(raw.sortBy)) report('`order` needs a `sortBy`; it is ignored');
	}
	return { title, from, via: via as string[], where, groupBy: readField('groupBy'), sortBy: readField('sortBy'), descending: order === 'descending' };
}

function readLists(raw: unknown, types: PageTypes, report: (problem: string) => void): PageList[] {
	if (isEmpty(raw)) return [];
	if (!Array.isArray(raw)) {
		report('must be a list, such as [{ title: Artworks, from: artwork, via: alliance }]');
		return [];
	}
	return raw.flatMap((item: unknown, index) => {
		const name = (isRecord(item) && string(item.title)) || undefined;
		return readList(item, types, (problem) => report(`has a mistake in ${name ? `"${name}"` : `entry ${index + 1}`}: ${problem}`)) ?? [];
	});
}

/** What is wrong with a note's own `navboxes`, those of the page type it defines included. */
export function listProblems({ path, properties }: PageSource, types: PageTypes): Problem[] {
	const problems: Problem[] = [];
	readLists(properties.navboxes, types, (message) => problems.push({ path, field: 'navboxes', message }));
	return problems;
}

/** One list for each title: a later one takes the place of an earlier one, as a child type's does of its parent's. */
const lastOfEach = (lists: readonly PageList[]) => [...new Map(lists.map((list) => [list.title, list])).values()];

/** Each type's lists. Its pages share them, and with them what a list of every page holds. */
const listsByType = new WeakMap<PageType, readonly PageList[]>();

function listsOfType(type: PageType, types: PageTypes): readonly PageList[] {
	let lists = listsByType.get(type);
	if (!lists) {
		lists = lastOfEach(readLists(type.navboxes, types, () => {}));
		listsByType.set(type, lists);
	}
	return lists;
}

/** The lists `page` has: its type's, with those the type inherits, then its own. A page type's own page has none. */
export function pageLists(page: PageSource, types: PageTypes): readonly PageList[] {
	if (definedBy(page.path, types)) return [];
	const type = pageTypeOf(page, types);
	const inherited = type ? listsOfType(type, types) : [];
	return isEmpty(page.properties.navboxes) ? inherited : lastOfEach([...inherited, ...readLists(page.properties.navboxes, types, () => {})]);
}

/** Not the reader's locale: the server and every browser must agree on the order. */
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** A page's value of the field a list groups or orders by: the value to compare, and its name. */
interface Compared {
	readonly value: unknown;
	readonly name: string;
}

/** Orders values as their options say, then as numbers or text. */
function compareValues({ options }: ListField, { value: left, name: leftName }: Compared, { value: right, name: rightName }: Compared): number {
	const [leftRank, rightRank] = [options.indexOf(leftName), options.indexOf(rightName)];
	if (leftRank !== rightRank) return leftRank < 0 ? 1 : rightRank < 0 ? -1 : leftRank - rightRank;
	return typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(leftName, rightName);
}

/** What a list is filled from, besides the pages. */
export interface ListContext {
	/** The page that shows the list. */
	readonly href: string;
	readonly types: PageTypes;
	/** The title of the page at an address, for a group of pages that link to it. */
	titleAt?(href: string): string | undefined;
}

/**
 * The pages of `list` for the page at `href`, in groups, out of `candidates`: the pages that link there when the list
 * has `via`, or all of them. A page is in it once. One whose value is blank or unreadable comes last.
 */
export function fillList<Page extends ListedPage>(list: PageList, candidates: readonly Page[], { href, types, titleAt }: ListContext): ListGroup<Page>[] {
	const { from, via, where, groupBy, sortBy, descending } = list;
	const hrefOf = (page: Page, raw: string) => page.links.find((link) => link.raw === raw)?.href ?? undefined;
	const titleOf = (page: Page): TitleOf => ({ raw }) => titleAt?.(hrefOf(page, raw) ?? '');
	const leadsHere = (page: Page) => ({ definition, result }: FieldValue) =>
		result.ok && definition?.kind.links?.(result.value).some(({ raw }) => hrefOf(page, raw) === href);

	const listed = candidates.flatMap((page) => {
		const type = pageTypeOf(page, types);
		if (!type || !countsAs(type, from)) return [];
		const values = new Map(readFields(type, page.properties).map((value) => [value.name, value]));
		const linking = withRecords(via.flatMap((field) => values.get(field) ?? []));
		if (via.length > 0 && !linking.some(leadsHere(page))) return [];
		for (const [field, wanted] of where) {
			const { definition, result, text = '' } = values.get(field) ?? {};
			if (!definition || !result?.ok || !wanted.get(definition)?.has(valueText(definition.kind, result.value, text))) return [];
		}
		/** The value of `field` to compare, and what makes two of them one group: for a link, the page it leads to. */
		const valueOf = (field: ListField | undefined) => {
			const { definition, result, text = '' } = values.get(field?.name ?? '') ?? {};
			if (!definition || !result?.ok) return undefined;
			const [name] = valueNames(definition.kind, result.value, text, titleOf(page));
			const [link] = definition.kind.links?.(result.value) ?? [];
			const inWords = link || definition.kind.text?.(result.value).trim();
			return { value: inWords || typeof result.value !== 'number' ? name : result.value, name: name!, key: (link && hrefOf(page, link.raw)) ?? name! };
		};
		return [{ page, group: valueOf(groupBy), order: valueOf(sortBy) }];
	});

	const ordered = listed.sort((left, right) => {
		if (sortBy && left.order && right.order) return compareValues(sortBy, left.order, right.order) * (descending ? -1 : 1) || compareTitles(left.page, right.page);
		return Number(!left.order) - Number(!right.order) || compareTitles(left.page, right.page);
	});
	if (!groupBy) return ordered.length > 0 ? [{ pages: ordered.map(({ page }) => page) }] : [];

	const groups = new Map<string | undefined, typeof ordered>();
	for (const item of ordered) {
		const group = groups.get(item.group?.key);
		if (group) group.push(item);
		else groups.set(item.group?.key, [item]);
	}
	return [...groups.values()]
		.sort(([left], [right]) => (left!.group && right!.group ? compareValues(groupBy, left!.group, right!.group) : Number(!left!.group) - Number(!right!.group)))
		.map((items) => ({ heading: items[0]!.group ? upperFirst(items[0]!.group.name) : `${groupBy.label} not set`, pages: items.map(({ page }) => page) }));
}

const compareTitles = (left: ListedPage, right: ListedPage) => collator.compare(left.title, right.title) || (left.path < right.path ? -1 : 1);
