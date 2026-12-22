/** Notices as readers see them: on pages through the composed wiki layout, and on sections as the editor's preview shows them. */
import '@svartz/ui/base.css';
import '@svartz/ui/prose.css';
import { createVaultView, type Index, type IndexEntry, type ResolvedSiteConfig } from '@svartz/core';
import { renderPreview } from '@svartz/plugins/preview';
import { composeThemes } from '@svartz/theme-minimal/runtime';
import type { ThemePageProps } from '@svartz/ui';
import { createRawSnippet, type Component } from 'svelte';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { afterEach, expect, it } from 'vitest';
// Built, as the theme's own `@svartz/ui` is: the page's context is one module's.
import { resolveContentComponents, type ContentComponentProps } from '../../../../../packages/ui/dist/runtime/content-components.js';
import { mountContent } from '../../../../../packages/ui/dist/runtime/mount-content.svelte.js';
import { extensions } from '../runtime.js';
import { SECTION_NOTICES } from './notices.js';

const entry = (path: string, title: string, properties: Record<string, unknown> = {}): IndexEntry => {
	const slug = path.replace(/\.md$/, '').toLowerCase().replaceAll(' ', '-');
	return {
		...{ slug, href: `/${slug}/`, path, properties, title, description: `About ${title}.` },
		...{ page: { toc: false, comments: false }, tags: [], aliases: [], content: '', links: [], toc: [], wordCount: 3, readingTimeMinutes: 1 }
	};
};

const vaultOf = (entries: IndexEntry[]) => {
	const notes = entries.map(({ href }) => href);
	const routes = { mountPath: '', notes, redirects: {}, tags: [], folders: [], feed: [], theme: [], all: notes };
	return createVaultView({ version: '1.0.0', entries, graph: {}, backlinks: {}, search: [], tags: [], folders: [], routes, assets: [] } satisfies Index, 'wiki', '/base');
};

const theme = composeThemes(extensions);

/** The note at `path`, or with `route` that theme route's own page. */
function show(entries: IndexEntry[], { path, route }: { path?: string; route?: string }) {
	const vault = vaultOf(entries);
	const matched = theme.routes.find(({ pattern }) => pattern === route);
	const props = { vault, site: { title: 'Wikiplace' } as ResolvedSiteConfig, match: { route: matched ?? { id: 'note', pattern: '/:slug' }, pathname: route ?? '/', params: {} }, theme };
	const SiteLayout = (theme.layouts.defaultPage as { default: Component<ThemePageProps> }).default;
	const shown = vault.entries.find((item) => item.path === path);
	const { container } = render(SiteLayout, { ...props, entry: shown, children: createRawSnippet(() => ({ render: () => '<p>Body.</p>' })) });
	if (matched) render((matched.component as { default: Component<ThemePageProps> }).default, { target: container.querySelector('main')!, props });
}

const seen = (element: Element | undefined | null) => (element as HTMLElement).innerText.replace(/\s+/g, ' ').trim();
const notices = () => [...document.querySelectorAll('[role="note"]')].map(seen);

