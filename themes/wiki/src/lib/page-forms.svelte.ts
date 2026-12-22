/** Page types as an editor's form: each field's kind says which input fits it and what is wrong with a value. */
import type { FormField, FormInput, PageForms, PageFormsSite } from '@svartz/core';
import { mount, unmount, type Component } from 'svelte';
import { isPageOfType, pageTypeOf, type FieldDefinition, type FieldInputProps, type FieldKind, type LinkSettings } from './page-types/index.js';
import { textKind } from './page-types/kinds.js';
import { siteTypes } from './wiki.js';

/** Built-in kinds whose input is all they need. The rest depend on the field's settings. */
const INPUTS: Readonly<Record<string, FormInput>> = {
	text: { type: 'text' },
	media: { type: 'image' },
	number: { type: 'number' },
	date: { type: 'date' },
	colour: { type: 'colour' },
	url: { type: 'url' }
};

type LoadInput = () => Promise<{ readonly default: unknown }>;

/** A plugin's own input, mounted for an editor that knows nothing of Svelte. */
const customInput = (load: LoadInput, { label, settings }: FieldDefinition): FormInput => ({
	type: 'custom',
	async mount(target, state) {
		const Input = (await load()).default as Component<FieldInputProps>;
		const props = $state<FieldInputProps>({ ...state, label, settings });
		const input = mount(Input, { target, props });
		return {
			update: (next) => void Object.assign(props, next),
			destroy: () => void unmount(input)
		};
	}
});

export async function pageForms({ vault, themeConfig }: PageFormsSite): Promise<PageForms> {
	const types = siteTypes({ entries: vault.entries, metadataFields: vault.metadataFields, fieldKinds: vault.fieldKinds, themeConfig });
	const pluginInputs = new Map(vault.fieldKinds?.flatMap(({ kind, input }) => (input ? [[(kind as FieldKind).name, input] as const] : [])));

	/** The pages a link should point at: those of the types its `to` names, or any page when it names none that exist. */
	function suggested({ to }: LinkSettings): ReadonlySet<string> | undefined {
		const named = to.filter((name) => types.has(name));
		return named.length === 0 ? undefined : new Set(vault.entries.filter((entry) => named.some((name) => isPageOfType(entry, name, types))).map(({ path }) => path));
	}

	function inputOf(field: FieldDefinition): FormInput {
		const { kind, settings } = field;
		if (kind === textKind) return { type: 'text' };
		const input = pluginInputs.get(kind.name);
		if (input) return customInput(input, field);
		if (kind.name === 'link' || kind.name === 'links') return { type: 'page', several: kind.name === 'links', suggested: suggested(settings as LinkSettings) };
		if (kind.name === 'records') return { type: 'records', fields: (kind.fields?.(settings) ?? []).map(formField) };
		const options = kind.options?.(settings);
		if (options?.length) return { type: 'choice', options };
		return INPUTS[kind.name] ?? { type: 'text' };
	}

	function formField(field: FieldDefinition): FormField {
		const { name, label, section, required, hint, kind, settings } = field;
		const input = inputOf(field);
		// Neither a text input nor a plugin's own shows what the kind reads, so the kind says it.
		const kindHint = ['text', 'image', 'custom'].includes(input.type) && kind.name !== 'text' && kind !== textKind ? kind.describe(settings) : undefined;
		return {
			name,
			label,
			section,
			required,
			hint: hint ?? kindHint,
			input,
			problem(raw) {
				const result = kind.parse(raw, settings);
				return result.ok ? undefined : `${result.problem.charAt(0).toUpperCase()}${result.problem.slice(1)}.`;
			}
		};
	}

	return {
		types: [...types.values()].map(({ name, label }) => ({ name, label })).sort((left, right) => left.label.localeCompare(right.label)),
		// A page that defines a type is its documentation, never a page of one.
		fields: (properties) => (properties.defines === undefined ? pageTypeOf({ path: '', properties }, types)?.fields.map(formField) : undefined)
	};
}
