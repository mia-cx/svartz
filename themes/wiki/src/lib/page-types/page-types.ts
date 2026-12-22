/**
 * Page types: a note in the vault's `types/` folder defines one, and a note with `type:` is a page of it. Definitions
 * and pages are read from plain frontmatter, in the build, the theme, and the browser editor alike.
 *
 * ```yaml
 * # types/Artwork.md
 * defines: artwork
 * label: Artwork
 * fields:
 *   image: { kind: media }
 *   status: { kind: choice, options: { maintained: green, griefed: red }, required: true, category: "{value} artworks" }
 *   alliance: { kind: link, to: alliance }
 *   started: { kind: date, section: History }
 *   restorations: { kind: records, section: History, fields: { date: { kind: date }, by: { kind: link } } }
 * ```
 *
 * `extends: artwork` in another definition starts from these fields: it can add some, redefine what it names, and leave
 * one out with `started: false`.
 */
import { isAccessKey, pageAccess } from '@svartz/core';
import { SECTION_NOTICES } from '../notices/notices.js';
import {
	builtInKinds,
	isEmpty,
	isRecord,
	isScalar,
	plainText,
	textKind,
	type FieldKind,
	type FieldKinds,
	type PageLink,
	type Parsed,
	type Properties,
	type RecordSettings
} from './kinds.js';

/** A note as the build and the published index both hold it. */
export interface PageSource {
	/** Its file, from the vault's root. */
	readonly path: string;
	readonly properties: Properties;
}

/** A field a page type defines. */
export interface FieldDefinition {
	/** The frontmatter key pages set. */
	readonly name: string;
	readonly label: string;
	/** The infobox section it sits in; a field without one leads the infobox. */
	readonly section?: string;
	/** Leaving it blank is a mistake, which the build warns about. */
	readonly required: boolean;
	/** The category a page joins by setting the field, with `{value}` for what it sets: `{value} artworks`. */
	readonly category?: string;
	/** What to enter, for whoever fills in the page's form. Readers never see it. */
	readonly hint?: string;
	readonly kind: FieldKind;
	/** What the kind read from the definition, for the kind's own functions. */
	readonly settings: unknown;
	/** The definition as written, on top of the parent type's: what a child type's own starts from. */
	readonly raw: Properties;
}

export interface PageType {
	/** What pages put in `type:`. */
	readonly name: string;
	readonly label: string;
	/** The note that defines it. */
	readonly path: string;
	/** The type it extends, whose fields are among its own. To ask what a page counts as, use {@link isPageOfType}. */
	readonly parent?: PageType;
	/** In the order the infobox shows them. */
	readonly fields: readonly FieldDefinition[];
	/** The lists its pages have, as written: those of the types it extends, then its own. `lists.ts` reads them. */
	readonly navboxes: readonly unknown[];
	/** Frontmatter that is page metadata in this vault, so never a field. */
	readonly metadata: ReadonlySet<string>;
}

export type PageTypes = ReadonlyMap<string, PageType>;

/** Something wrong with a note's frontmatter, for the build log or an editor. */
export interface Problem {
	readonly path: string;
	readonly field?: string;
	readonly message: string;
}

/** One field a typed page sets. */
export interface FieldValue {
	readonly name: string;
	readonly label: string;
	/** The field's definition; absent when the page's type has no such field. */
	readonly definition?: FieldDefinition;
	/** The value as its kind reads it, or what is wrong with it. */
	readonly result: Parsed<unknown>;
	/** The value as plain text, which stands in for one its kind can't read. */
	readonly text: string;
}

/** Frontmatter that Svartz and the wiki read themselves, so a page type can't use it for a field. */
const RESERVED = new Set([
	...['title', 'description', 'tags', 'aliases', 'alias', 'permalink', 'slug', 'order', 'theme'],
	...['created_at', 'updated_at', 'published_at', 'draft', 'private', 'hidden', 'encrypted', 'password_group', 'hide_locked', 'versions'],
	...['toc', 'enableToc', 'comments', 'cssclass', 'cssclasses', 'publish'],
	...['type', 'defines', 'extends', 'notices', 'navboxes', 'infobox', 'hatnote', 'featured'],
	// Where `svartz import` says an article came from.
	'imported-from',
	SECTION_NOTICES
]);

