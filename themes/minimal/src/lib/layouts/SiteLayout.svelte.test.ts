import { createVaultView, type Index, type IndexEntry, type ResolvedSiteConfig } from '@svartz/core';
import type { ThemePageProps } from '@svartz/ui';
import { createRawSnippet } from 'svelte';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { expect, it } from 'vitest';
import { composeThemes } from '../runtime.js';
import SiteLayout from './SiteLayout.svelte';

const PAGE = '[data-svartz-region="page-actions"]';
const SITE = '[data-svartz-region="site-actions"]';

const note = (slug: string): IndexEntry => ({
	slug,
	href: `/${slug}/`,
	path: `${slug}.md`,
	properties: {},
	page: { toc: false, comments: false },
	title: `The ${slug} note`,
	tags: [],
	aliases: [],
	content: '',
	links: [],
	toc: [],
	wordCount: 1,
	readingTimeMinutes: 1
});

const index: Index = {
	version: '1.0.0',
	entries: [note('plain'), { ...note('copied'), markdownHref: '/copied.md' }, { ...note('secret'), properties: { password_group: 'friends' } }],
	graph: {},
	backlinks: {},
	search: [],
	tags: [],
	folders: [],
	routes: { mountPath: '', notes: ['/plain/', '/copied/'], redirects: {}, tags: [], folders: [], feed: [], theme: [], all: ['/plain/', '/copied/'] },
	assets: []
};
const vault = createVaultView(index, 'garden');
const body = createRawSnippet(() => ({ render: () => '<p>Body</p>' }));

function renderPage(slug?: string) {
	const entry = slug ? vault.entries.find((candidate) => candidate.slug === slug) : undefined;
	const props: ThemePageProps = {
		vault,
		entry,
		site: { title: 'Garden' } as ResolvedSiteConfig,
		match: entry
			? { route: { id: 'note', pattern: '/:slug' }, pathname: entry.href, params: { slug } }
			: { route: { id: 'tags-index', pattern: '/tags' }, pathname: '/tags/', params: {} },
		theme: composeThemes([]),
		children: body
	};
	return render(SiteLayout, props);
}

/** Mount what a plugin browser script mounts: a button in each region on the page. */
function mountActions() {
	const button = (label: string) => Object.assign(document.createElement('button'), { type: 'button', textContent: label });
	document.querySelector(PAGE)?.append(button('Edit'));
	document.querySelector(SITE)?.append(button('New page'));
}

it('gives a note one page-actions and one site-actions region, hidden while empty', async () => {
	renderPage('plain');
	await expect.element(page.getByRole('heading', { name: 'The plain note' })).toBeVisible();
	expect(document.querySelectorAll(PAGE)).toHaveLength(1);
	expect(document.querySelectorAll(SITE)).toHaveLength(1);
	// No Markdown copy and no plugin action: the row and both regions take no space.
	for (const selector of ['.sv-page-actions', SITE]) expect(document.querySelector<HTMLElement>(selector)!.checkVisibility(), selector).toBe(false);
});

it('shows mounted actions: Edit in the note header, New page above the explorer, in reading order', async () => {
	await page.viewport(1280, 900);
	renderPage('copied');
	await expect.element(page.getByRole('heading', { name: 'The copied note' })).toBeVisible();
	mountActions();

	const edit = page.getByRole('button', { name: 'Edit' });
	const create = page.getByRole('button', { name: 'New page' });
	await expect.element(edit).toBeVisible();
	await expect.element(create).toBeVisible();
	expect(edit.element().closest('.note-head')).not.toBeNull();
	expect(create.element().closest('#explorer-panel')).not.toBeNull();

	// Tab order: search, New page, the explorer, then the note's Copy page and Edit.
	const controls = [...document.querySelectorAll<HTMLElement>('a[href], button')].filter((control) => control.checkVisibility());
	const at = (name: string) => controls.findIndex((control) => control.textContent?.trim() === name);
	expect(at('New page')).toBeLessThan(at('The plain note'));
	expect(at('The plain note')).toBeLessThan(at('Copy page'));
	expect(at('Copy page')).toBeLessThan(at('Edit'));
});

