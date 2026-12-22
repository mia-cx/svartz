/**
 * Field kinds: what a page type's field may hold. A kind reads a raw frontmatter value, says why a value is wrong, and
 * names the pages and files the value refers to. The build and the browser editor both run these, so nothing here
 * imports Svelte, Node, or `@svartz/ui`. How a kind looks is in `components/fields`, keyed by the kind's name.
 */
import { parseMediaReference } from '@svartz/plugins/media';
import type { BadgeHue } from '@svartz/ui';
import type { FieldDefinition, FieldValue } from './page-types.js';

export type Properties = Readonly<Record<string, unknown>>;

/** A value that was read, or what is wrong with it, worded to follow "the field": `expected a number, got "tall"`. */
export type Parsed<Value> = { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly problem: string };

/** A `[[Page]]` or `[[Page|label]]` a field holds. `raw` is the text as written, which the index keys resolved links by. */
export interface PageLink {
	readonly raw: string;
	readonly target: string;
	readonly label?: string;
}

/** What a kind can ask for while it reads a field's definition. */
export interface SettingsContext<Settings = unknown> {
	/** What this kind read from the parent type's definition, when a child type redefines the field. */
	readonly inherited?: Settings;
	/** Reads the fields of a record as a page type's own are read, on top of those it inherits. */
	readFields(raw: Properties, inherited?: readonly FieldDefinition[]): RecordSettings;
	/** Reports a mistake that the definition still works without. */
	report(problem: string): void;
}

/**
 * One kind of field. `Settings` is what a field's definition configures, such as a choice's options; a kind without
 * any leaves `settings` out.
 */
export interface FieldKind<Value = unknown, Settings = unknown> {
	/** What a field's `kind:` names. */
	readonly name: string;
	/** Reads this kind's own keys from a field's definition. */
	settings?(definition: Properties, context: SettingsContext<Settings>): Parsed<Settings>;
	/** What the field holds, in a few words, for the page type's own page: `One of: active, disbanded`. */
	describe(settings: Settings): string;
	/** Reads one page's value. Never called for an empty value. */
	parse(raw: unknown, settings: Settings): Parsed<Value>;
	/** The pages the value links to, which the build turns into backlinks. */
	links?(value: Value): readonly PageLink[];
	/** The vault attachment the value names, if it names one. */
	attachment?(value: Value): string | undefined;
	/**
	 * The value in words, for `{value}` in a category and for lists that group, sort or filter by the field. A value that
	 * isn't text, a number or a date needs one: without it, those use what the page wrote.
	 */
	text?(value: Value): string;
	/** The values a field can hold, as text and in order, when they are a fixed set. Lists group and sort pages in that order. */
	options?(settings: Settings): readonly string[];
	/** For a kind that holds records: the fields each record has. */
	fields?(settings: Settings): readonly FieldDefinition[];
	/** For a kind that holds records: each one. Their links, files and mistakes count as the page's. */
	records?(value: Value): readonly FieldRecord[];
}

const ok = <Value>(value: Value): Parsed<Value> => ({ ok: true, value });

export const isRecord = (value: unknown): value is Properties =>
	typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** A field someone left blank, as in a form's untouched inputs: it shows nothing and isn't a mistake. */
export const isEmpty = (raw: unknown): boolean =>
	raw === undefined ||
	raw === null ||
	(typeof raw === 'string' && raw.trim() === '') ||
	(Array.isArray(raw) && raw.every(isEmpty)) ||
	(isRecord(raw) && Object.values(raw).every(isEmpty));

/** Any frontmatter value as the plain text a reader can make sense of. */
export function plainText(raw: unknown): string {
	if (raw === undefined || raw === null) return '';
	// YAML reads an unquoted 2026-08-01 as a date at midnight UTC.
	if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? '' : raw.toISOString().replace(/T00:00:00\.000Z$/, '');
	if (Array.isArray(raw)) return raw.map(plainText).join(', ');
	if (isRecord(raw)) return Object.entries(raw).map(([key, value]) => `${key}: ${plainText(value)}`).join(', ');
	return String(raw);
}

const expected = (what: string, raw: unknown): Parsed<never> => ({ ok: false, problem: `expected ${what}, got "${plainText(raw)}"` });

export const isScalar = (raw: unknown) => typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' || raw instanceof Date;

const text: FieldKind<string> = {
	name: 'text',
	describe: () => 'Text',
	parse: (raw) => (isScalar(raw) ? ok(plainText(raw)) : expected('text', raw))
};

