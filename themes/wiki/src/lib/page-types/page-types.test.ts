import { afterEach, describe, expect, it, vi } from 'vitest';
import { bySection, pageProblems, pageTypeOf, readFields, readPageTypes, sectionOf } from './index.js';

const define = (properties: Record<string, unknown>, path = 'types/Artwork.md') => ({ path, properties: { defines: 'artwork', ...properties } });

/** What a page of a type with the one field `value` reads for it. */
function read(definition: Record<string, unknown>, value: unknown) {
	const { types, problems } = readPageTypes([define({ fields: { value: definition } })]);
	expect(problems).toEqual([]);
	return readFields(types.get('artwork')!, { value })[0]!;
}

afterEach(() => vi.restoreAllMocks());

describe('field kinds', () => {
	const vessa = { raw: '[[Vessa]]', target: 'Vessa', label: undefined };
	it.each([
		['text', {}, 'Oil', 'Oil'],
		['text', {}, 1.4, '1.4'],
		['number', {}, 9600, 9600],
		['number', {}, '9600', 9600],
		// YAML reads an unquoted date as a Date at midnight UTC.
		['date', {}, new Date('2026-08-01'), '2026-08-01'],
		['date', {}, '2026-08-01', '2026-08-01'],
		// Quoted or not, a timestamp reads as YAML reads it: in UTC, and with no offset UTC too.
		['date', {}, new Date('2026-08-01T23:00:00-05:00'), '2026-08-02'],
		['date', {}, '2026-08-01T23:00:00-05:00', '2026-08-02'],
		['date', {}, '2026-08-01T10:00:00', '2026-08-01'],
		['date', {}, '2026-08-01T10:00Z', '2026-08-01'],
		['text', {}, new Date('2026-08-01'), '2026-08-01'],
		['text', {}, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'],
		['choice', { options: ['2026-08-01', '2026-08-01T00:00:00.000Z'] }, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'],
		['link', {}, '[[Vessa]]', vessa],
		['link', { to: 'place' }, '[[places/Vessa|the city]]', { raw: '[[places/Vessa|the city]]', target: 'places/Vessa', label: 'the city' }],
		['links', {}, ['[[Vessa]]'], [vessa]],
		['links', {}, '[[Vessa]]', [vessa]],
		['choice', { options: ['active', 'lost'] }, 'lost', 'lost'],
		['choice', { options: { active: 'green', lost: null } }, 'active', 'active'],
		['colour', {}, '#ED1C24', '#ed1c24'],
		['url', {}, 'https://wplace.live/x', 'https://wplace.live/x'],
		['media', {}, 'https://i.example/a.png', 'https://i.example/a.png'],
		['media', {}, 'mirelle.svg', 'mirelle.svg']
	])('%s %j reads %j', (kind, settings, raw, value) => {
		expect(read({ kind, ...settings }, raw).result).toEqual({ ok: true, value });
	});

	it.each([
		['text', {}, { nested: true }, 'nested: true', /expected text/],
		['number', {}, 'about 40', 'about 40', /expected a number, got "about 40"/],
		['date', {}, 'last spring', 'last spring', /expected a date/],
		['date', {}, '2026-02-30', '2026-02-30', /expected a date/],
		['date', {}, '2026-02-30T10:00:00Z', '2026-02-30T10:00:00Z', /expected a date/],
		['date', {}, '2026-08-01T25:00:00Z', '2026-08-01T25:00:00Z', /expected a date/],
		['date', {}, '2026-08-01T99:99Z', '2026-08-01T99:99Z', /expected a date/],
		['date', {}, '2026-08-01Tea', '2026-08-01Tea', /expected a date/],
		// Unquoted, YAML reads [[Vessa]] as a list in a list.
		['link', {}, [['Vessa']], 'Vessa', /in quotes/],
		['link', {}, '[[Vessa]], Lower Wards', '[[Vessa]], Lower Wards', /expected a page link/],
		['links', {}, ['[[Vessa]]', 'Tobin'], '[[Vessa]], Tobin', /got "Tobin"/],
		['choice', { options: ['active', 'lost'] }, 'gone', 'gone', /expected one of active, lost, got "gone"/],
		['colour', {}, 'red', 'red', /expected a hex colour/],
		['url', {}, 'javascript:alert(1)', 'javascript:alert(1)', /expected a web address/],
		['media', {}, 'data:text/html,x', 'data:text/html,x', /web address/]
	])('%s %j refuses %j and keeps it as text', (kind, settings, raw, text, problem) => {
		expect(read({ kind, ...settings }, raw)).toMatchObject({ text, result: { ok: false, problem: expect.stringMatching(problem) } });
	});
});

it('reads web addresses in browsers without `URL.canParse`', () => {
	vi.spyOn(URL, 'canParse').mockImplementation(() => {
		throw new TypeError('URL.canParse is not a function');
	});
	expect(read({ kind: 'url' }, 'https://wplace.live/x').result).toEqual({ ok: true, value: 'https://wplace.live/x' });
	expect(read({ kind: 'url' }, 'wplace').result.ok).toBe(false);
});

describe('readPageTypes', () => {
	it("reads a type's label and its fields in order, under their sections", () => {
		const { types } = readPageTypes([
			define({
				label: 'Map artwork',
				fields: { status: { kind: 'text' }, started: { kind: 'date', section: 'History' }, 'part of': { kind: 'link' }, ended: { kind: 'date', label: 'Finished', section: 'History' } }
			})
		]);
		const type = types.get('artwork')!;
		expect(type.label).toBe('Map artwork');
		// The page sets its fields in another order; the type's wins.
		const values = readFields(type, { ended: '2026-09-02', 'part of': '[[Vessa]]', started: '2026-08-01', status: 'Lost', title: 'Tide', started_by: '' });
		expect(bySection(values, sectionOf).map(({ heading, items }) => [heading, items.map(({ label }) => label)])).toEqual([
			[undefined, ['Status', 'Part of']],
			['History', ['Started', 'Finished']]
		]);
	});

	it('refuses reserved metadata as field names and keeps the other fields', () => {
		const reserved = ['title', 'notices', 'tags', 'aliases', 'order', 'type'];
		const { types, problems } = readPageTypes([define({ fields: Object.fromEntries([...reserved, 'image'].map((name) => [name, { kind: 'media' }])) })]);
		expect(problems.map(({ field }) => field)).toEqual(reserved);
		expect(types.get('artwork')!.fields.map(({ name }) => name)).toEqual(['image']);
	});

	it("leaves out a password-protected definition, so unlocking it can't change public pages", () => {
		const { types } = readPageTypes([
			define({ label: 'Locked', password_group: 'staff' }, 'types/A.md'),
			define({ label: 'Public' }, 'types/Z.md')
		]);
		expect([...types.values()].map(({ label }) => label)).toEqual(['Public']);
	});

	it("treats a vault's renamed metadata as metadata", () => {
		const { types, problems } = readPageTypes([define({ fields: { labels: { kind: 'text' } } })], { metadataFields: ['labels'] });
		expect(problems.map(({ field }) => field)).toEqual(['labels']);
		expect(readFields(types.get('artwork')!, { labels: ['items'], motto: 'x' }).map(({ name }) => name)).toEqual(['motto']);
	});

	it('keeps a type usable when a field is misdefined, and names the field', () => {
		const { types, problems } = readPageTypes([
			define({ fields: { where: { kind: 'wplace-location' }, status: { kind: 'choice' }, tier: { kind: 'choice', options: { free: 'pink' } }, motto: 'text' } })
		]);
		expect(problems.map(({ field, message }) => `${field} ${message}`)).toEqual([
			expect.stringMatching(/^where has the unknown kind "wplace-location"/),
			expect.stringMatching(/^status a choice needs `options`/),
			expect.stringMatching(/^tier the option "free" has the colour "pink"/),
			expect.stringMatching(/^motto needs a kind/)
		]);
		expect(readFields(types.get('artwork')!, { status: 'Lost' })[0]!.result).toEqual({ ok: true, value: 'Lost' });
	});

	it('reads definitions from its folder only, and the first of two for one type', () => {
		const pages = [define({ label: 'Second' }, 'types/b.md'), define({ label: 'First' }, 'types/a.md'), define({ defines: 'place' }, 'places/Vessa.md')];
		const { types, problems } = readPageTypes(pages);
		expect([...types.values()].map(({ label }) => label)).toEqual(['First']);
		expect(problems).toEqual([{ path: 'types/b.md', message: 'defines the page type "artwork", which types/a.md already defines' }]);
		expect([...readPageTypes(pages, { folder: 'places' }).types.keys()]).toEqual(['place']);
	});
});

describe('typed pages', () => {
	const { types } = readPageTypes([define({ type: 'artwork', fields: { status: { kind: 'text' } } })]);
	const type = types.get('artwork')!;

	it('reports fields the type lacks, after its own, and leaves metadata alone', () => {
		const properties = { type: 'artwork', motto: 'Keep it lit', title: 'Tide', image: 'tide.svg', featured: true, status: 'Lost' };
		expect(readFields(type, properties).map(({ name, text }) => [name, text])).toEqual([
			['status', 'Lost'],
			['motto', 'Keep it lit']
		]);
		expect(pageProblems({ path: 'tide.md', properties }, type)).toEqual([
			{ path: 'tide.md', field: 'motto', message: 'isn\'t a field of the page type "artwork"' }
		]);
	});

	it('reads only fields the page sets itself, whatever their names', () => {
		const { types } = readPageTypes([define({ fields: { constructor: { kind: 'text' } } })]);
		expect(readFields(types.get('artwork')!, {})).toEqual([]);
	});

	it("doesn't make a page of the note that defines the type", () => {
		expect(pageTypeOf({ path: 'art/tide.md', properties: { type: 'artwork' } }, types)).toBe(type);
		expect(pageTypeOf({ path: 'types/Artwork.md', properties: { type: 'artwork' } }, types)).toBeUndefined();
	});
});