/** Whether `name` is page metadata. Who may see a page is read from any spelling, so `Hidden` is `hidden` here too. */
const isMetadata = (name: string, metadata: ReadonlySet<string>) => metadata.has(name) || isAccessKey(name);

/** Frontmatter that Svartz reads, but that a page type may also define: a page sets it without its type having it. */
const SHARED = new Set(['image', 'cover', 'socialImage', 'source']);

/** `part of` and `part-of` read "Part of" unless the definition says otherwise, whatever the reader's locale. */
const labelFrom = (name: string) => upperFirst(name.replace(/[-_]+/g, ' ').trim());

export const upperFirst = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** Stands for what a page sets in a field's `category`. */
const VALUE = '{value}';

/** A non-blank string, trimmed. */
export const string = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** The vault folder page types live in: `theme.typesFolder`, or `types`. */
export const typesFolder = (themeConfig?: Properties) => string(themeConfig?.typesFolder)?.replace(/^\/+|\/+$/g, '') || 'types';

type Report = (field: string, message: string) => void;

/** Reads one field's definition, on top of the one it redefines from the parent type. */
function readField(name: string, written: unknown, parent: FieldDefinition | undefined, kinds: FieldKinds, reportField: Report): FieldDefinition {
	const report = (message: string) => reportField(name, message);
	const own = isRecord(written) ? written : {};
	if (parent && !isRecord(written) && !isEmpty(written)) report('must map settings to values, such as { label: Status }; the parent type\'s definition is used');

	let raw: Properties = { ...parent?.raw, ...own };
	const parentKind = kinds.get(string(parent?.raw.kind) ?? '');
	if (parentKind && string(raw.kind) !== parentKind.name) {
		report(`is of the kind ${parentKind.name} in the parent type, which a child type can't change`);
		raw = { ...raw, kind: parentKind.name };
	}

	if (!isEmpty(raw.required) && typeof raw.required !== 'boolean') report('has a `required` that is neither true nor false, so it is ignored');
	if (!isEmpty(raw.category) && !string(raw.category)) report('needs a `category` in quotes, such as "{value} pages", so it is ignored');
	if (!isEmpty(raw.hint) && !string(raw.hint)) report('needs a `hint` in quotes, such as "Without the frame", so it is ignored');
	const base = {
		label: string(raw.label) ?? labelFrom(name),
		section: string(raw.section),
		required: raw.required === true,
		category: string(raw.category),
		hint: string(raw.hint)
	};
	/** The field as plain text, so a slip in the definition never hides what pages say. */
	const asText = (problem: string): FieldDefinition => {
		report(`${problem}; shown as text`);
		return { name, ...base, kind: textKind, settings: undefined, raw };
	};

	const kindName = string(raw.kind);
	if (!kindName) return asText('needs a kind, such as { kind: text }');
	const kind = kinds.get(kindName);
	if (!kind) return asText(`has the unknown kind "${kindName}"; the kinds are ${[...kinds.keys()].join(', ')}`);
	const inherited = parent?.kind === kind ? parent : undefined;
	const settings = kind.settings?.(raw, {
		inherited: inherited?.settings,
		// The parent's own map is in `from` already: read again, a field it leaves out would be missing there.
		readFields: (fields, from) => readRecordFields(from && fields === parent?.raw.fields ? {} : fields, from, kinds, (field, message) => report(`has a mistake in its field "${field}", which ${message}`)),
		report
	});
	if (settings && !settings.ok) {
		if (!inherited) return asText(settings.problem);
		report(`${settings.problem}; the parent type's settings are used`);
		return { name, ...base, kind, settings: inherited.settings, raw: { ...inherited.raw, ...base } };
	}
	if (kind.fields && base.category?.includes(VALUE)) {
		report(`can't use ${VALUE} in its \`category\`, since it holds several values; give the category to one of its fields`);
		return { name, ...base, category: undefined, kind, settings: settings?.value, raw: { ...raw, category: undefined } };
	}
	return { name, ...base, kind, settings: settings?.value, raw };
}