const number: FieldKind<number> = {
	name: 'number',
	describe: () => 'A number',
	parse(raw) {
		const value = typeof raw === 'string' ? Number(raw) : raw;
		return typeof value === 'number' && Number.isFinite(value) ? ok(value) : expected('a number', raw);
	}
};

/** A day, or a timestamp, in UTC unless it says otherwise as YAML reads unquoted ones. */
const DATE = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** The UTC day of an ISO date, or undefined for one the calendar or the clock lacks. */
function utcDay(iso: string): string | undefined {
	const time = new Date(iso);
	return Number.isNaN(time.getTime()) ? undefined : time.toISOString().slice(0, 10);
}

/** A calendar day, held as `2026-08-01` so values sort as text. */
const date: FieldKind<string> = {
	name: 'date',
	describe: () => 'A date, such as 2026-08-01',
	parse(raw) {
		const written = plainText(raw).trim();
		const [, calendarDay, offset] = DATE.exec(written) ?? [];
		// The round trip refuses days the calendar lacks, such as 2026-02-30, which `Date` may roll over.
		const real = calendarDay !== undefined && utcDay(calendarDay) === calendarDay;
		const day = real ? utcDay(written === calendarDay || offset ? written : `${written}Z`) : undefined;
		return day ? ok(day) : expected('a date such as 2026-08-01', raw);
	}
};

