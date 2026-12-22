import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '..');

/**
 * Calls that throw in Safari 16, the oldest browser Vite builds for by default: Vite rewrites newer syntax, and leaves
 * a missing method to fail in the browser. Add one here when it slips through. Asking first, as in
 * `document.startViewTransition?.(…)`, is fine and doesn't match. Popovers (Safari 17) belong here once
 * https://github.com/mia-cx/svartz/issues/532 is fixed.
 */
const TOO_NEW = [
	'checkVisibility', // Safari 17.4
	'URL.canParse', // 17
	'URL.parse', // 18
	'Object.groupBy', // 17.4
	'Map.groupBy', // 17.4
	'Promise.withResolvers', // 17.4
	'Promise.try', // 18.2
	'AbortSignal.any', // 17.4
	'RegExp.escape', // 18.2
	'startViewTransition', // 18
	'requestIdleCallback' // in no release
];
const CALL = new RegExp(`(?<![\\w$])(?:${TOO_NEW.map((name) => name.replace('.', '\\.')).join('|')})\\(`, 'g');

/** Packages that only ever run in Node. */
const NODE_ONLY = /^packages\/(?:cli|import-mediawiki|reference)\//;
const isShipped = (path) => !NODE_ONLY.test(path) && !/\.test\.|\/testing\//.test(path);

const newCalls = (path, source) =>
	source.split('\n').flatMap((line, index) => [...line.matchAll(CALL)].map(([call]) => `${path}:${index + 1} calls ${call.slice(0, -1)}`));

test('finds a call, and neither a mention nor a guarded call', () => {
	assert.deepEqual(newCalls('a.ts', 'const shown = control.checkVisibility();\nURL.canParse(url)'), ['a.ts:1 calls checkVisibility', 'a.ts:2 calls URL.canParse']);
	assert.deepEqual(newCalls('a.ts', '// Not `URL.canParse`: Safari 16 lacks it.\ndocument.startViewTransition?.(update);\nmyURL.canParse(url)'), []);
});

test('no code that may reach a browser calls what Safari 16 lacks', () => {
	const paths = globSync('{packages,themes}/*/src/**/*.{ts,js,svelte}', { cwd: ROOT }).map((path) => path.replaceAll('\\', '/')).filter(isShipped);
	assert.ok(paths.includes('themes/minimal/src/lib/layouts/SiteLayout.svelte'));
	assert.deepEqual(paths.flatMap((path) => newCalls(path, readFileSync(resolve(ROOT, path), 'utf8'))), []);
});
