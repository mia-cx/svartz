/** The phone's menu holds the page's contents, so it has to get out of the way of the heading somebody picks there. */
import { createVaultView, type Index, type IndexEntry, type ResolvedSiteConfig } from '@svartz/core';
import { composeThemes } from '@svartz/theme-minimal/runtime';
import type { ThemePageProps } from '@svartz/ui';
import { createRawSnippet, type Component } from 'svelte';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { extensions } from '../runtime.js';

const headings = ['History', 'Members'];
const entry: IndexEntry = {
	slug: 'guild', href: '/guild/', path: 'guild.md', title: 'The guild', properties: {}, page: { toc: true, comments: false }, tags: [], aliases: [], content: '', links: [],
	toc: headings.map((text) => ({ depth: 2, text, slug: text.toLowerCase() })), wordCount: 1, readingTimeMinutes: 1
};
const index: Index = {
	version: '1.0.0', entries: [entry], graph: {}, backlinks: {}, search: [], tags: [], folders: [], assets: [],
	routes: { mountPath: '', notes: ['/guild/'], redirects: {}, tags: [], folders: [], feed: [], theme: [], all: ['/guild/'] }
};
const theme = composeThemes(extensions);
const SiteLayout = (theme.layouts.notePage as { default: Component<ThemePageProps> }).default;

const start = location.href;
const menu = () => page.getByRole('button', { name: /the menu$/ });
const isOpen = () => menu().element().getAttribute('aria-expanded');
const heading = (name: string) => page.getByRole('navigation', { name: 'Contents' }).getByRole('link', { name });
/** Waits for the menu to have slid in: a click on a link that is still beside the page lands outside it. */
async function pick(name: string) {
	await Promise.all(document.getElementById('explorer-panel')!.getAnimations().map((animation) => animation.finished));
	await heading(name).click();
}

beforeEach(async () => {
	// As SvelteKit does, which puts the page back where it was by itself and leaves the focus alone.
	history.scrollRestoration = 'manual';
	await page.viewport(390, 844);
	render(SiteLayout, {
		vault: createVaultView(index, 'wiki'), entry, site: { title: 'Lanternfall' } as ResolvedSiteConfig, theme,
		match: { route: { id: 'note', pattern: '/:slug' }, pathname: '/guild/', params: { slug: 'guild' } },
		children: createRawSnippet(() => ({
			render: () => `<div>${headings.map((text) => `<h2 id="${text.toLowerCase()}">${text}</h2><p style="height: 1200px">About <a href="/elsewhere/">${text}'s link</a></p>`).join('')}<a id="note-1" href="#members">Note 1</a></div>`
		}))
	});
});
afterEach(() => history.replaceState(history.state, '', start));

it('closes on a heading picked in Contents and goes on from there, for the one the page is at as well', async () => {
	for (const attempt of ['first', 'again']) {
		await menu().click();
		expect(isOpen(), attempt).toBe('true');
		await pick('Members');
		await expect.poll(isOpen, { message: attempt }).toBe('false');
		const members = document.getElementById('members')!;
		await expect.poll(() => document.activeElement === members, { message: attempt }).toBe(true);
		expect(Math.abs(members.getBoundingClientRect().top), attempt).toBeLessThan(200);
		// The next Tab lands on what follows the heading.
		await userEvent.keyboard('{Tab}');
		expect(document.activeElement?.textContent, attempt).toBe("Members's link");
	}
});

it('closes when somebody goes back to where they were on the page', async () => {
	await menu().click();
	await pick('Members');
	await expect.poll(isOpen).toBe('false');
	await menu().click();
	expect(isOpen()).toBe('true');
	await pick('History');
	await expect.poll(isOpen).toBe('false');
	await menu().click();
	history.back();
	await expect.poll(isOpen).toBe('false');
	// The menu had the focus, and is gone. The next Tab goes on from the heading.
	await expect.poll(() => document.activeElement?.id).toBe('members');
	await userEvent.keyboard('{Tab}');
	expect(document.activeElement?.textContent).toBe("Members's link");
});

it('goes back to a link, such as a footnote\'s, and leaves it where Tab finds it', async () => {
	history.pushState(history.state, '', '#note-1');
	await menu().click();
	await pick('Members');
	await expect.poll(isOpen).toBe('false');
	await menu().click();
	history.back();
	await expect.poll(isOpen).toBe('false');
	await expect.poll(() => document.activeElement?.id).toBe('note-1');
	await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
	expect(document.activeElement?.textContent).toBe("Members's link");
	await userEvent.keyboard('{Tab}');
	expect(document.activeElement?.id).toBe('note-1');
});

it.each([['with Ctrl', { ctrlKey: true }, ''], ['by its target', {}, '_blank']])('stays open for a heading opened in another tab %s', async (_how, keys, target) => {
	await menu().click();
	const link = heading('Members').element() as HTMLAnchorElement;
	link.target = target;
	link.addEventListener('click', (event) => event.preventDefault(), { once: true });
	link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...keys }));
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(isOpen()).toBe('true');
});
