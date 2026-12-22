/** Typed pages, page types and one-off infoboxes as readers see them, through the composed wiki layout. */
import { createVaultView, type Index, type IndexEntry, type RegisteredFieldKind, type ResolvedSiteConfig } from '@svartz/core';
import { composeThemes } from '@svartz/theme-minimal/runtime';
import type { ThemePageProps } from '@svartz/ui';
import { createRawSnippet, type Component } from 'svelte';
import PageLists from './components/PageLists.svelte';
import type { ArticleList } from './wiki.js';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it } from 'vitest';
import { extensions } from './runtime.js';

const entry = (path: string, title: string, properties: Record<string, unknown>, links: IndexEntry['links'] = []): IndexEntry => {
	const slug = path.replace(/\.md$/, '').toLowerCase();
	return {
		slug,
		href: `/${slug}/`,
		path,
		properties,
		page: { toc: false, comments: false },
		title,
		tags: [],
		aliases: [],
		content: '',
		links,
		toc: [],
		wordCount: 3,
		readingTimeMinutes: 1
	};
};

const TYPE = entry('types/Artwork.md', 'Artwork', {
	defines: 'artwork',
	fields: {
		image: { kind: 'media' },
		status: { kind: 'choice', options: { maintained: 'green', griefed: 'red' } },
		artists: { kind: 'links', to: 'painter' },
		ink: { kind: 'colour', label: 'Main colour' },
		pixels: { kind: 'number' },
		started: { kind: 'date', section: 'History' },
		source: { kind: 'url', section: 'History' }
	}
});

function show(
	shown: IndexEntry,
	{ type = TYPE, metadataFields, assets = [], tags = [], others = [], fieldKinds }: { type?: IndexEntry; metadataFields?: string[]; assets?: Index['assets']; tags?: Index['tags']; others?: IndexEntry[]; fieldKinds?: RegisteredFieldKind[] } = {}
) {
	const entries = [type, ...(shown === type ? [] : [shown]), ...others];
	const hrefs = entries.map(({ href }) => href);
	const index: Index = {
		version: '1.0.0',
		entries,
		graph: {},
		backlinks: { [shown.slug]: others.filter(({ links }) => links.some(({ href }) => href === shown.href)).map(({ slug }) => slug) },
		search: [],
		tags,
		folders: [],
		routes: { mountPath: '', notes: hrefs, redirects: {}, tags: [], folders: [], feed: [], theme: [], all: hrefs },
		assets,
		metadataFields
	};
	const theme = composeThemes(extensions, {});
	const SiteLayout = (theme.layouts.notePage as { default: Component<ThemePageProps> }).default;
	render(SiteLayout, {
		vault: createVaultView(index, 'wiki', '', fieldKinds),
		entry: shown,
		site: { title: 'Wikiplace' } as ResolvedSiteConfig,
		match: { route: { id: 'note', pattern: '/:slug' }, pathname: shown.href, params: { slug: shown.slug } },
		theme,
		children: createRawSnippet(() => ({ render: () => '<p>Body.</p>' }))
	});
}

/** The infobox's headings, terms and values in reading order. */
const lines = () => [...document.querySelectorAll('.infobox :is(.infobox-section, dt, dd)')].map((element) => element.textContent!.trim());

it("renders a typed page's infobox with the type's labels, order and sections", async () => {
	show(
		entry(
			'art/Tide.md',
			'Tide',
			{
				type: 'artwork',
				started: new Date('2026-08-01'),
				source: 'https://wplace.live/tide/',
				pixels: 40000,
				ink: '#ed1c24',
				artists: ['[[Mia|the painter]]', '[[Nobody]]'],
				status: 'griefed',
				image: 'https://i.example/tide.png'
			},
			[{ raw: '[[Mia|the painter]]', href: '/users/mia/', label: 'the painter' }]
		)
	);
	const infobox = page.getByRole('complementary', { name: 'Summary of Tide' });
	await expect.element(infobox).toBeVisible();
	expect(lines()).toEqual([
		...['Status', 'griefed', 'Artists', 'the painter, Nobody', 'Main colour', '#ed1c24', 'Pixels', '40,000'],
		...['History', 'Started', 'Aug 1, 2026', 'Source', 'wplace.live/tide']
	]);
	await expect.element(infobox.getByRole('img', { name: 'Tide' })).toHaveAttribute('src', 'https://i.example/tide.png');
	await expect.element(infobox.getByRole('link', { name: 'the painter' })).toHaveAttribute('href', '/users/mia/');
	expect(document.querySelector('.infobox .sv-badge')?.textContent).toBe('griefed');
	expect(document.querySelector<HTMLElement>('.infobox .swatch')?.style.backgroundColor).toBe('rgb(237, 28, 36)');
});

