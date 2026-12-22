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
 *   status: { kind: choice, options: { maintained: green, griefed: red } }
 *   alliance: { kind: link, to: alliance }
 *   started: { kind: date, section: History }
 * ```
 */
import { builtInKinds, isEmpty, isRecord, plainText, textKind, type FieldKind, type FieldKinds, type Parsed, type Properties } from './kinds.js';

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
	readonly kind: FieldKind;
	/** What the kind read from the definition, for the kind's own functions. */
	readonly settings: unknown;
}

export interface PageType {
	/** What pages put in `type:`. */
	readonly name: string;
	readonly label: string;
	/** The note that defines it. */
	readonly path: string;
	/** In the order the infobox shows them. */
	readonly fields: readonly FieldDefinition[];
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
	...['type', 'defines', 'extends', 'notices', 'infobox', 'hatnote', 'featured']
]);

/** Frontmatter that Svartz reads, but that a page type may also define: a page sets it without its type having it. */
const SHARED = new Set(['image', 'cover', 'socialImage', 'source']);

/** `part of` and `part-of` read "Part of" unless the definition says otherwise, whatever the reader's locale. */
const labelFrom = (name: string) => {
	const words = name.replace(/[-_]+/g, ' ').trim();
	return words.charAt(0).toUpperCase() + words.slice(1);
};

const string = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** The vault folder page types live in: `theme.typesFolder`, or `types`. */
export const typesFolder = (themeConfig?: Properties) => string(themeConfig?.typesFolder)?.replace(/^\/+|\/+$/g, '') || 'types';

function readField(name: string, raw: unknown, kinds: FieldKinds): { field: FieldDefinition; problem?: string } {
	const definition = isRecord(raw) ? raw : {};
	const base = { name, label: string(definition.label) ?? labelFrom(name), section: string(definition.section) };
	/** The field as plain text, so a slip in the definition never hides what pages say. */
	const asText = (problem: string) => ({ field: { ...base, kind: textKind, settings: undefined }, problem: `${problem}; shown as text` });

	const kindName = string(definition.kind);
	if (!kindName) return asText('needs a kind, such as { kind: text }');
	const kind = kinds.get(kindName);
	if (!kind) return asText(`has the unknown kind "${kindName}"; the kinds are ${[...kinds.keys()].join(', ')}`);
	const settings = kind.settings?.(definition);
	if (settings && !settings.ok) return asText(settings.problem);
	return { field: { ...base, kind, settings: settings?.value } };
}

/**
 * The page types `pages` define, by name, and what is wrong with their definitions. A definition with a mistake still
 * defines its type, less the mistake, so one bad edit never takes a wiki's infoboxes down. A password-protected note
 * defines nothing: public pages can't depend on what only some readers can open. `metadataFields` are the keys the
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
	const types = new Map<string, PageType>();
	const problems: Problem[] = [];
	const definitions = pages
		.filter(({ path, properties }) => path.startsWith(`${folder}/`) && string(properties.defines) && properties.password_group === undefined)
		.sort((left, right) => (left.path < right.path ? -1 : 1));
	for (const { path, properties } of definitions) {
		const name = string(properties.defines)!;
		const other = types.get(name);
		if (other) {
			problems.push({ path, message: `defines the page type "${name}", which ${other.path} already defines` });
			continue;
		}
		if (!isEmpty(properties.fields) && !isRecord(properties.fields)) {
			problems.push({ path, message: '`fields` must map each field name to its kind, such as { status: { kind: text } }' });
		}
		const fields: FieldDefinition[] = [];
		for (const [fieldName, raw] of isRecord(properties.fields) ? Object.entries(properties.fields) : []) {
			if (metadata.has(fieldName)) {
				problems.push({ path, field: fieldName, message: 'is page metadata, so a page type cannot use the name' });
				continue;
			}
			const { field, problem } = readField(fieldName, raw, kinds);
			fields.push(field);
			if (problem) problems.push({ path, field: fieldName, message: problem });
		}
		types.set(name, { name, label: string(properties.label) ?? string(properties.title) ?? labelFrom(name), path, fields, metadata });
	}
	return { types, problems };
}

/** The page type a note is a page of. A note that defines a type is its documentation, never a page of another. */
export function pageTypeOf({ path, properties }: PageSource, types: PageTypes): PageType | undefined {
	const type = types.get(string(properties.type) ?? '');
	return type && !definedBy(path, types) ? type : undefined;
}

/** The page type the note at `path` defines. */
export const definedBy = (path: string, types: PageTypes): PageType | undefined => [...types.values()].find((type) => type.path === path);

/** The fields a page sets: its type's, in the type's order, then any the type doesn't have. Blank ones are left out. */
export function readFields(type: PageType, properties: Properties): FieldValue[] {
	const defined = type.fields
		.filter(({ name }) => Object.hasOwn(properties, name) && !isEmpty(properties[name]))
		.map((definition): FieldValue => {
			const { name, label, kind, settings } = definition;
			return { name, label, definition, result: kind.parse(properties[name], settings), text: plainText(properties[name]) };
		});
	const names = new Set(type.fields.map(({ name }) => name));
	const unknown = Object.entries(properties)
		.filter(([name, raw]) => !names.has(name) && !type.metadata.has(name) && !SHARED.has(name) && !isEmpty(raw))
		.map(([name, raw]): FieldValue => ({
			name,
			label: labelFrom(name),
			result: { ok: false, problem: `isn't a field of the page type "${type.name}"` },
			text: plainText(raw)
		}));
	return [...defined, ...unknown];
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

/** What is wrong with one typed page: values its type can't read, fields it doesn't have, and a leftover `infobox:`. */
export function pageProblems({ path, properties }: PageSource, type: PageType): Problem[] {
	const problems = readFields(type, properties).flatMap(({ name, result }): Problem[] =>
		result.ok ? [] : [{ path, field: name, message: result.problem }]
	);
	if (properties.infobox !== undefined) {
		problems.push({ path, message: `has both \`type: ${type.name}\` and \`infobox:\`; the page type is used and \`infobox:\` is ignored` });
	}
	return problems;
}