/**
 * Reads a map of field definitions, over those of the parent type: one of the same name keeps its place, and `false`
 * leaves it out.
 */
function readDefinitions(raw: Properties, parent: readonly FieldDefinition[], kinds: FieldKinds, report: Report): FieldDefinition[] {
	const fields = new Map(parent.map((field) => [field.name, field]));
	for (const [name, written] of Object.entries(raw)) {
		if (written !== false) fields.set(name, readField(name, written, fields.get(name), kinds, report));
		else if (!fields.delete(name)) report(name, "is left out with `false`, but it isn't inherited");
	}
	return [...fields.values()];
}

/** The fields of a `records` field. Their names are the record's own, so page metadata's are free to use. */
function readRecordFields(raw: Properties, parent: readonly FieldDefinition[] = [], kinds: FieldKinds, report: Report): RecordSettings {
	// Records in records would nest without end when a definition's YAML refers to itself.
	const flat: FieldKinds = new Map([...kinds].filter(([, kind]) => !kind.fields));
	const fields = readDefinitions(raw, parent, flat, report);
	return { fields, read: (record) => [...definedValues(fields, record), ...unknownValues(fields, record, "isn't a field of these records")] };
}

/**
 * The page types `pages` define, by name, and what is wrong with their definitions. A definition with a mistake still
 * defines its type, less the mistake, so one bad edit never takes a wiki's infoboxes down. The one
 * that closes a circle of types extending each other extends nothing. A password-protected note defines nothing: public pages can't depend on what only some readers can open. `metadataFields` are the keys the
 * vault's config gives its metadata, beyond the default names.
 */
export function readPageTypes(
	pages: readonly PageSource[],
	{
		folder = 'types',
		kinds = builtInKinds,
		metadataFields = []
	}: { readonly folder?: string; readonly kinds?: FieldKinds; readonly metadataFields?: readonly string[] } = {}
): { types: PageTypes; problems: readonly Problem[] } {
	const metadata = new Set([...RESERVED, ...metadataFields]);
	const problems: Problem[] = [];
	const definitions = new Map<string, PageSource>();
	const inFolder = pages
		.filter(({ path, properties }) => path.startsWith(`${folder}/`) && string(properties.defines) && !pageAccess(properties).protected)
		.sort((left, right) => (left.path < right.path ? -1 : 1));
	for (const page of inFolder) {
		const name = string(page.properties.defines)!;
		const other = definitions.get(name);
		if (other) problems.push({ path: page.path, message: `defines the page type "${name}", which ${other.path} already defines` });
		else definitions.set(name, page);
	}

	const types = new Map<string, PageType>();
	/** The type `name`, once the types it extends are read. `children` led here, each extending the next. */
	function read(name: string, children: readonly string[]): PageType {
		const known = types.get(name);
		if (known) return known;
		const { path, properties } = definitions.get(name)!;
		const parent = readParent(properties.extends, path, [...children, name]);

		if (!isEmpty(properties.fields) && !isRecord(properties.fields)) {
			problems.push({ path, message: '`fields` must map each field name to its kind, such as { status: { kind: text } }' });
		}
		const own = Object.entries(isRecord(properties.fields) ? properties.fields : {});
		for (const [field] of own.filter(([field]) => isMetadata(field, metadata))) {
			problems.push({ path, field, message: 'is page metadata, so a page type cannot use the name' });
		}
		const usable = Object.fromEntries(own.filter(([field]) => !isMetadata(field, metadata)));
		const fields = readDefinitions(usable, parent?.fields ?? [], kinds, (field, message) => problems.push({ path, field, message }));
		const navboxes = [...(parent?.navboxes ?? []), ...(Array.isArray(properties.navboxes) ? properties.navboxes : [])];
		const type: PageType = { name, label: string(properties.label) ?? string(properties.title) ?? labelFrom(name), path, parent, fields, navboxes, metadata };
		types.set(name, type);
		return type;
	}

	function readParent(raw: unknown, path: string, lineage: readonly string[]): PageType | undefined {
		if (isEmpty(raw)) return undefined;
		const name = string(raw);
		if (!name) {
			problems.push({ path, message: '`extends` must name one page type, so it is ignored' });
			return undefined;
		}
		if (!definitions.has(name)) {
			problems.push({ path, message: `extends the page type "${name}", which no page in the types folder defines` });
			return undefined;
		}
		if (lineage.includes(name)) {
			const circle = [...lineage.slice(lineage.indexOf(name)), name];
			problems.push({ path, message: `makes page types extend each other in a circle: ${circle.join(' → ')}; it extends nothing until that is put right` });
			return undefined;
		}
		return read(name, lineage);
	}

	// In the order of their paths, although a parent is read before its children.
	return { types: new Map([...definitions.keys()].map((name) => [name, read(name, [])])), problems };
}

