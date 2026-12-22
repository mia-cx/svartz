/** Lists from the plan for Wikiplace: https://github.com/wikiplace/wikiplace.live/blob/main/docs/page-types.md */
import { expect, it, describe } from 'vitest';
import { fillList, listProblems, pageLists, readPageTypes, type ListedPage } from './index.js';

const links = (to: string) => ({ kind: 'links', to });
const TYPES: Record<string, Record<string, unknown>> = {
	community: {
		fields: { platform: { kind: 'text' } },
		navboxes: [
			{ title: 'Artworks', from: 'artwork', via: 'community' },
			{ title: 'Community events', from: 'community-event', via: 'participants' }
		]
	},
	coalition: {
		extends: 'community',
		navboxes: [
			{ title: 'Member alliances', from: 'alliance', via: 'coalitions' },
			{ title: 'Conflicts', from: 'conflict', via: 'belligerents' },
			{ title: 'Artworks', from: 'artwork', via: 'community', groupBy: 'status' }
		]
	},
	alliance: { fields: { coalitions: links('coalition'), members: { kind: 'number' } } },
	artwork: {
		fields: {
			status: { kind: 'choice', options: ['in progress', 'maintained', 'griefed'] },
			community: { kind: 'link' },
			event: { kind: 'link' },
			pixels: { kind: 'number' }
		}
	},
	'community-event': { fields: { participants: links('community'), starts: { kind: 'date' } } },
	conflict: { extends: 'community-event', fields: { belligerents: { kind: 'records', fields: { side: { kind: 'text' }, communities: links('community') } } } },
	cosmetic: { fields: { kind: { kind: 'choice', options: ['frame', 'badge'] } } },
	colour: { fields: { index: { kind: 'number' } } }
};

const definitions = (over: Record<string, Record<string, unknown>> = {}) =>
	Object.entries({ ...TYPES, ...over }).map(([name, properties]) => ({ path: `types/${name}.md`, properties: { defines: name, ...properties } }));

const slugOf = (title: string) => title.toLowerCase().replaceAll(' ', '-');

/** A page as the index has it: `[[Name]]` leads to `/name/`. */
function entry(title: string, properties: Record<string, unknown>): ListedPage {
	const raws = [...new Set(JSON.stringify(properties).match(/\[\[[^\]]+\]\]/g) ?? [])];
	return { title, path: `${title}.md`, href: `/${slugOf(title)}/`, properties, links: raws.map((raw) => ({ raw, href: `/${slugOf(raw.replace(/^\[\[|(?:\|.*)?\]\]$/g, ''))}/` })) };
}

/** Each list of the page `shown` as its title and groups, over `pages`. */
function lists(shown: ListedPage, pages: ListedPage[], over?: Record<string, Record<string, unknown>>) {
	const { types } = readPageTypes(definitions(over));
	return pageLists(shown, types).map((list) => [list.title, fillList(list, pages, { href: shown.href, types, titleAt: (href) => pages.find((page) => page.href === href)?.title }).map(({ heading, pages }) => [heading, pages.map(({ title }) => title)])]);
}

const problems = (navboxes: unknown) => {
	const { types } = readPageTypes(definitions());
	return listProblems({ path: 'Tide.md', properties: { navboxes } }, types).map(({ message }) => message);
};