it.each([{ type: 'artwork', status: 'griefed' }, { infobox: { rows: { Height: 9 } } }, { hatnote: 'For the sea, see Sea.' }])('leads with a description only when somebody wrote it, on a page with %o', async (properties) => {
	const lead = () => page.getByText('A tide of red.', { exact: true });
	show({ ...entry('art/Tide.md', 'Tide', { ...properties, description: 'A tide of red.' }), description: 'A tide of red.' });
	await expect.element(lead()).toBeVisible();
	// The build made this one from the first paragraph, which follows anyway.
	document.body.replaceChildren();
	show({ ...entry('art/Tide.md', 'Tide', { ...properties, subtitle: 'A tide of red.' }), description: 'A tide of red.', isDescriptionGenerated: true });
	await expect.element(page.getByText('Body.')).toBeVisible();
	expect(document.querySelector('.summary')).toBeNull();
});

it('shows invalid values and unknown fields as plain text, and prefers the type over a nested infobox', async () => {
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', status: 'gone', source: 'javascript:alert(1)', motto: '[[Mia]]', infobox: { rows: { Height: 9 } } }));
	await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
	expect(lines()).toEqual(['Status', 'gone', 'History', 'Source', 'javascript:alert(1)', 'Other', 'Motto', '[[Mia]]']);
	expect(document.querySelector('.infobox :is(a, .sv-badge)')).toBeNull();
});

it('shows uploaded images in media fields, in the lead and in a row, each in the space it takes, and any other upload as text', async () => {
	const name = (digit: string, extension: string) => `${digit.repeat(64)}.${extension}`;
	const type = entry('types/Artwork.md', 'Artwork', {
		defines: 'artwork',
		fields: { image: { kind: 'media' }, detail: { kind: 'media', section: 'Gallery' }, making: { kind: 'media', section: 'Gallery' } }
	});
	const making = `media:${name('c', 'mp4')}`;
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', image: `media:${name('a', 'png')}#640x480`, detail: `media:${name('b', 'webp')}#300x500`, making }), { type });
	const infobox = page.getByRole('complementary', { name: 'Summary of Tide' });
	await expect.element(infobox.getByRole('img', { name: 'Tide', exact: true })).toHaveAttribute('src', `/_svartz/media/${name('a', 'png')}/`);
	await expect.element(infobox.getByRole('img', { name: 'Tide: Detail' })).toHaveAttribute('src', `/_svartz/media/${name('b', 'webp')}/`);
	expect(lines()).toEqual(['Gallery', 'Detail', '', 'Making', making]);
	expect([...document.querySelectorAll('.infobox img')].map((image) => [image.getAttribute('width'), image.getAttribute('height')])).toEqual([['640', '480'], ['300', '500']]);
});

it("shows an image that isn't a URL as text", async () => {
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', image: 'https:/' }));
	await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
	expect(lines()).toEqual(['Image', 'https:/']);
});

it('shows an image that has a section once, in its row', async () => {
	const type = entry('types/Artwork.md', 'Artwork', { defines: 'artwork', fields: { image: { kind: 'media', section: 'Gallery' } } });
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', image: 'https://i.example/tide.png' }), { type });
	await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
	expect([...document.querySelectorAll('.infobox img')].map((image) => image.closest('dd') !== null)).toEqual([true]);
});

it('shows a published image named by its encoded path from the vault root', async () => {
	const assets = [{ path: 'assets/Map #2.png', sourcePath: 'assets/Map #2.png' }];
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', image: 'assets/Map%20%232.png' }), { assets });
	await expect
		.element(page.getByRole('complementary', { name: 'Summary of Tide' }).getByRole('img', { name: 'Tide' }))
		.toHaveAttribute('src', '/assets/Map%20%232.png');
});

it("keeps a vault's renamed metadata out of the infobox", async () => {
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', pixels: 9, labels: ['items'] }), { metadataFields: ['labels'] });
	await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
	expect(lines()).toEqual(['Pixels', '9']);
});

it('still renders a nested infobox on a page without a type', async () => {
	show(entry('places/Vessa.md', 'Vessa', { infobox: { rows: { Home: '[[Artwork]], north' }, sections: [{ heading: 'Size', rows: { Height: 9 } }] } }));
	const infobox = page.getByRole('complementary', { name: 'Summary of Vessa' });
	await expect.element(infobox.getByRole('link', { name: 'Artwork' })).toHaveAttribute('href', '/types/artwork/');
	expect(lines()).toEqual(['Home', 'Artwork, north', 'Size', 'Height', '9']);
});