it('puts site actions in the phone drawer', async () => {
	await page.viewport(390, 844);
	renderPage('plain');
	mountActions();
	expect(document.querySelector<HTMLElement>(`${SITE} > button`)!.checkVisibility({ visibilityProperty: true })).toBe(false);
	await page.getByRole('button', { name: 'Open the explorer' }).click();
	await expect.element(page.getByRole('button', { name: 'New page' })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
});

// Proves the drawer opens where `checkVisibility` is missing, as in Safari 16, and that focus lands on a control the
// reader sees: the filter when it shows, else the first link or button, past those a style hides.
it('focuses the first control the open drawer shows, the filter when there is one, in browsers without `checkVisibility`', async () => {
	await page.viewport(390, 844);
	const { checkVisibility } = Element.prototype;
	Reflect.deleteProperty(Element.prototype, 'checkVisibility');
	try {
		renderPage('plain');
		document.querySelector('#explorer-panel')!.insertAdjacentHTML(
			'afterbegin',
			'<div style="display: none"><button>Unseen</button></div><a href="/first/">First</a><button style="visibility: hidden">Hidden</button><div id="filter"><input aria-label="Filter"></div>'
		);
		const menu = page.getByRole('button', { name: 'Open the explorer' });
		await menu.click();
		await expect.element(page.getByRole('textbox', { name: 'Filter' })).toHaveFocus();

		document.querySelector<HTMLElement>('#filter')!.style.display = 'none';
		await userEvent.keyboard('{Escape}');
		await menu.click();
		await expect.element(page.getByRole('link', { name: 'First' })).toHaveFocus();
	} finally {
		Element.prototype.checkVisibility = checkVisibility;
	}
});

it('keeps site actions on list pages, which have no page actions', async () => {
	renderPage();
	expect(document.querySelectorAll(PAGE)).toHaveLength(0);
	expect(document.querySelectorAll(SITE)).toHaveLength(1);
});

it('marks the note body with its slug for plugins, and nothing on list pages or protected notes', async () => {
	const marked = () => [...document.querySelectorAll<HTMLElement>('[data-svartz-note]')];
	const note = renderPage('plain');
	await expect.element(page.getByRole('heading', { name: 'The plain note' })).toBeVisible();
	expect(marked().map((element) => [element.dataset.svartzNote, element.textContent])).toEqual([['plain', 'Body']]);
	note.unmount();

	const list = renderPage();
	expect(marked()).toEqual([]);
	list.unmount();

	// Unlocked, a protected note still names its group: its passages must not be quoted where the password doesn't reach.
	renderPage('secret');
	await expect.element(page.getByRole('heading', { name: 'The secret note' })).toBeVisible();
	expect(marked()).toEqual([]);
});

it('marks the home note, and nothing on a generated home page', async () => {
	const marked = () => [...document.querySelectorAll<HTMLElement>('[data-svartz-note]')].map((element) => element.dataset.svartzNote);
	const home = createVaultView({ ...index, entries: [note('index'), note('plain')] }, 'garden');
	const renderHome = (entry?: IndexEntry) =>
		render(SiteLayout, {
			vault: home,
			entry,
			site: { title: 'Garden' } as ResolvedSiteConfig,
			match: { route: { id: 'home', pattern: '/' }, pathname: '/', params: {} },
			theme: composeThemes([]),
			children: body
		});

	const homeNote = renderHome(home.entries.find((entry) => entry.slug === 'index'));
	await expect.element(page.getByText('Body')).toBeVisible();
	expect(marked()).toEqual(['index']);
	homeNote.unmount();

	renderHome();
	await expect.element(page.getByText('Body')).toBeVisible();
	expect(marked()).toEqual([]);
});