const PAGE_LINK = /^\[\[([^\][|#]+)(?:\|([^\][]+))?\]\]$/;

function readPageLink(raw: unknown): PageLink | undefined {
	const match = typeof raw === 'string' ? PAGE_LINK.exec(raw.trim()) : null;
	return match ? { raw: match[0], target: match[1]!.trim(), label: match[2]?.trim() } : undefined;
}

const LINK_EXAMPLE = 'a page link in quotes, such as "[[Page]]"';

/** The page types a link's `to` names: what an editor's page picker offers. A link to another type is still valid. */
export interface LinkSettings {
	readonly to: readonly string[];
}

function linkSettings({ to }: Properties): Parsed<LinkSettings> {
	const types = isEmpty(to) ? [] : [to].flat();
	return types.every((type) => typeof type === 'string')
		? ok({ to: types })
		: { ok: false, problem: '`to` must name a page type, or list several' };
}

const link: FieldKind<PageLink, LinkSettings> = {
	name: 'link',
	settings: linkSettings,
	describe: ({ to }) => (to.length ? `A link to: ${to.join(', ')}` : 'A link to a page'),
	parse(raw) {
		const page = readPageLink(raw);
		return page ? ok(page) : expected(LINK_EXAMPLE, raw);
	},
	links: (page) => [page]
};

const links: FieldKind<readonly PageLink[], LinkSettings> = {
	name: 'links',
	settings: linkSettings,
	describe: ({ to }) => (to.length ? `Links to: ${to.join(', ')}` : 'Links to pages'),
	parse(raw) {
		const pages: PageLink[] = [];
		for (const item of Array.isArray(raw) ? raw : [raw]) {
			const page = readPageLink(item);
			if (!page) return expected(LINK_EXAMPLE, item);
			pages.push(page);
		}
		return ok(pages);
	},
	links: (pages) => pages
};

/** A record rather than a list, so the compiler finds a hue the design system adds or drops. */
const HUES: Readonly<Record<BadgeHue, true>> = {
	blue: true,
	cyan: true,
	teal: true,
	green: true,
	amber: true,
	orange: true,
	red: true,
	violet: true,
	neutral: true
};
const isHue = (value: unknown): value is BadgeHue => typeof value === 'string' && Object.hasOwn(HUES, value);

/** A choice's options in order, each with its badge's hue. */
export interface ChoiceSettings {
	readonly options: ReadonlyMap<string, BadgeHue>;
}

const choice: FieldKind<string, ChoiceSettings> = {
	name: 'choice',
	settings({ options }, { inherited, report }) {
		const written: [string, unknown][] = Array.isArray(options)
			? options.map((option) => [plainText(option), undefined])
			: isRecord(options)
				? Object.entries(options)
				: [];
		const entries = written.map(([option, hue]) => [option, hue ?? inherited?.options.get(option) ?? 'neutral'] as const);
		if (entries.length === 0) return { ok: false, problem: 'a choice needs `options`, such as [active, disbanded]' };
		const hues = new Map<string, BadgeHue>();
		for (const [option, hue] of entries) {
			if (!isHue(hue)) return { ok: false, problem: `the option "${option}" has the colour "${plainText(hue)}"; use one of ${Object.keys(HUES).join(', ')}` };
			hues.set(option, hue);
		}
		// A list of the parent type groups the child's pages by the parent's options.
		const added = inherited ? [...hues.keys()].filter((option) => !inherited.options.has(option)) : [];
		if (added.length === 0) return ok({ options: hues });
		report(`adds the options ${added.join(', ')}, but a type can only narrow the options it inherits`);
		added.forEach((option) => hues.delete(option));
		return ok(hues.size > 0 ? { options: hues } : inherited!);
	},
	describe: ({ options }) => `One of: ${[...options.keys()].join(', ')}`,
	parse(raw, { options }) {
		const value = plainText(raw);
		return isScalar(raw) && options.has(value) ? ok(value) : expected(`one of ${[...options.keys()].join(', ')}`, raw);
	},
	options: ({ options }) => [...options.keys()]
};

const colour: FieldKind<string> = {
	name: 'colour',
	describe: () => 'A hex colour in quotes, such as "#ed1c24"',
	parse: (raw) =>
		typeof raw === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(raw.trim())
			? ok(raw.trim().toLowerCase())
			: expected('a hex colour such as "#ed1c24"', raw)
};

/** The value when it is a web address. Refusing every other scheme keeps `javascript:` out of a link. */
function webAddress(raw: unknown): string | undefined {
	if (typeof raw !== 'string') return undefined;
	// Not `URL.canParse`: Safari 16 and Chrome before 120, inside Vite's default target, lack it.
	try {
		const { protocol, href } = new URL(raw.trim());
		return protocol === 'https:' || protocol === 'http:' ? href : undefined;
	} catch {
		return undefined;
	}
}

const url: FieldKind<string> = {
	name: 'url',
	describe: () => 'A web address',
	parse(raw) {
		const address = webAddress(raw);
		return address ? ok(address) : expected('a web address such as https://example.com', raw);
	}
};

const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/** An image: a web address, an upload (`media:<hash>.png`), or an attachment by name. */
const media: FieldKind<string> = {
	name: 'media',
	describe: () => 'The web address of an image',
	parse(raw) {
		const address = webAddress(raw);
		if (address) return ok(address);
		if (typeof raw === 'string' && parseMediaReference(raw.trim())?.kind === 'image') return ok(raw.trim());
		return typeof raw === 'string' && !SCHEME.test(raw.trim()) && !raw.trim().startsWith('//')
			? ok(raw.trim())
			: expected('the web address of an image', raw);
	},
	attachment: (value) => (SCHEME.test(value) ? undefined : value)
};

/** The fields each record has, and how to read one record's values. */
export interface RecordSettings {
	readonly fields: readonly FieldDefinition[];
	read(record: Properties): readonly FieldValue[];
}

/** One entry of a `records` field. */
export interface FieldRecord {
	/** Its place in the list as written, from 1. */
	readonly position: number;
	/** The fields it sets, or a single value without a label for an entry that is no record. */
	readonly values: readonly FieldValue[];
}

/** A repeated group: a list of small records, each with typed fields of its own. */
const records: FieldKind<readonly FieldRecord[], RecordSettings> = {
	name: 'records',
	settings({ fields }, { inherited, readFields }) {
		const settings = isRecord(fields) && !isEmpty(fields) ? readFields(fields, inherited?.fields) : undefined;
		if (settings?.fields.length) return ok(settings);
		// An entry without fields has nothing to fill in.
		if (settings && inherited) return { ok: false, problem: 'leaves out every field of its records; to leave out all of it, set it to `false` instead' };
		return { ok: false, problem: 'records need `fields`, such as { date: { kind: date } }' };
	},
	describe: () => 'A list of records, each with:',
	parse(raw, { read }) {
		if (!Array.isArray(raw) && !isRecord(raw)) return expected('a list of records, each with its own fields', raw);
		const notRecord = (item: unknown): FieldValue => ({ name: '', label: '', result: expected('a record with its own fields', item), text: plainText(item) });
		const entries = [raw].flat().map((item: unknown, index) => ({ position: index + 1, item }));
		return ok(entries.filter(({ item }) => !isEmpty(item)).map(({ position, item }) => ({ position, values: isRecord(item) ? read(item) : [notRecord(item)] })));
	},
	fields: ({ fields }) => fields,
	records: (value) => value
};

/** A set of kinds by name. */
export type FieldKinds = ReadonlyMap<string, FieldKind>;

/**
 * What an unreadable definition falls back to, so its pages still show what they say. A copy of the `text` kind, so a
 * field read this way can be told from one its type declares as text.
 */
export const textKind: FieldKind = { ...text };

/** The kinds every wiki has. */
export const builtInKinds: FieldKinds = new Map<string, FieldKind>(
	[text, number, date, link, links, choice, colour, url, media, records].map((kind) => [kind.name, kind])
);
