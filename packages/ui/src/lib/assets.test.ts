import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetHref } from './assets.js';

afterEach(() => vi.restoreAllMocks());

describe('assetHref', () => {
	it('works in browsers without `URL.canParse`', () => {
		vi.spyOn(URL, 'canParse').mockImplementation(() => {
			throw new TypeError('URL.canParse is not a function');
		});
		const vault = { routes: { mountPath: '' }, assets: [{ path: 'cover.svg' }] };
		expect(assetHref(vault, { path: 'post.md' }, 'cover.svg')).toBe('/cover.svg');
		expect(assetHref(vault, { path: 'post.md' }, 'https:/')).toBeUndefined();
	});

	it('resolves an attachment name to its published URL', () => {
		const vault = { routes: { mountPath: '/wiki' }, assets: [{ path: 'attachments/station.svg' }] };
		const note = { path: 'places/station.md' };
		expect(assetHref(vault, note, 'station.svg')).toBe('/wiki/attachments/station.svg');
		expect(assetHref(vault, note, '../attachments/station.svg')).toBe('/wiki/attachments/station.svg');
		expect(assetHref(vault, note, '/attachments/station.svg')).toBe('/wiki/attachments/station.svg');
		expect(assetHref(vault, note, 'https://example.com/a.png')).toBe('https://example.com/a.png');
		expect(assetHref(vault, note, 'missing.png')).toBeUndefined();
	});

	it('encodes the file name, however the note writes it', () => {
		const vault = { routes: { mountPath: '/wiki' }, assets: [{ path: 'assets/Map #2.png' }] };
		for (const name of ['Map #2.png', 'assets/Map%20%232.png']) {
			expect(assetHref(vault, { path: 'map.md' }, name)).toBe('/wiki/assets/Map%20%232.png');
		}
	});

	it('finds a file from the vault root, encoded or not, and past a query', () => {
		const vault = { routes: { mountPath: '' }, assets: [{ path: 'assets/Map #2.png' }, { path: 'old/Map #2.png' }] };
		for (const name of ['assets/Map%20%232.png', 'assets/Map #2.png', '/assets/Map%20%232.png?v=2']) {
			expect(assetHref(vault, { path: 'places/vessa.md' }, name)).toBe('/assets/Map%20%232.png');
		}
	});

	it("answers undefined for a value that can't be a URL", () => {
		expect(assetHref({ routes: { mountPath: '' }, assets: [] }, { path: 'map.md' }, 'https:/')).toBeUndefined();
	});

	it('resolves an upload to the address the site serves it at', () => {
		const name = `${'a'.repeat(64)}.png`;
		expect(assetHref({ routes: { mountPath: '/base/wiki' }, assets: [] }, { path: 'station.md' }, `media:${name}#640x480`)).toBe(`/base/wiki/_svartz/media/${name}/`);
	});

	it('picks the attachment beside the note when two share a name', () => {
		const vault = { routes: { mountPath: '' }, assets: [{ path: 'posts/a/hero.jpg' }, { path: 'posts/b/hero.jpg' }] };
		expect(assetHref(vault, { path: 'posts/b/index.md' }, 'hero.jpg')).toBe('/posts/b/hero.jpg');
		expect(assetHref(vault, { path: 'about.md' }, 'hero.jpg')).toBeUndefined();
	});
});
