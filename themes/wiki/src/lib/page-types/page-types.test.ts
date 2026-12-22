import { afterEach, describe, expect, it, vi } from 'vitest';
import { bySection, isPageOfType, pageCategories, pageProblems, pageTypeOf, readFields, readPageTypes, sectionOf, withRecords } from './index.js';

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

	it("leaves out where an imported page came from", () => {
		const { types } = readPageTypes([define({ fields: { role: { kind: 'text' } } })]);
		const type = [...types.values()][0]!;
		expect(readFields(type, { role: 'Baker', 'imported-from': 'https://wiki.example/index.php?curid=1&oldid=2' }).map(({ name }) => name)).toEqual(['role']);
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

/** Wikiplace's own types: https://github.com/wikiplace/wikiplace.live/blob/main/docs/page-types.md */
const wikiplace = (conflict: Record<string, unknown> = {}) => [
	define(
		{
			defines: 'community-event',
			label: 'Community event',
			fields: {
				starts: { kind: 'date' },
				kind: { kind: 'choice', label: 'Kind of event', options: { trend: 'blue', raid: 'red', other: null }, category: '{value} events' },
				outcome: { kind: 'text', section: 'Result' }
			}
		},
		'types/Community event.md'
	),
	define(
		{
			defines: 'conflict',
			extends: 'community-event',
			fields: {
				scale: { kind: 'choice', options: ['war', 'incident'] },
				belligerents: { kind: 'records', fields: { side: { kind: 'text', required: true }, alliances: { kind: 'links', to: 'alliance' }, joined: { kind: 'date' } } }
			},
			...conflict
		},
		'types/Conflict.md'
	),
	define({ defines: 'siege', extends: 'conflict' }, 'types/Siege.md')
];

describe('a type that extends another', () => {
	it('has the fields of every type above it, with its own after them', () => {
		const { types, problems } = readPageTypes(wikiplace());
		expect(problems).toEqual([]);
		expect(types.get('siege')!.fields.map(({ name, section }) => [name, section])).toEqual([
			['starts', undefined],
			['kind', undefined],
			['outcome', 'Result'],
			['scale', undefined],
			['belligerents', undefined]
		]);
		expect(types.get('siege')!.label).toBe('Siege');
	});

	it('counts its pages as each type above it, and never the other way', () => {
		const { types } = readPageTypes(wikiplace());
		const counts = (type: string) => [...types.keys()].filter((name) => isPageOfType({ path: 'x.md', properties: { type } }, name, types));
		expect(counts('siege')).toEqual(['community-event', 'conflict', 'siege']);
		expect(counts('community-event')).toEqual(['community-event']);
		expect(counts('nothing')).toEqual([]);
	});

	it('narrows a choice in place, and keeps the rest of the definition', () => {
		const { types, problems } = readPageTypes(wikiplace({ fields: { kind: { options: ['raid'] } } }));
		expect(problems).toEqual([]);
		const kind = types.get('siege')!.fields[1]!;
		expect(kind).toMatchObject({ name: 'kind', label: 'Kind of event', category: '{value} events' });
		expect(kind.settings).toEqual({ options: new Map([['raid', 'red']]) });
		expect(readFields(types.get('community-event')!, { kind: 'trend' })[0]!.result.ok).toBe(true);
		expect(readFields(types.get('siege')!, { kind: 'trend' })[0]!.result.ok).toBe(false);
	});

	it("adds to a record's fields", () => {
		const { types } = readPageTypes([
			...wikiplace(),
			define({ defines: 'war', extends: 'siege', fields: { belligerents: { fields: { leaders: { kind: 'links' } } } } }, 'types/War.md')
		]);
		const [belligerents] = readFields(types.get('war')!, { belligerents: [{ leaders: '[[Mia]]', side: 'North' }] });
		expect(withRecords([belligerents!]).map(({ name, result }) => [name, result.ok])).toEqual([['belligerents', true], ['side', true], ['leaders', true]]);
	});

	it.each([
		['widens a choice', { fields: { kind: { options: ['raid', 'siege'] } } }, 'kind', /adds the options siege/, ['raid']],
		['has none of its options', { fields: { kind: { options: ['siege'] } } }, 'kind', /adds the options siege/, ['trend', 'raid', 'other']],
		['changes a kind', { fields: { kind: { kind: 'text', label: 'Sort' } } }, 'kind', /is of the kind choice in the parent type/, ['trend', 'raid', 'other']],
		['miscolours an option', { fields: { kind: { options: { raid: 'pink' } } } }, 'kind', /colour "pink".*parent type's settings are used/, ['trend', 'raid', 'other']],
		['extends a type nobody defined', { extends: 'event' }, undefined, /extends the page type "event", which no page/, undefined],
		['extends two types', { extends: ['community-event', 'war'] }, undefined, /`extends` must name one page type/, undefined]
	])('loses only the mistake when it %s', (_, conflict, field, message, options) => {
		const { types, problems } = readPageTypes(wikiplace(conflict));
		expect(problems).toEqual([{ path: 'types/Conflict.md', field, message: expect.stringMatching(message) }]);
		const kind = types.get('conflict')!.fields.find(({ name }) => name === 'kind');
		expect(kind && [...(kind.settings as { options: Map<string, string> }).options.keys()]).toEqual(options);
	});

	it("can't extend a password-protected type", () => {
		const [event, ...rest] = wikiplace();
		const { problems } = readPageTypes([{ ...event!, properties: { ...event!.properties, password_group: 'staff' } }, ...rest]);
		expect(problems).toEqual([{ path: 'types/Conflict.md', message: expect.stringContaining('extends the page type "community-event"') }]);
	});

	it('names the types in a circle once, and still answers', () => {
		const circle = (name: string, parent: string) => define({ defines: name, extends: parent, fields: { [name]: { kind: 'text' } } }, `types/${name}.md`);
		const { types, problems } = readPageTypes([circle('raid', 'war'), circle('war', 'siege'), circle('siege', 'war'), circle('self', 'self')]);
		expect(problems.map(({ path, message }) => [path, message])).toEqual([
			['types/siege.md', 'makes page types extend each other in a circle: war → siege → war; it extends nothing until that is put right'],
			['types/self.md', 'makes page types extend each other in a circle: self → self; it extends nothing until that is put right']
		]);
		expect([...types.keys()].sort()).toEqual(['raid', 'self', 'siege', 'war']);
	});
});

describe('records', () => {
	const { types } = readPageTypes(wikiplace());
	const conflict = types.get('conflict')!;
	const problems = (belligerents: unknown) => pageProblems({ path: 'War.md', properties: { belligerents } }, conflict).map(({ field, message }) => `${field} ${message}`);

	it('reads each field with its own kind, and skips entries left blank', () => {
		const [value] = readFields(conflict, { belligerents: [{ alliances: ['[[Osu]]'], side: 'North', joined: new Date('2026-08-01') }, { side: '', alliances: null }] });
		const records = value!.definition!.kind.records!((value!.result as { value: unknown }).value);
		expect(records.map(({ values }) => values.map(({ label, result }) => [label, result]))).toEqual([
			[
				['Side', { ok: true, value: 'North' }],
				['Alliances', { ok: true, value: [{ raw: '[[Osu]]', target: 'Osu', label: undefined }] }],
				['Joined', { ok: true, value: '2026-08-01' }]
			]
		]);
		expect(readFields(conflict, { belligerents: [{ side: '' }] })).toEqual([]);
	});

	it('names the entry and field of a mistake, and keeps the rest', () => {
		expect(problems([{ side: 'North' }, { side: 'South', joined: 'spring', constructor: 'x' }, { joined: '2026-08-01' }])).toEqual([
			'belligerents has a mistake in entry 2: "joined" expected a date such as 2026-08-01, got "spring"',
			'belligerents has a mistake in entry 2: "constructor" isn\'t a field of these records',
			'belligerents has a mistake in entry 3: "side" is required, but left blank'
		]);
		expect(problems('North')).toEqual(['belligerents expected a list of records, each with its own fields, got "North"']);
	});

	it('loses only the entry that is no record, and counts blank ones in its position', () => {
		const belligerents = [null, { side: 'North', alliances: '[[Osu]]' }, 'South'];
		expect(problems(belligerents)).toEqual(['belligerents has a mistake in entry 3: expected a record with its own fields, got "South"']);
		expect(withRecords(readFields(conflict, { belligerents })).map(({ name, result, text }) => [name, result.ok, text]).slice(1)).toEqual([
			['side', true, 'North'],
			['alliances', true, '[[Osu]]'],
			['', false, 'South']
		]);
	});

	it('names the field of a mistake in their definition, and holds no records of their own', () => {
		const fields: Record<string, unknown> = { by: { kind: 'lnik' }, title: { kind: 'text' } };
		fields.more = { kind: 'records', fields };
		const { types, problems } = readPageTypes([define({ fields: { restorations: { kind: 'records', fields }, empty: { kind: 'records' } } })]);
		expect(problems.map(({ field, message }) => `${field} ${message}`)).toEqual([
			expect.stringMatching(/^restorations has a mistake in its field "by", which has the unknown kind "lnik"/),
			expect.stringMatching(/^restorations has a mistake in its field "more", which has the unknown kind "records"/),
			expect.stringMatching(/^empty records need `fields`/)
		]);
		expect(readFields(types.get('artwork')!, { restorations: { title: 'First' } })[0]!.result.ok).toBe(true);
	});
});

describe('required fields', () => {
	const { types, problems } = readPageTypes([define({ fields: { image: { kind: 'media', required: true }, size: { kind: 'text', required: 'yes' } } })]);
	const blank = (properties: Record<string, unknown>) => pageProblems({ path: 'Tide.md', properties }, types.get('artwork')!);

	it('warns about each one a page leaves blank', () => {
		expect(blank({})).toEqual([{ path: 'Tide.md', field: 'image', message: 'is required, but left blank' }]);
		expect(blank({ image: ' ' })).toHaveLength(1);
		expect(blank({ image: 'tide.png' })).toEqual([]);
		expect(problems).toEqual([{ path: 'types/Artwork.md', field: 'size', message: expect.stringContaining('`required`') }]);
	});
});

describe('categories', () => {
	const { types, problems } = readPageTypes([
		define({
			fields: {
				status: { kind: 'choice', options: ['griefed', 'lost'], category: '{value} artworks' },
				alliances: { kind: 'links', category: 'Artworks of {value}' },
				restorations: { kind: 'records', category: 'Restored artworks', fields: { by: { kind: 'link', category: 'Restored by {value}' } } },
				sides: { kind: 'records', category: '{value} sides', fields: { side: { kind: 'text' } } },
				motto: { kind: 'text', category: 7 }
			}
		})
	]);
	const categories = (properties: Record<string, unknown>) => pageCategories(types.get('artwork')!, properties);

	it("takes the value's place in the pattern, once for each page a field links to", () => {
		expect(categories({ status: 'griefed' })).toEqual(['Griefed artworks']);
		expect(categories({ alliances: ['[[groups/Osu|the circle]]', '[[AC$&DC]]'] })).toEqual(['Artworks of Osu', 'Artworks of AC$&DC']);
		expect(categories({ restorations: [{ by: '[[Osu]]' }, { by: '[[Osu]]' }] })).toEqual(['Restored artworks', 'Restored by Osu']);
	});

	it('files nothing under a value left blank or that its kind refuses', () => {
		expect(categories({ status: 'gone', alliances: [] })).toEqual([]);
		expect(categories({ restorations: ['twice', 7] })).toEqual([]);
		expect(categories({ restorations: ['twice', { by: '[[Osu]]' }] })).toEqual(['Restored artworks', 'Restored by Osu']);
	});

	it('reports a pattern it cannot use', () => {
		expect(problems.map(({ field, message }) => `${field} ${message}`)).toEqual([
			expect.stringMatching(/^sides can't use \{value\} in its `category`/),
			expect.stringMatching(/^motto needs a `category` in quotes/)
		]);
	});
});