it('shows the notices of a page in order above its text, each in words beside an icon', async () => {
	show([entry('Vessa.md', '[[Vessa]] `v2`', { notices: ['outdated', 'stub', 'stubb'] })], { path: 'Vessa.md' });
	await expect.element(page.getByText('Body.')).toBeVisible();
	expect(notices()).toEqual(['Outdated [[Vessa]] `v2` has changed since this was written.', "Stub There's more to say about [[Vessa]] `v2`."]);
	const rows = [...document.querySelectorAll('[role="note"]')];
	expect(rows.every((row) => row.querySelector('[aria-hidden="true"] svg') && getComputedStyle(row).borderInlineStartWidth === '0px')).toBe(true);
	const body = page.getByText('Body.').element();
	expect(rows[1]!.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	// A plain note shows no description, and a notice doesn't add one.
	expect(document.body.textContent).not.toContain('About [[Vessa]]');
});

it("shows the vault's own notice with its links", async () => {
	show([entry('notices/raid.md', 'Raid', { tone: 'critical', icon: 'swords', text: '{page} is under attack. See [[Rules]].' }), entry('Rules.md', 'Rules'), entry('Vessa.md', 'Vessa', { notices: 'raid' })], { path: 'Vessa.md' });
	await expect.element(page.getByRole('note').getByRole('link', { name: 'Rules' })).toHaveAttribute('href', '/base/rules/');
	expect(notices()).toEqual(['Raid Vessa is under attack. See Rules.']);
	expect(document.querySelector('[role="note"] svg')?.getAttribute('class')).toContain('swords');
});

it("puts the page's title inside a link's label or code, where it stays plain text", async () => {
	const text = 'See [[Rules|rules for {page}]], `edit {page}` or [[{page}]].';
	show([entry('notices/raid.md', 'Raid', { text }), entry('Rules.md', 'Rules'), entry('Vessa.md', 'A `b` [[Rules]]', { notices: 'raid' })], { path: 'Vessa.md' });
	await expect.element(page.getByRole('note').getByRole('link')).toHaveAttribute('href', '/base/rules/');
	const row = document.querySelector('[role="note"]')!;
	expect([...row.querySelectorAll('a, code')].map((element) => element.textContent)).toEqual(['rules for A `b` [[Rules]]', 'edit A `b` [[Rules]]']);
	expect(notices()).toEqual(['Raid See rules for A `b` [[Rules]], edit A `b` [[Rules]] or A `b` [[Rules]].']);
});

it("keeps a section's notice out of a typed page's infobox", async () => {
	const type = entry('types/City.md', 'City', { defines: 'city', fields: { size: { kind: 'number' } } });
	show([type, entry('Vessa.md', 'Vessa', { type: 'city', size: 9, [SECTION_NOTICES]: ['stub'] })], { path: 'Vessa.md' });
	await expect.element(page.getByRole('complementary', { name: 'Summary of Vessa' })).toBeVisible();
	expect([...document.querySelectorAll('.infobox dt')].map(seen)).toEqual(['Size']);
});

const CARRIERS = [
	entry('Vessa.md', 'Vessa', { notices: ['stub'] }),
	entry('Harbour.md', 'Harbour', { [SECTION_NOTICES]: ['stub'] }),
	entry('Lantern.md', 'Lantern', { notices: ['outdated'] })
];

it("lists the pages that carry a shipped notice on the notice's own route, and says when there are none", async () => {
	show(CARRIERS, { route: '/notices/stub' });
	await expect.element(page.getByRole('heading', { level: 1 })).toHaveTextContent('Notice: Stub');
	await expect.element(page.getByText('2 pages carry this notice.')).toBeVisible();
	expect([...document.querySelectorAll('.az a')].map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Harbour', '/base/harbour/'], ['Vessa', '/base/vessa/']]);
	expect(notices()).toEqual(["Stub There's more to say about this page."]);
});

it("lists them below the text of the vault's own page for the notice", async () => {
	show([...CARRIERS, entry('notices/stub.md', 'Seedling', { [SECTION_NOTICES]: ['stub'] })], { path: 'notices/stub.md' });
	await expect.element(page.getByText('Body.')).toBeVisible();
	await expect.element(page.getByText('2 pages carry this notice.')).toBeVisible();
	expect(notices()).toEqual(["Seedling There's more to say about this page."]);
});

let target: HTMLElement | undefined;
afterEach(() => target?.remove());

/** `markdown` in the editor's preview, on the wiki that `entries` make, as the page titled `title`. */
async function preview(markdown: string, title?: string, entries: IndexEntry[] = []) {
	const pane = (target = Object.assign(document.createElement('div'), { className: 'sv-prose' }));
	document.body.append(pane);
	const html = await renderPreview(markdown, { notes: [], attachments: [], linkResolution: 'shallowest', path: 'War.md', base: '', mountPath: '' });
	const components = theme.components as Record<string, { default: Component<ContentComponentProps> }>;
	mountContent(pane, resolveContentComponents({}, components), () => vaultOf(entries)).render(html, { title });
	await expect.poll(() => pane.childElementCount).toBeGreaterThan(0);
	return pane;
}

it('names the page an embedded section comes from, not the one that embeds it', async () => {
	const embed = '<div class="svartz-embed" data-embed="siege">\n\n> [!outdated]\n\n</div>\n\n> [!outdated]';
	const pane = await preview(embed, 'War', [entry('Siege.md', 'The siege')]);
	expect([...pane.querySelectorAll('[role="note"]')].map(seen)).toEqual(['Outdated The siege has changed since this was written.', 'Outdated War has changed since this was written.']);
});

it.each([
	['> [!stub]', "Stub There's more to say about War."],
	['> [!needs-sources]', "Needs sources Some of this doesn't say where it comes from."],
	['> [!Disputed]\n> Two alliances claim it.', 'Disputed Two alliances claim it.'],
	['> [!outdated] Old prices', 'Old prices War has changed since this was written.'],
	// What it shows is the author's own, though it has no words.
	['> [!stub]\n> ![](https://i.example/map.png)', 'Stub'],
	['> [!stub] Map wanted\n> ![](https://i.example/map.png)', 'Map wanted'],
	['> [!outdated]- Old prices\n> From *May*.\n>\n> - Oil\n> - Glass', 'Old prices From May. Oil Glass']
])('shows %j on a section', async (markdown, expected) => {
	const pane = await preview(markdown, 'War');
	expect([...pane.querySelectorAll('[role="note"]')].map(seen)).toEqual([expected]);
	expect(pane.querySelector('.sv-callout')).toBeNull();
});

it("shows a notice's title unless the author wrote one, whatever its name looks like", async () => {
	const pane = await preview('> [!old_pricing]\n\n> [!old_pricing] Old Pricing\n\n> [!stub] Stub\n> Soon.', undefined, [entry('notices/old_pricing.md', 'Check prices', { text: 'These may be out of date.' })]);
	expect([...pane.querySelectorAll('[role="note"]')].map(seen)).toEqual(['Check prices These may be out of date.', 'Old Pricing These may be out of date.', 'Stub Soon.']);
});

it("shows the vault's own notices on sections, and leaves other callouts and quotes alone", async () => {
	const pane = await preview('> [!raid]\n\n> [!note] Sources\n> > [!raid] Again\n\n> Said before.\n>\n> > [!raid]', undefined, [entry('notices/raid.md', 'Raid', { text: '{page} is under attack.' })]);
	expect([...pane.querySelectorAll('[role="note"]')].map(seen)).toEqual(['Raid This page is under attack.', 'Again This page is under attack.', 'Raid This page is under attack.']);
	expect([...pane.children].map((child) => child.className.split(' ')[0] || child.tagName)).toEqual(['wiki-notice', 'sv-callout', 'BLOCKQUOTE']);
});
