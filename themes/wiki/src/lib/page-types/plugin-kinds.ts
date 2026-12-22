/** Field kinds from plugins, beside the built-in ones. Like the kinds, it runs in the build, the theme and an editor. */
import type { RegisteredFieldKind } from '@svartz/core';
import { builtInKinds, isRecord, type FieldKind, type FieldKinds, type Parsed } from './kinds.js';

/**
 * What a plugin's field component receives: values that kinds have read, never the page's raw frontmatter, which on a
 * wiki anyone may have written.
 */
export interface FieldKindProps<Value = unknown, Settings = unknown> {
	/** What the kind's `parse` read. */
	readonly value: Value;
	/** What the kind's `settings` read from the field's definition. */
	readonly settings: Settings;
	/** The field's label, which already heads the value. */
	readonly label: string;
	/** The page's title, to name an image or a frame after. */
	readonly title: string;
	/**
	 * The page's values by field name, each as its own kind read it; in a record, that record's values. A blank or
	 * unreadable one is absent, as is one whose definition has a mistake.
	 */
	readonly fields: ReadonlyMap<string, unknown>;
}

/** What a plugin's `input` component receives in an editor. */
export interface FieldInputProps<Settings = unknown> {
	/** The id its control must have: the field's label names it. */
	readonly id: string;
	/** The value as the page's frontmatter has it, readable or not; `undefined` when blank. */
	readonly value: unknown;
	/** What the kind's `settings` read from the field's definition. */
	readonly settings: Settings;
	readonly label: string;
	/** The id of the field's hint and mistake, for `aria-describedby`. */
	readonly describedBy: string;
	readonly invalid: boolean;
	readonly disabled: boolean;
	/** Writes what the kind's `parse` reads: text, a number, a list or a map. `undefined` clears the field. */
	readonly onchange: (value: unknown) => void;
}

const isFieldKind = (kind: unknown): kind is FieldKind =>
	isRecord(kind) && typeof kind.name === 'string' && kind.name.trim() !== '' && typeof kind.parse === 'function' && typeof kind.describe === 'function';

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What `read` gives, or `otherwise` when it throws. */
function safely<T>(read: () => T, otherwise: (error: unknown) => T): T {
	try {
		return read();
	} catch (error) {
		return otherwise(error);
	}
}

/**
 * A plugin's kind that can't take the build or a page down. `parse` also tries the methods that later read its value,
 * and `settings` those that read its settings, so one that throws counts as a mistake in the field: the build warns by
 * name and the field shows as text. Should one throw only later, it gives nothing. Each method runs on the kind itself,
 * which may be a class instance, and one the kind lacks stays absent, since lists ask which a kind has.
 */
function guarded(kind: FieldKind): FieldKind {
	const attempt = <Value>(read: () => Parsed<Value>): Parsed<Value> =>
		safely(read, (error) => ({ ok: false, problem: `made its kind fail: ${reasonOf(error)}` }));
	return {
		name: kind.name,
		settings: (...input) =>
			attempt(() => {
				const settings = kind.settings?.(...input) ?? { ok: true, value: undefined };
				if (settings.ok) {
					kind.describe(settings.value);
					kind.options?.(settings.value);
					kind.fields?.(settings.value);
				}
				return settings;
			}),
		describe: (settings) => safely(() => kind.describe(settings), () => kind.name),
		parse: (raw, settings) =>
			attempt(() => {
				const parsed = kind.parse(raw, settings);
				if (parsed.ok) {
					kind.links?.(parsed.value);
					kind.attachment?.(parsed.value);
					kind.records?.(parsed.value);
					if (kind.text && typeof kind.text(parsed.value) !== 'string') throw new TypeError('`text` must give a string');
				}
				return parsed;
			}),
		...(kind.links && { links: (value) => safely(() => kind.links!(value), () => []) }),
		...(kind.attachment && { attachment: (value) => safely(() => kind.attachment!(value), () => undefined) }),
		...(kind.text && { text: (value) => safely(() => kind.text!(value), () => '') }),
		...(kind.options && { options: (settings) => safely(() => kind.options!(settings), () => []) }),
		...(kind.fields && { fields: (settings) => safely(() => kind.fields!(settings), () => []) }),
		...(kind.records && { records: (value) => safely(() => kind.records!(value), () => []) })
	};
}

/**
 * The built-in kinds and those a vault's plugins register. Throws, naming the plugins, when a file holds no kind or two
 * kinds share a name: which one a page meant would depend on the order of the config.
 */
export function fieldKindsWith(registered: readonly RegisteredFieldKind[] = []): FieldKinds {
	const kinds = new Map(builtInKinds);
	const owners = new Map<string, string>();
	for (const { plugin, kind } of registered) {
		if (!isFieldKind(kind)) {
			throw new Error(`Plugin "${plugin}" registers a field kind whose file doesn't default-export one: an object with \`name\`, \`describe\` and \`parse\`.`);
		}
		if (builtInKinds.has(kind.name)) throw new Error(`Plugin "${plugin}" registers the field kind "${kind.name}", which the wiki theme already has. Give it another name.`);
		const owner = owners.get(kind.name);
		if (owner !== undefined) throw new Error(`Plugins "${owner}" and "${plugin}" both register the field kind "${kind.name}". Rename one, or disable its plugin.`);
		owners.set(kind.name, plugin);
		kinds.set(kind.name, guarded(kind));
	}
	return kinds;
}