it("lists a page type's fields below its documentation", async () => {
	show(TYPE);
	await expect.element(page.getByText('Body.')).toBeVisible();
	const rows = [...document.querySelectorAll('table tr')].map((row) => [...row.children].map((cell) => cell.textContent!.trim()));
	expect(rows).toEqual([
		['Field', 'Frontmatter', 'Value'],
		['Page type', 'type', 'artwork'],
		['Image', 'image', 'The web address of an image'],
		['Status', 'status', 'One of: maintained, griefed'],
		['Artists', 'artists', 'Links to: painter'],
		['Main colour', 'ink', 'A hex colour in quotes, such as "#ed1c24"'],
		['Pixels', 'pixels', 'A number'],
		['History'],
		['Started', 'started', 'A date, such as 2026-08-01'],
		['Source', 'source', 'A web address']
	]);
});

const RECORDS = entry('types/Artwork.md', 'Artwork', {
	defines: 'artwork',
	fields: {
		status: { kind: 'text', required: true },
		restorations: { kind: 'records', section: 'History', fields: { date: { kind: 'date', required: true }, by: { kind: 'link' }, state: { kind: 'choice', options: ['whole', 'partial'] } } }
	}
});

it('groups records, each field shown by its own kind', async () => {
	const restorations = [
		{ date: new Date('2026-08-01'), by: '[[Osu]]', state: 'whole' },
		{ by: 'Osu', date: '2026-09-02' },
		'twice in 2027'
	];
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', restorations }, [{ raw: '[[Osu]]', href: '/alliances/osu/' }]), { type: RECORDS });
	const infobox = page.getByRole('complementary', { name: 'Summary of Tide' });
	await expect.element(infobox.getByRole('link', { name: 'Osu' })).toHaveAttribute('href', '/alliances/osu/');
	const groups = [...document.querySelectorAll('.infobox li')].map((item) => [...item.querySelectorAll('dt, dd')].map((element) => element.textContent!.trim()));
	expect(groups).toEqual([
		['Date', 'Aug 1, 2026', 'By', 'Osu', 'State', 'whole'],
		['Date', 'Sep 2, 2026', 'By', 'Osu'],
		[]
	]);
	expect(document.querySelector('.infobox li:last-child')?.textContent?.trim()).toBe('twice in 2027');
	expect(document.querySelector('.infobox li .sv-badge')?.textContent).toBe('whole');
	expect(document.querySelectorAll('.infobox a')).toHaveLength(1);
});

it('says on a type\'s own page which fields are required, what its records hold, and what it extends', async () => {
	const mural = entry('types/Mural.md', 'Mural', { defines: 'mural', extends: 'artwork', fields: { wall: { kind: 'text' } } });
	show(mural, { type: RECORDS });
	await expect.element(page.getByText('This page type extends').getByRole('link', { name: 'Artwork' })).toHaveAttribute('href', '/types/artwork/');
	const rows = [...document.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent!.trim()));
	expect(rows).toEqual([
		['Page type', 'type', 'mural'],
		['Status', 'status', 'Required. Text'],
		['Wall', 'wall', 'Text'],
		['History'],
		['Restorations', 'restorations', 'A list of records, each with:'],
		['Date', 'date', 'Required. A date, such as 2026-08-01'],
		['By', 'by', 'A link to a page'],
		['State', 'state', 'One of: whole, partial']
	]);
});

it('links the categories that have a page, and shows one only protected pages are in as text', async () => {
	const unlocked = { ...entry('art/Tide.md', 'Tide', { type: 'artwork' }), tags: ['griefed-artworks', 'staff-artworks'] };
	show(unlocked, { tags: [{ slug: 'griefed-artworks', title: 'Griefed artworks', noteCount: 2, href: '/tags/griefed-artworks/' }] });
	await expect.element(page.getByRole('link', { name: 'Griefed artworks' })).toHaveAttribute('href', '/tags/griefed-artworks/');
	expect([...document.querySelectorAll('.categories li')].map((item) => [item.textContent!.trim(), item.querySelector('a') !== null])).toEqual([
		['Griefed artworks', true],
		['staff-artworks', false]
	]);
});

/** Pages of the type that link to Tide, whose own `navboxes` lists them. */
const remakes = (count: number) =>
	Array.from({ length: count }, (_, index) =>
		entry(`art/Remake ${index}.md`, `Remake ${index}`, { type: 'artwork', artists: ['[[Tide]]'], status: index % 2 ? 'griefed' : undefined }, [{ raw: '[[Tide]]', href: '/art/tide/' }])
	);
const tide = (over = {}) => entry('art/Tide.md', 'Tide', { navboxes: [{ title: 'Remakes', from: 'artwork', via: 'artists', groupBy: 'status', ...over }] });

