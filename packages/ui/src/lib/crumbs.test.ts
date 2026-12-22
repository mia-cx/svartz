import { describe, expect, it } from 'vitest';
import type { VaultView } from '@svartz/core';
import { listingHref, pageCrumbs, tagHrefFor, tagPageHref } from './crumbs.js';

const vault = {
	routes: { mountPath: '/notes', notes: ['/notes/', '/notes/log/day-1/'] },
	entries: [
		{ slug: 'index', title: 'Home', path: 'index.md', href: '/notes/' },
		{ slug: 'log/day-1', title: 'Day 1', path: 'log/day-1.md', href: '/notes/log/day-1/' }
	],
	folders: [{ slug: 'log', title: 'Log', noteCount: 1, noteSlugs: ['log/day-1'], href: '/notes/folders/log/' }],
	tags: [{ slug: 'weather', title: 'weather', noteCount: 2, href: '/notes/tags/weather/' }]
} as unknown as VaultView;

const route = (id: string, pattern: string, slug?: string) => ({
	route: { id, pattern },
	pathname: '',
	params: { slug }
});

/** The vault with hidden notes at `hrefs`: the index gives their addresses, and no entries. */
const withHidden = (...hrefs: string[]) => ({ ...vault, routes: { ...vault.routes, notes: [...vault.routes.notes, ...hrefs] } }) as VaultView;

// Proves no link leads a reader to the password prompt of a note they aren't meant to know of.
it('links no listing whose address a hidden note has, and no tag without a page', () => {
	const site = withHidden('/notes/feed/');
	expect([listingHref(site, 'feed'), listingHref(site, 'tags'), listingHref(site, 'log/day-1')]).toEqual([undefined, '/notes/tags/', '/notes/log/day-1/']);
	expect([tagPageHref(site)('weather'), tagPageHref(site)('secret')]).toEqual(['/notes/tags/weather/', undefined]);
});

// Proves a theme written against the older function compiles and links as it did.
it('still gives every tag an address through `tagHrefFor`', () => {
	const tagHref: (tag: string) => string = tagHrefFor(vault);
	expect([tagHref('weather'), tagHref('secret')]).toEqual(['/notes/tags/weather/', '/notes/tags/secret/']);
});

describe('pageCrumbs', () => {
	it('ends with the current page, like Quartz', () => {
		const entry = vault.entries[1]!;
		expect(pageCrumbs(vault, entry, undefined).map((crumb) => crumb.title)).toEqual(['Home', 'Log', 'Day 1']);
	});

	it('shows none on the home page or a missing page', () => {
		expect(pageCrumbs(vault, vault.entries[0], undefined)).toEqual([]);
		expect(pageCrumbs(vault, undefined, undefined)).toEqual([]);
	});

	it('walks list pages through their index route', () => {
		expect(pageCrumbs(vault, undefined, route('tag', '/tags/:slug', 'weather'))).toEqual([
			{ title: 'Home', href: '/notes/' },
			{ title: 'Tags', href: '/notes/tags/' },
			{ title: 'weather', href: '/notes/tags/weather/' }
		]);
		expect(pageCrumbs(vault, undefined, route('folder', '/folders/:slug', 'log')).map((crumb) => crumb.title)).toEqual([
			'Home',
			'Log'
		]);
		expect(pageCrumbs(vault, undefined, route('feed', '/feed')).map((crumb) => crumb.title)).toEqual([
			'Home',
			'Recent notes'
		]);
	});

	it('leaves out an index page whose address a hidden note has', () => {
		expect(pageCrumbs(withHidden('/notes/tags/'), undefined, route('tag', '/tags/:slug', 'weather')).map((crumb) => crumb.title)).toEqual(['Home', 'weather']);
	});
});
