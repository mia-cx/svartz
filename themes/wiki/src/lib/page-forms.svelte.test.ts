/** The forms an editor gets for a wiki's page types, over the `PageForms` contract it draws them from. */
import { createVaultView, type FormField, type IndexEntry, type RegisteredFieldKind } from '@svartz/core';
import { afterEach, describe, expect, it } from 'vitest';
import { pageForms } from './page-forms.svelte.js';
import ProbeInput from './page-forms.test.svelte';

const entry = (path: string, properties: Record<string, unknown>): IndexEntry => {
	const slug = path.replace(/\.md$/, '').toLowerCase();
	return {
		...{ slug, path, properties, href: `/${slug}/`, title: slug, page: { toc: false, comments: false } },
		...{ tags: [], aliases: [], content: '', links: [], toc: [], wordCount: 0, readingTimeMinutes: 1 }
	};
};

const ENTRIES = [
	entry('types/Community.md', { defines: 'community', label: 'Community' }),
	entry('types/Alliance.md', { defines: 'alliance', extends: 'community' }),
	entry('types/Artwork.md', {
		defines: 'artwork',
		label: 'Artwork',
		fields: {
			image: { kind: 'media', required: true },
			status: { kind: 'choice', options: { maintained: 'green', griefed: 'red' } },
			owner: { kind: 'link', to: 'community' },
			artists: { kind: 'links' },
			ink: { kind: 'colour', label: 'Main colour' },
			pixels: { kind: 'number' },
			source: { kind: 'url' },
			note: { kind: 'text' },
			odd: { kind: 'nonsense' },
			spot: { kind: 'spot', near: 'North' },
			started: { kind: 'date', section: 'History' },
			moves: { kind: 'records', section: 'History', fields: { on: { kind: 'date', required: true }, to: { kind: 'text' } } }
		}
	}),
	entry('Osu.md', { type: 'alliance' }),
	entry('Rainbow.md', { type: 'community' }),
	entry('Mia.md', {})
];

const forms = (fieldKinds: RegisteredFieldKind[] = [], more: readonly IndexEntry[] = []) => {
	const entries = [...ENTRIES, ...more];
	const all = entries.map(({ href }) => href);
	const routes = { mountPath: '', notes: all, redirects: {}, tags: [], folders: [], feed: [], theme: [], all };
	const index = { version: '1.0.0', entries, graph: {}, backlinks: {}, search: [], tags: [], folders: [], routes, assets: [] };
	return pageForms({ vault: createVaultView(index, 'wiki', '', fieldKinds), themeConfig: {} });
};
const spot = {
	name: 'spot',
	settings: ({ near }: Record<string, unknown>) => ({ ok: true, value: near }),
	describe: () => 'A spot on the map',
	parse: (raw: unknown) => (raw === 'nowhere' ? { ok: false, problem: 'expected a spot, got "nowhere"' } : { ok: true, value: raw })
};

afterEach(() => document.body.replaceChildren());

it('offers the page types by their labels, and fields only to pages of one', async () => {
	const { types, fields } = await forms();
	expect(types).toEqual([
		{ name: 'alliance', label: 'Alliance' },
		{ name: 'artwork', label: 'Artwork' },
		{ name: 'community', label: 'Community' }
	]);
	expect([fields({}), fields({ type: 'nothing' }), fields({ type: 'artwork', defines: 'mural' })]).toEqual([undefined, undefined, undefined]);
});