/** The page type a note is a page of. A note that defines a type is its documentation, never a page of another. */
export function pageTypeOf({ path, properties }: PageSource, types: PageTypes): PageType | undefined {
	const type = types.get(string(properties.type) ?? '');
	return type && !definedBy(path, types) ? type : undefined;
}

/** The page type the note at `path` defines. */
export const definedBy = (path: string, types: PageTypes): PageType | undefined => [...types.values()].find((type) => type.path === path);

/**
 * Whether `page` counts as the page type `name`: it is a page of that type, or of one that extends it, however far
 * down. Everything that lists or selects pages by type asks this, so a Conflict shows wherever Community events do.
 */
export const isPageOfType = (page: PageSource, name: string, types: PageTypes): boolean => countsAs(pageTypeOf(page, types), name);

/** Whether `type` is the page type `name`, or extends it. */
export function countsAs(type: PageType | undefined, name: string): boolean {
	for (let current = type; current; current = current.parent) if (current.name === name) return true;
	return false;
}

/** The values `properties` sets for `fields`, in their order. Blank ones are left out. */
const definedValues = (fields: readonly FieldDefinition[], properties: Properties): FieldValue[] =>
	fields
		.filter(({ name }) => Object.hasOwn(properties, name) && !isEmpty(properties[name]))
		.map((definition) => {
			const { name, label, kind, settings } = definition;
			return { name, label, definition, result: kind.parse(properties[name], settings), text: plainText(properties[name]) };
		});

/** What `properties` sets that isn't one of `fields`, each with `problem`. */
const unknownValues = (fields: readonly FieldDefinition[], properties: Properties, problem: string): FieldValue[] =>
	Object.entries(properties)
		.filter(([name, raw]) => !isEmpty(raw) && !fields.some((field) => field.name === name))
		.map(([name, raw]) => ({ name, label: labelFrom(name), result: { ok: false, problem }, text: plainText(raw) }));

/** The fields a page sets: its type's, in the type's order, then any the type doesn't have. Blank ones are left out. */
export const readFields = (type: PageType, properties: Properties): FieldValue[] => [
	...definedValues(type.fields, properties),
	...unknownValues(type.fields, properties, `isn't a field of the page type "${type.name}"`).filter(
		({ name }) => !isMetadata(name, type.metadata) && !SHARED.has(name)
	)
];

/** The records a field holds. */
const recordsOf = ({ definition, result }: FieldValue) => (definition && result.ok ? (definition.kind.records?.(result.value) ?? []) : []);

/** `values`, each followed by the values in its records: everything a page links to, names or is filed by. */
export const withRecords = (values: readonly FieldValue[]): FieldValue[] =>
	values.flatMap((value) => [value, ...recordsOf(value).flatMap(({ values }) => withRecords(values))]);

/** The title of the page a link leads to, or undefined to call it by the name the link has. */
export type TitleOf = (link: PageLink) => string | undefined;

/**
 * A value as text, which is also what makes two values the same: the kind's own `text`, or the value itself when that
 * is text already. A plugin may read a value into anything, and one only it understands goes by what was `written`.
 */
