import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageRenderer, ThemeExtension } from './extension.js';
import { choosePage, folderTheme, type Composition } from './select.js';

const component = (() => null) as unknown as PageRenderer['body'];
const renderer = (id: string, key: string): PageRenderer => ({
	id,
	detect: (properties) => (properties[key] === undefined ? undefined : { [key]: properties[key] }),
	body: component
});

const operation = renderer('rest', 'operation');
const model = renderer('schema', 'model');
const infobox = renderer('infobox', 'infobox');
const minimal: ThemeExtension = { id: '@svartz/theme-minimal' };
const api: ThemeExtension = { id: '@svartz/theme-api-docs', renderers: [model, operation] };
const mcp: ThemeExtension = { id: '@svartz/theme-mcp-docs', renderers: [model, renderer('mcp', 'tool')] };
const wiki: ThemeExtension = { id: '@svartz/theme-wiki', renderers: [infobox] };
const site: Composition = { primary: minimal, extensions: [minimal, api, mcp, wiki] };

const page = (path: string, properties: Record<string, unknown> = {}) => ({ path, slug: path.replace(/\.md$/, ''), properties });

const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => warnings.mockClear());

describe('choosePage', () => {
	it('lets each theme detect its own pages, and leaves the rest as plain notes', () => {
		expect(choosePage(site, page('reference/post-token.md', { operation: { method: 'POST' } }))).toMatchObject({ theme: api, renderer: operation });
		expect(choosePage(site, page('wiki/rome.md', { infobox: { founded: '753 BC' } }))).toMatchObject({ theme: wiki, renderer: infobox });
		expect(choosePage(site, page('guides/start.md', { title: 'Start' }))).toBeUndefined();
	});

	it('treats one renderer shared by two themes as one claim', () => {
		expect(choosePage(site, page('schemas/Pet.md', { model: { name: 'Pet' } }))).toMatchObject({ renderer: model });
	});

	it("lets the page's `theme:` win, by short name or package name, and only that theme's renderers detect", () => {
		const both = { infobox: {}, operation: {} };
		expect(choosePage(site, page('a.md', { ...both, theme: 'wiki' }))).toMatchObject({ theme: wiki, renderer: infobox });
		expect(choosePage(site, page('a.md', { ...both, theme: '@svartz/theme-api-docs' }))).toMatchObject({ theme: api, renderer: operation });
	});

	it("renders a plain note in a named theme's style when none of its renderers claim it", () => {
		expect(choosePage(site, page('notes/a.md', { theme: 'wiki' }))).toEqual({ theme: wiki });
		expect(choosePage(site, page('notes/a.md', { theme: 'minimal' }))).toBeUndefined();
	});

	it("takes the nearest folder note's `theme:` when the page has none", () => {
		const folders = [page('wiki/cities/index.md'), page('wiki/index.md', { theme: 'wiki' })];
		expect(choosePage(site, page('wiki/cities/rome.md'), folders)).toEqual({ theme: wiki });
		expect(choosePage(site, page('wiki/cities/rome.md', { theme: 'minimal' }), folders)).toBeUndefined();
	});

	it('makes a plain note of a page two renderers claim or one rejects, and says so once however often it is asked', () => {
		for (let n = 0; n < 2; n++) expect(choosePage(site, page('a.md', { infobox: {}, operation: {} }))).toBeUndefined();
		const strict: ThemeExtension = { id: 'strict', renderers: [{ id: 'strict', detect: () => { throw new Error('no path'); }, body: component }] };
		expect(choosePage({ primary: minimal, extensions: [minimal, wiki, strict] }, page('b.md', { infobox: {} }))).toBeUndefined();
		expect(choosePage({ primary: minimal, extensions: [minimal, wiki, strict] }, page('c.md', { theme: 'strict' }))).toEqual({ theme: strict });
		expect(warnings.mock.calls.flat()).toEqual([
			'[svartz:theme] a.md: rest (@svartz/theme-api-docs) and infobox (@svartz/theme-wiki) both render it, so it shows as a plain note. Set `theme:` to choose one',
			'[svartz:theme] b.md: the strict renderer rejected its metadata, so the page shows as a plain note: no path',
			'[svartz:theme] c.md: the strict renderer rejected its metadata, so the page shows as a plain note: no path'
		]);
	});

	it("ignores a `theme:` the site doesn't have, for the next folder note's or the site's own", () => {
		const blog = page('blog/index.md', { theme: 'blog' });
		expect(choosePage(site, page('blog/a.md'), [blog])).toBeUndefined();
		expect(choosePage(site, page('blog/a.md'), [blog, page('index.md', { theme: 'wiki' })])).toEqual({ theme: wiki });
		expect(choosePage(site, page('blog/c.md', { theme: 'blog', infobox: {} }))).toMatchObject({ theme: wiki, renderer: infobox });
		expect(warnings.mock.calls.flat()).toEqual([
			"[svartz:theme] blog/index.md: `theme: blog` isn't one of this site's themes (minimal, api-docs, mcp-docs, wiki), so it is ignored",
			"[svartz:theme] blog/c.md: `theme: blog` isn't one of this site's themes (minimal, api-docs, mcp-docs, wiki), so it is ignored"
		]);
	});
});

describe('folderTheme', () => {
	it("lists a folder with its folder note's theme, else its ancestors', else the primary theme", () => {
		expect(folderTheme(site, [page('wiki/cities/index.md'), page('wiki/index.md', { theme: 'wiki' })])).toBe(wiki);
		expect(folderTheme(site, [page('guides/index.md')])).toBe(minimal);
		expect(folderTheme(site, [page('x/index.md', { theme: 'nope' })])).toBe(minimal);
		expect(warnings.mock.calls.flat()).toEqual([expect.stringContaining('x/index.md: `theme: nope`')]);
	});
});
