/** Typed pages, page types and one-off infoboxes as readers see them, through the composed wiki layout. */
import { createVaultView, type Index, type IndexEntry, type ResolvedSiteConfig } from '@svartz/core';
import { composeThemes } from '@svartz/theme-minimal/runtime';
import type { ThemePageProps } from '@svartz/ui';
import { createRawSnippet, type Component } from 'svelte';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { expect, it } from 'vitest';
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

function show(shown: IndexEntry, { type = TYPE, metadataFields, assets = [] }: { type?: IndexEntry; metadataFields?: string[]; assets?: Index['assets'] } = {}) {
	const entries = [type, ...(shown === type ? [] : [shown])];
	const hrefs = entries.map(({ href }) => href);
	const index: Index = {
		version: '1.0.0',
		entries,
		graph: {},
		backlinks: {},
		search: [],
		tags: [],
		folders: [],
		routes: { mountPath: '', notes: hrefs, redirects: {}, tags: [], folders: [], feed: [], theme: [], all: hrefs },
		assets,
		metadataFields
	};
	const theme = composeThemes(extensions, {});
	const SiteLayout = (theme.layouts.notePage as { default: Component<ThemePageProps> }).default;
	render(SiteLayout, {
		vault: createVaultView(index, 'wiki'),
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

it('shows invalid values and unknown fields as plain text, and prefers the type over a nested infobox', async () => {
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', status: 'gone', source: 'javascript:alert(1)', motto: '[[Mia]]', infobox: { rows: { Height: 9 } } }));
	await expect.element(page.getByRole('complementary', { name: 'Summary of Tide' })).toBeVisible();
	expect(lines()).toEqual(['Status', 'gone', 'History', 'Source', 'javascript:alert(1)', 'Other', 'Motto', '[[Mia]]']);
	expect(document.querySelector('.infobox :is(a, .sv-badge)')).toBeNull();
});

it('shows uploaded images in media fields, in the lead and in a row, and any other upload as text', async () => {
	const name = (digit: string, extension: string) => `${digit.repeat(64)}.${extension}`;
	const type = entry('types/Artwork.md', 'Artwork', {
		defines: 'artwork',
		fields: { image: { kind: 'media' }, detail: { kind: 'media', section: 'Gallery' }, making: { kind: 'media', section: 'Gallery' } }
	});
	const making = `media:${name('c', 'mp4')}`;
	show(entry('art/Tide.md', 'Tide', { type: 'artwork', image: `media:${name('a', 'png')}#640x480`, detail: `media:${name('b', 'webp')}`, making }), { type });
	const infobox = page.getByRole('complementary', { name: 'Summary of Tide' });
	await expect.element(infobox.getByRole('img', { name: 'Tide', exact: true })).toHaveAttribute('src', `/_svartz/media/${name('a', 'png')}/`);
	await expect.element(infobox.getByRole('img', { name: 'Tide: Detail' })).toHaveAttribute('src', `/_svartz/media/${name('b', 'webp')}/`);
	expect(lines()).toEqual(['Gallery', 'Detail', '', 'Making', making]);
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