describe('the pages of a list', () => {
	it('link to the page through the field, in records too, and count as the type they extend', () => {
		const pages = [
			entry('Osu', { type: 'alliance', coalitions: ['[[Pact]]'] }),
			entry('Rivals', { type: 'alliance', coalitions: ['[[Other]]'] }),
			entry('North war', { type: 'conflict', belligerents: [{ side: 'North', communities: ['[[Other]]'] }, { side: 'South', communities: ['[[Pact]]'] }], participants: ['[[Pact]]'] }),
			entry('Pixel day', { type: 'community-event', participants: ['[[Pact]]'] }),
			// It links to the page, but through a field the list doesn't name.
			entry('Mural', { type: 'artwork', event: '[[Pact]]' })
		];
		expect(lists(entry('Pact', { type: 'coalition' }), pages)).toEqual([
			['Artworks', []],
			['Community events', [[undefined, ['North war', 'Pixel day']]]],
			['Member alliances', [[undefined, ['Osu']]]],
			['Conflicts', [[undefined, ['North war']]]]
		]);
	});

	it('are every page of the type without `via`', () => {
		const pages = [entry('White', { type: 'colour', index: 10 }), entry('Black', { type: 'colour', index: 9 }), entry('Clear', { type: 'colour' }), entry('Osu', { type: 'alliance' })];
		expect(lists(entry('Palette', { navboxes: [{ title: 'Colours', from: 'colour', sortBy: 'index' }] }), pages)).toEqual([['Colours', [[undefined, ['Black', 'White', 'Clear']]]]]);
	});

	it('hold a value when the list asks for one', () => {
		const pages = [entry('Gilded', { type: 'cosmetic', kind: 'frame' }), entry('Star', { type: 'cosmetic', kind: 'badge' }), entry('Odd', { type: 'cosmetic', kind: 'sticker' }), entry('Bare', { type: 'cosmetic' })];
		const shown = (kind: unknown) => entry('Frames', { navboxes: [{ title: 'Frames', from: 'cosmetic', where: { kind } }] });
		expect(lists(shown('frame'), pages)).toEqual([['Frames', [[undefined, ['Gilded']]]]]);
		expect(lists(shown(['badge', 'frame']), pages)).toEqual([['Frames', [[undefined, ['Gilded', 'Star']]]]]);
	});

	it('are filtered by what their own type allows, when types that extend the listed one define the field apart', () => {
		const sized = (options: string[], over = {}) => ({ extends: 'cosmetic', fields: { size: { kind: 'choice', options }, ...over } });
		const over = { lantern: sized(['small', '1']), whistle: sized(['big']), rope: { extends: 'cosmetic', fields: { size: { kind: 'number' } } } };
		const pages = [
			entry('Lamp', { type: 'lantern', size: 'small' }),
			entry('Horn', { type: 'whistle', size: 'big' }),
			// Not a size a whistle can have, although a lantern can.
			entry('Pipe', { type: 'whistle', size: 'small' }),
			entry('Cord', { type: 'rope', size: 1 })
		];
		const shown = (size: unknown) => lists(entry('Sizes', { navboxes: [{ title: 'Sizes', from: 'cosmetic', where: { size } }] }), pages, over);
		expect(shown('big')).toEqual([['Sizes', [[undefined, ['Horn']]]]]);
		expect(shown(['big', 'small'])).toEqual([['Sizes', [[undefined, ['Horn', 'Lamp']]]]]);
		expect(shown('1.0')).toEqual([['Sizes', [[undefined, ['Cord']]]]]);
		expect(shown('huge')).toEqual([]);
	});

	it('are filtered by the types that give the field a plain value, when another holds a link in it', () => {
		const over = {
			frame: { extends: 'cosmetic', fields: { style: { kind: 'choice', options: ['gilded', 'plain'] } } },
			badge: { extends: 'cosmetic', fields: { style: { kind: 'link' } } }
		};
		const pages = [entry('Crown', { type: 'frame', style: 'gilded' }), entry('Star', { type: 'badge', style: '[[gilded]]' })];
		const navboxes = [{ title: 'Gilded', from: 'cosmetic', where: { style: 'gilded' } }];
		expect(lists(entry('Gold', { navboxes }), pages, over)).toEqual([['Gilded', [[undefined, ['Crown']]]]]);
		expect(listProblems({ path: 'Gold.md', properties: { navboxes } }, readPageTypes(definitions(over)).types)).toEqual([]);
	});

	it('are read through the parent type, past those of a type that leaves the field out', () => {
		// A conflict here names its sides in `belligerents` alone, and has no start.
		const over = { conflict: { ...TYPES.conflict, fields: { ...(TYPES.conflict!.fields as object), participants: false, starts: false } } };
		const pages = [
			entry('Pixel day', { type: 'community-event', participants: ['[[Pact]]'], starts: '2026-02-01' }),
			entry('Tide day', { type: 'community-event', participants: ['[[Pact]]'], starts: '2026-01-01' }),
			// The page still fills in what its type left out, which no longer counts as a link.
			entry('North war', { type: 'conflict', participants: ['[[Pact]]'], starts: '2026-01-15' }),
			entry('South war', { type: 'conflict', belligerents: [{ communities: ['[[Pact]]'] }], starts: '2026-01-10' })
		];
		const events = (via: unknown) => [{ title: 'Events', from: 'community-event', via, sortBy: 'starts' }];
		const shown = (via: unknown) => lists(entry('Pact', { navboxes: events(via) }), pages, over);
		expect(shown('participants')).toEqual([['Events', [[undefined, ['Tide day', 'Pixel day']]]]]);
		// Found through a field of its own, it goes last: the list can't tell when it started.
		expect(shown(['participants', 'belligerents'])).toEqual([['Events', [[undefined, ['Tide day', 'Pixel day', 'South war']]]]]);

		const { types, problems } = readPageTypes(definitions(over));
		expect(problems).toEqual([]);
		const mistakes = (navboxes: unknown) => listProblems({ path: 'Pact.md', properties: { navboxes } }, types).map(({ message }) => message);
		expect(mistakes(events('participants'))).toEqual([]);
		expect(mistakes([{ title: 'Wars', from: 'conflict', via: 'participants' }])).toEqual([expect.stringMatching(/`via` names "participants", which isn't a field of "conflict"/)]);
	});

	it('appear once, however many of its links and fields lead to the page', () => {
		const navboxes = [{ title: 'Events', from: 'community-event', via: ['participants', 'belligerents'] }];
		const war = entry('North war', { type: 'conflict', participants: ['[[Osu]]', '[[Osu|them]]'], belligerents: [{ communities: '[[Osu]]' }] });
		expect(lists(entry('Osu', { navboxes }), [war])).toEqual([['Events', [[undefined, ['North war']]]]]);
	});
});

describe('order', () => {
	const release = (title: string, version?: number) => entry(title, { type: 'colour', index: version });
	const pages = [release('Second', 2), release('Blank'), release('Tied B', 10), release('Tied A', 10), release('First', 1)];
	const shown = (over: Record<string, unknown>) => entry('Releases', { navboxes: [{ title: 'Releases', from: 'colour', sortBy: 'index', ...over }] });

	it.each([
		['descending', ['Tied A', 'Tied B', 'Second', 'First', 'Blank']],
		['ascending', ['First', 'Second', 'Tied A', 'Tied B', 'Blank']]
	])('is %s, with blank values last and equal ones by title', (order, titles) => {
		expect(lists(shown({ order }), pages)).toEqual([['Releases', [[undefined, titles]]]]);
	});

	it('orders pages within their groups, not the groups', () => {
		const artwork = (title: string, status: string, pixels: number) => entry(title, { type: 'artwork', status, pixels });
		const all = entry('All', { navboxes: [{ title: 'Artworks', from: 'artwork', groupBy: 'status', sortBy: 'pixels', order: 'descending' }] });
		expect(lists(all, [artwork('Small', 'griefed', 1), artwork('Large', 'griefed', 9), artwork('New', 'in progress', 5)])).toEqual([
			['Artworks', [['In progress', ['New']], ['Griefed', ['Large', 'Small']]]]
		]);
	});
});

describe('groups', () => {
	it("follow the choice's options, with pages that lack one last", () => {
		const artwork = (title: string, status?: string) => entry(title, { type: 'artwork', community: '[[Pact]]', status });
		const pages = [artwork('Zebra', 'griefed'), artwork('Blank'), artwork('Tide', 'maintained'), artwork('Mural', 'in progress'), artwork('Odd', 'gone'), artwork('Arch', 'griefed')];
		expect(lists(entry('Pact', { type: 'coalition' }), pages)[0]).toEqual([
			'Artworks',
			[
				['In progress', ['Mural']],
				['Maintained', ['Tide']],
				['Griefed', ['Arch', 'Zebra']],
				['Status not set', ['Blank', 'Odd']]
			]
		]);
	});

	it('hold the pages that link to one page together, however they spell it', () => {
		const day = { ...entry('Pixel day', { type: 'community-event' }), title: 'The Pixel Day' };
		const pages = [entry('A', { type: 'artwork', event: '[[Pixel day|the day]]' }), entry('B', { type: 'artwork', event: '[[Pixel day]]' }), entry('C', { type: 'artwork', event: '[[Art week]]' }), day];
		const shown = entry('All', { navboxes: [{ title: 'Artworks', from: 'artwork', groupBy: 'event' }] });
		expect(lists(shown, pages)).toEqual([['Artworks', [['Art week', ['C']], ['The Pixel Day', ['A', 'B']]]]]);
	});
});

describe('the lists of a page', () => {
	it("are its type's, where a child's replaces its parent's of the same title in place, then its own", () => {
		const { types } = readPageTypes(definitions());
		const read = (properties: Record<string, unknown>) => pageLists({ path: 'x.md', properties }, types).map(({ title, groupBy }) => [title, groupBy?.name]);
		expect(read({ type: 'community' })).toEqual([['Artworks', undefined], ['Community events', undefined]]);
		expect(read({ type: 'coalition', navboxes: [{ title: 'Colours', from: 'colour' }, { title: 'Conflicts', from: 'conflict', groupBy: 'starts' }] })).toEqual([
			['Artworks', 'status'],
			['Community events', undefined],
			['Member alliances', undefined],
			['Conflicts', 'starts'],
			['Colours', undefined]
		]);
	});

	it("aren't on the page that defines the type", () => {
		const { types } = readPageTypes(definitions());
		expect(pageLists({ path: 'types/community.md', properties: { ...TYPES.community, defines: 'community' } }, types)).toEqual([]);
	});
});

describe('a mistake', () => {
	const list = (over: Record<string, unknown>) => [{ title: 'Artworks', from: 'artwork', via: 'community', ...over }];

	it.each([
		['navboxes that are no list', { title: 'Artworks' }, /^must be a list/],
		['an entry that is no map', ['artwork'], /^has a mistake in entry 1: must be a map/],
		['a missing title', list({ title: '' }), /^has a mistake in entry 1: needs a `title`/],
		['an unknown type', list({ from: 'art' }), /^has a mistake in "Artworks": `from` names the page type "art", which no page/],
		['a missing type', list({ from: null }), /`from` must name a page type/],
		['a field the type lacks', list({ via: 'comunity' }), /`via` names "comunity", which isn't a field of "artwork"/],
		['a misspelled key', [{ title: 'Artworks', from: 'artwork', wher: { status: 'griefed' } }], /^has a mistake in "Artworks": has the unknown key "wher"; the keys are title, from, via/],
		['a blank field', list({ via: null }), /`via` is blank; leave it out to list every page/],
		['a blank filter', list({ where: null }), /`where` is blank; leave it out to list every page/],
		['a filter of nothing', list({ where: {} }), /`where` is blank/],
		['a field without links', list({ via: 'pixels' }), /`via` names "pixels", which holds no links/],
		['a value no page can have', list({ where: { status: 'gone' } }), /`where` asks for a "status" that .* expected one of/],
		['a filter without a value', list({ where: { status: null } }), /`where` needs a value for "status"/],
		['a filter on links', list({ where: { event: '[[Pixel day]]' } }), /`where` names "event", which holds links/],
		['a filter that is no map', list({ where: 'griefed' }), /`where` must map/]
	])('drops the list: %s', (_, navboxes, message) => {
		expect(problems(navboxes)).toEqual([expect.stringMatching(message)]);
		expect(lists(entry('Pact', { navboxes }), [])).toEqual([]);
	});

	it.each([
		['groupBy', 'state', /`groupBy` names "state", which isn't a field of "artwork"; it is ignored/],
		['sortBy', 'state', /`sortBy` names "state"/],
		['groupBy', ['status'], /`groupBy` must name a field/],
		['order', 'descending', /`order` needs a `sortBy`; it is ignored/]
	])('keeps the list, less a bad %s', (key, value, message) => {
		expect(problems(list({ [key]: value }))).toEqual([expect.stringMatching(message)]);
		expect(lists(entry('Pact', { navboxes: list({ [key]: value }) }), [entry('Tide', { type: 'artwork', community: '[[Pact]]' })])).toEqual([['Artworks', [[undefined, ['Tide']]]]]);
	});

	it('keeps a list ascending when its order is neither', () => {
		expect(problems(list({ sortBy: 'pixels', order: 'newest' }))).toEqual([expect.stringMatching(/`order` must be ascending or descending, got "newest"; it is ignored/)]);
	});

	it("can't group by a field that holds several values", () => {
		expect(problems([{ title: 'Events', from: 'conflict', groupBy: 'participants', sortBy: 'belligerents' }])).toEqual([
			expect.stringMatching(/`groupBy` names "participants", which can hold several values; it is ignored/),
			expect.stringMatching(/`sortBy` names "belligerents", which can hold several values; it is ignored/)
		]);
	});

	it('takes a field only a type that extends it has', () => {
		expect(problems([{ title: 'Events', from: 'community-event', via: ['participants', 'belligerents'] }])).toEqual([]);
	});
});