export const valueText = (kind: FieldKind, value: unknown, written: string): string =>
	kind.text?.(value).trim() || (isScalar(value) ? plainText(value).trim() : '') || written;

/** What a value reads as on its own: each page it links to, or the value as text. */
export function valueNames(kind: FieldKind, value: unknown, written: string, titleOf: TitleOf = () => undefined): string[] {
	const pages = (kind.links?.(value) ?? []).map((link) => titleOf(link) ?? link.target.split('/').at(-1)!);
	return pages.length > 0 ? pages : [valueText(kind, value, written)];
}

/**
 * The categories a page's fields file it under, by title: `status: griefed` with `{value} artworks` gives "Griefed
 * artworks". A link stands for the page it leads to, by the title `titleOf` gives, so every spelling of a link files
 * into one category; without a title it is the name as written. A value its kind can't read files the page nowhere.
 */
export function pageCategories(type: PageType, properties: Properties, titleOf?: TitleOf): string[] {
	const titles = withRecords(readFields(type, properties)).flatMap((value) => {
		const { definition, result } = value;
		if (!definition?.category || !result.ok) return [];
		// Entries that are no records show as text, but only a record sets the field.
		if (definition.kind.records && !recordsOf(value).some(({ values }) => values[0]?.name)) return [];
		const { category } = definition;
		// A slash in a category starts one within another, which only the pattern should do.
		return valueNames(definition.kind, result.value, value.text, titleOf).map((name) => upperFirst(category.replaceAll(VALUE, () => name.replaceAll('/', '-'))));
	});
	return [...new Set(titles)];
}

/** Heads the fields a page sets that its type doesn't have. */
const UNKNOWN_SECTION = 'Other';

/** `items` under their fields' sections: those without one first, then each section where it first appears. */
export function bySection<T>(items: readonly T[], sectionOf: (item: T) => string | undefined): { heading?: string; items: T[] }[] {
	const sections = new Map<string | undefined, T[]>([[undefined, []]]);
	for (const item of items) {
		const heading = sectionOf(item);
		sections.set(heading, [...(sections.get(heading) ?? []), item]);
	}
	return [...sections].filter(([, grouped]) => grouped.length > 0).map(([heading, grouped]) => ({ heading, items: grouped }));
}

/** The infobox section a page's field shows in. */
export const sectionOf = ({ definition }: FieldValue) => (definition ? definition.section : UNKNOWN_SECTION);

/** What is wrong with `values`, set for `fields`: ones their kinds can't read, and required ones left blank. */
function mistakes(fields: readonly FieldDefinition[], values: readonly FieldValue[]): { field: string; message: string }[] {
	const unreadable = values.flatMap((value) => {
		const { name: field, definition, result } = value;
		if (!result.ok) return [{ field, message: result.problem }];
		const inRecords = definition?.kind.fields?.(definition.settings) ?? [];
		return recordsOf(value).flatMap(({ position, values }) =>
			mistakes(inRecords, values).map((mistake) => ({
				field,
				message: `has a mistake in entry ${position}: ${mistake.field && `"${mistake.field}" `}${mistake.message}`
			}))
		);
	});
	// An entry that is no record is wrong as a whole.
	if (values.some(({ name }) => name === '')) return unreadable;
	const blank = fields.filter(({ name, required }) => required && !values.some((value) => value.name === name));
	return [...unreadable, ...blank.map(({ name }) => ({ field: name, message: 'is required, but left blank' }))];
}

/**
 * What is wrong with one typed page: values its type can't read, fields it doesn't have, required ones left blank, and
 * a leftover `infobox:`.
 */
export function pageProblems({ path, properties }: PageSource, type: PageType): Problem[] {
	const problems = mistakes(type.fields, readFields(type, properties)).map((mistake): Problem => ({ path, ...mistake }));
	if (properties.infobox !== undefined) {
		problems.push({ path, message: `has both \`type: ${type.name}\` and \`infobox:\`; the page type is used and \`infobox:\` is ignored` });
	}
	return problems;
}