it('gives each kind the input that fits it', async () => {
	const fields = (await forms([{ plugin: 'atlas', kind: spot }])).fields({ type: 'artwork' })!;
	const shape = ({ name, label, section, required, hint, input }: FormField): unknown[] => [
		name,
		label,
		section,
		required,
		hint,
		input.type === 'records' ? ['records', input.fields.map(shape)] : input.type === 'choice' ? input.options : input.type
	];
	expect(fields.map(shape)).toEqual([
		['image', 'Image', undefined, true, 'The web address of an image', 'image'],
		['status', 'Status', undefined, false, undefined, ['maintained', 'griefed']],
		['owner', 'Owner', undefined, false, undefined, 'page'],
		['artists', 'Artists', undefined, false, undefined, 'page'],
		['ink', 'Main colour', undefined, false, undefined, 'colour'],
		['pixels', 'Pixels', undefined, false, undefined, 'number'],
		['source', 'Source', undefined, false, undefined, 'url'],
		['note', 'Note', undefined, false, undefined, 'text'],
		// The definition has a mistake, so the page shows its text.
		['odd', 'Odd', undefined, false, undefined, 'text'],
		['spot', 'Spot', undefined, false, 'A spot on the map', 'text'],
		['started', 'Started', 'History', false, undefined, 'date'],
		['moves', 'Moves', 'History', false, undefined, ['records', [['on', 'On', undefined, true, undefined, 'date'], ['to', 'To', undefined, false, undefined, 'text']]]]
	]);
	const pages = fields.flatMap(({ input }) => (input.type === 'page' ? [[input.several, input.suggested && [...input.suggested]]] : []));
	expect(pages).toEqual([[false, ['Osu.md', 'Rainbow.md']], [true, undefined]]);
	expect(fields.map(({ problem }) => problem('nowhere')).filter(Boolean)).toContain('Expected a spot, got "nowhere".');
});

it("gives a field its type's hint, in records too, before what its kind says of itself", async () => {
	const { fields } = await forms([{ plugin: 'atlas', kind: spot }], [
		entry('types/Mural.md', {
			defines: 'mural',
			extends: 'artwork',
			fields: {
				...{ image: { hint: 'Zoom in first' }, pixels: { hint: 'Without the frame' }, spot: { hint: 'Where it hangs' }, note: false },
				moves: { hint: 'Oldest first', fields: { on: { hint: 'The day it arrived' } } }
			}
		})
	]);
	const hinted = (all: readonly FormField[]): unknown[] => all.flatMap(({ name, hint, input }) => [...(hint ? [[name, hint]] : []), ...(input.type === 'records' ? hinted(input.fields) : [])]);
	const mural = fields({ type: 'mural' })!;
	expect(hinted(mural)).toEqual([['image', 'Zoom in first'], ['pixels', 'Without the frame'], ['spot', 'Where it hangs'], ['moves', 'Oldest first'], ['on', 'The day it arrived']]);
	expect(mural.map(({ name }) => name)).not.toContain('note');
	expect(hinted(fields({ type: 'artwork' })!)).toEqual([['image', 'The web address of an image'], ['spot', 'A spot on the map']]);
});

describe("a plugin's own input", () => {
	it('gets the value and settings, follows changes, and writes what it is given', async () => {
		const input = async () => ({ default: ProbeInput });
		const field = (await forms([{ plugin: 'atlas', kind: spot, input }])).fields({ type: 'artwork' })!.find(({ name }) => name === 'spot')!;
		if (field.input.type !== 'custom') throw new Error('not its own input');
		const written: unknown[] = [];
		const state = { id: 'spot', value: 'Bay', describedBy: 'spot-help', invalid: false, disabled: false, onchange: (value: unknown) => written.push(value) };
		const mounted = await field.input.mount(document.body, state);
		const box = document.querySelector<HTMLInputElement>('#spot')!;
		expect([box.value, box.title]).toEqual(['Bay', 'Spot near North']);

		box.value = 'Cape';
		box.dispatchEvent(new Event('input', { bubbles: true }));
		expect(written).toEqual(['Cape']);
		mounted.update({ value: 'Pier', disabled: true, invalid: true });
		await expect.poll(() => [box.value, box.disabled, box.getAttribute('aria-invalid')]).toEqual(['Pier', true, 'true']);
		mounted.destroy();
		await expect.poll(() => document.querySelector('#spot')).toBeNull();
	});
});