it("lists the pages that link here at the article's foot, in groups that close by keyboard", async () => {
	const essay = entry('Essay.md', 'Essay', {}, [{ raw: '[[Tide]]', href: '/art/tide/' }]);
	show(tide(), { others: [...remakes(3), essay] });
	const link = page.getByRole('link', { name: 'Remake 1' });
	await expect.element(link).toHaveAttribute('href', '/art/remake 1/');
	expect([...document.querySelectorAll('.lists :is(h2, h3, a)')].map((element) => element.textContent)).toEqual(['Remakes', 'Griefed', 'Remake 1', 'Status not set', 'Remake 0', 'Remake 2']);
	// What a list shows isn't repeated below it.
	expect([...document.querySelectorAll('.links-here a')].map((element) => element.textContent)).toEqual(['Essay']);
	document.querySelector<HTMLElement>('.lists summary')!.focus();
	await userEvent.keyboard('{Enter}');
	await expect.poll(() => document.querySelector<HTMLDetailsElement>('.lists details')!.open).toBe(false);
	await userEvent.keyboard('{Enter}{Tab}{Tab}');
	expect(document.activeElement?.textContent).toBe('Remake 1');
});

it('starts a long list closed, down to its groups', async () => {
	show(tide(), { others: remakes(51) });
	await expect.element(page.getByText('51 pages')).toBeVisible();
	expect([...document.querySelectorAll<HTMLDetailsElement>('.lists details')].map(({ open }) => open)).toEqual([false, false, false]);
	document.querySelector<HTMLElement>('.lists summary')!.focus();
	await userEvent.keyboard('{Enter}{Tab}{Tab}');
	expect(document.activeElement?.textContent?.trim()).toMatch(/^Status not set/);
});

it('shows nothing for an empty list', async () => {
	show(tide(), { others: [] });
	await expect.element(page.getByText('Body.')).toBeVisible();
	expect(document.querySelector('.lists')).toBeNull();
});

it('opens and closes a list for one page at a time', async () => {
	const lists: ArticleList[] = [{ title: 'Remakes', count: 1, groups: [{ pages: remakes(1) }] }];
	const { rerender } = await render(PageLists, { lists, current: '/a/' });
	const details = () => document.querySelector<HTMLDetailsElement>('.lists details')!;
	details().open = false;
	await rerender({ lists, current: '/b/' });
	expect(details().open).toBe(true);
});

describe("a plugin's kind", () => {
	const type = entry('types/Artwork.md', 'Artwork', { defines: 'artwork', fields: { where: { kind: 'spot' }, pixels: { kind: 'number' }, started: { kind: 'date' }, ended: { kind: 'dates' }, status: { kind: 'choice' }, medium: { kind: 'text' } } });
	const tide = entry('art/Tide.md', 'Tide', { type: 'artwork', where: ' North ', pixels: 'many', started: '2026-08-01', ended: 'never', status: 'lost', medium: 'Ink', motto: '<b>Mine</b>' });

	it('shows through its component, which gets only what kinds have read', async () => {
		let received: Record<string, unknown> = {};
		const Spot = (anchor: Comment, props: Record<string, unknown>) => {
			received = { ...props };
			anchor.before('A map');
		};
		const spot = { name: 'spot', describe: () => 'A spot', parse: (raw: unknown) => ({ ok: true, value: String(raw).trim() }) };
		show(tide, { type, fieldKinds: [{ plugin: 'atlas', kind: spot, component: Spot }] });
		await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
		expect(lines().slice(0, 2)).toEqual(['Where', 'A map']);
		expect(received).toEqual({
			value: 'North',
			settings: undefined,
			label: 'Where',
			title: 'Tide',
			fields: new Map([['where', 'North'], ['started', '2026-08-01'], ['medium', 'Ink']])
		});
	});

	it("gets a record's own values inside a record", async () => {
		const received: ReadonlyMap<string, unknown>[] = [];
		const Spot = (anchor: Comment, { fields }: { fields: ReadonlyMap<string, unknown> }) => {
			received.push(fields);
			anchor.before('A map');
		};
		const spot = { name: 'spot', describe: () => 'A spot', parse: (raw: unknown) => ({ ok: true, value: raw }) };
		const moves = { kind: 'records', fields: { to: { kind: 'spot' }, on: { kind: 'date' } } };
		const moved = entry('types/Artwork.md', 'Artwork', { defines: 'artwork', fields: { on: { kind: 'date' }, moves } });
		const page1 = entry('art/Tide.md', 'Tide', { type: 'artwork', on: '2026-08-01', moves: [{ to: 'North', on: '2026-09-02' }, { to: 'South' }] });
		show(page1, { type: moved, fieldKinds: [{ plugin: 'atlas', kind: spot, component: Spot }] });
		await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
		expect([...document.querySelectorAll('.infobox li dd:first-of-type')].map((value) => value.textContent)).toEqual(['A map', 'A map']);
		expect(received).toEqual([new Map([['to', 'North'], ['on', '2026-09-02']]), new Map([['to', 'South']])]);
	});

	it('shows its text on a site without the plugin', async () => {
		show(tide, { type });
		await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
		expect(lines().slice(0, 2)).toEqual(['Where', 'North']);
	});
});
