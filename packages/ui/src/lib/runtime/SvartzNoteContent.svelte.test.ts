import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createProtectionSalt, deriveProtectionKey, sealProtectedPayload } from '@svartz/core';
import { afterEach, expect, it, vi } from 'vitest';
import SvartzNoteContent from './SvartzNoteContent.svelte';
import SvartzRuntimePage from './SvartzRuntimePage.svelte';
import { noteStylesheets } from './note-stylesheets.js';
import { lockProtectedGroup } from './protected-client.js';
import { artifacts } from './testing/host';
import HostCallout from './testing/HostCallout.svelte';

const groupId = 'vault:work:group:fixture';

afterEach(() => {
	lockProtectedGroup(groupId);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('renders a plain note body without the theme layout', async () => {
	for (const pathname of ['/work/plain/', '/work/plain']) {
		const { container } = render(SvartzNoteContent, { pathname, stylesheets: [] });
		await expect.element(page.getByText('Plain body')).toBeVisible();
		expect(container.textContent).not.toContain('THEME LAYOUT');
		container.remove();
	}
});

it('marks the note body for prose styles and previews', async () => {
	const { container } = render(SvartzNoteContent, {
		pathname: '/work/plain/',
		stylesheets: []
	});
	await expect.element(page.getByText('Plain body')).toBeVisible();
	const body = container.querySelector('.sv-prose[data-sv-preview][data-clarity-mask="true"]');
	expect(body?.textContent).toContain('Plain body');
	// base.css leaves the host page's own html and body styles alone while this marker is on the page.
	expect(body?.closest('[data-svartz-note-content]')).not.toBeNull();
});

it('marks a note body with its slug for plugins, and leaves a protected note unmarked', async () => {
	const marked = () =>
		[...document.querySelectorAll<HTMLElement>('[data-svartz-note]')].map((element) => element.dataset.svartzNote);
	const plain = render(SvartzNoteContent, { pathname: '/work/plain/', stylesheets: [] });
	await expect.element(page.getByText('Plain body')).toBeVisible();
	expect(marked()).toEqual(['plain']);
	plain.unmount();

	render(SvartzNoteContent, { pathname: '/work/secret/', stylesheets: [] });
	await expect.element(page.getByRole('button', { name: 'Unlock note' })).toBeVisible();
	expect(marked()).toEqual([]);
});

it('uses theme content components and lets host overrides win their slot', async () => {
	const theme = render(SvartzNoteContent, { pathname: '/work/callouts/', stylesheets: [] });
	await expect.element(page.getByText('Callout body')).toBeVisible();
	expect(theme.container.querySelector('[data-callout][data-owner="theme"]')).toBeTruthy();
	expect(theme.container.querySelector('[data-embed][data-owner="theme"]')).toBeTruthy();
	theme.unmount();

	const host = render(SvartzNoteContent, {
		pathname: '/work/callouts/',
		stylesheets: [],
		contentComponents: { callout: HostCallout }
	});
	await expect.element(page.getByText('Callout body')).toBeVisible();
	expect(host.container.querySelector('[data-callout][data-owner="host"]')).toBeTruthy();
	expect(host.container.querySelector('[data-callout][data-owner="theme"]')).toBeNull();
	expect(host.container.querySelector('[data-embed][data-owner="theme"]')).toBeTruthy();
});

it('shows the unlock form for a protected note inside the clarity mask', async () => {
	const { container } = render(SvartzNoteContent, {
		pathname: '/work/secret/',
		stylesheets: []
	});
	await expect.element(page.getByLabelText('Password')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Unlock note' })).toBeVisible();
	expect(container.querySelector('[data-clarity-mask="true"] form')).toBeTruthy();
	expect(container.textContent).not.toContain('Locked shell');
});

it('renders the decrypted note body after unlocking', async () => {
	const salt = createProtectionSalt();
	const key = await deriveProtectionKey('correct-password', salt);
	const payload = {
		version: 1,
		notes: [{ slug: 'secret', exportName: 'note0' }],
		entries: [],
		search: [],
		graph: {},
		js: "export function note0(anchor) { const p = document.createElement('p'); p.textContent = 'Unlocked body'; anchor.before(p); }",
		css: '',
		assets: [],
		bridgeImports: []
	};
	const envelope = await sealProtectedPayload(
		key,
		salt,
		groupId,
		new TextEncoder().encode(JSON.stringify(payload))
	);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(JSON.stringify(envelope), { status: 200 }))
	);

	render(SvartzNoteContent, { pathname: '/work/secret/', stylesheets: [] });
	await page.getByLabelText('Password').fill('correct-password');
	await page.getByRole('button', { name: 'Unlock note' }).click();
	await expect.element(page.getByRole('button', { name: 'Lock note' })).toBeVisible();
	expect(page.getByLabelText('Password').query()).toBeNull();
	await expect.element(page.getByText('Unlocked body')).toBeVisible();
});

it('fetches the sealed payload under the deployment base Svartz generated', async () => {
	const fetchPayload = vi.fn(async () => new Response('{}', { status: 404 }));
	vi.stubGlobal('fetch', fetchPayload);
	artifacts.deploymentBasePath = '/site';
	try {
		render(SvartzNoteContent, { pathname: '/work/secret/', stylesheets: [] });
		await page.getByLabelText('Password').fill('any-password');
		await page.getByRole('button', { name: 'Unlock note' }).click();
		await expect.poll(() => fetchPayload.mock.calls.at(0)?.at(0)).toBe('/site/work/secret.json');
	} finally {
		artifacts.deploymentBasePath = '';
	}
});

it('mounts browser resources only while a note renders', async () => {
	const mount = vi.spyOn(artifacts, 'mountBrowserResources');
	const nonNote = render(SvartzNoteContent, {
		pathname: '/work/tags/demo/',
		stylesheets: []
	});
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(mount).not.toHaveBeenCalled();
	nonNote.unmount();

	render(SvartzNoteContent, { pathname: '/work/plain/', stylesheets: [] });
	await expect.poll(() => mount.mock.calls.length).toBe(1);
	// Scripts get the note body, the page's content renderer, and no forms from a theme that has none.
	expect(mount.mock.calls[0]).toEqual([
		'/work/plain/',
		document.querySelector('[data-svartz-note="plain"]'),
		expect.any(Function),
		undefined
	]);
});

it('mounts browser resources for each note on a page with its own body', async () => {
	const mount = vi.spyOn(artifacts, 'mountBrowserResources');
	render(SvartzNoteContent, { pathname: '/work/plain/', stylesheets: [] });
	render(SvartzNoteContent, { pathname: '/work/callouts/', stylesheets: [] });
	await expect.poll(() => mount.mock.calls.length).toBe(2);
	expect(
		mount.mock.calls.map(([pathname, note]) => [pathname, note?.dataset.svartzNote]).sort()
	).toEqual([
		['/work/callouts/', 'callouts'],
		['/work/plain/', 'plain']
	]);
});

it('renders nothing for non-note pathnames', async () => {
	for (const pathname of ['/work/tags/demo/', '/elsewhere/']) {
		const { container, unmount } = render(SvartzNoteContent, {
			pathname,
			stylesheets: ['/_app/immutable/assets/shared.css']
		});
		await Promise.resolve();
		expect(container.textContent?.trim() ?? '').toBe('');
		unmount();
	}
	expect(
		[...document.head.querySelectorAll('link[rel="stylesheet"]')].map((link) =>
			link.getAttribute('href')
		)
	).toEqual([]);
});

it('links the stylesheets its route computed in load', async () => {
	// Production `hostStylesheets` is empty in the browser; page data carries the SSR
	// list through hydration, which is why the component takes it as a prop.
	expect(await noteStylesheets('/work/callouts/')).toEqual([]);

	render(SvartzNoteContent, {
		pathname: '/work/callouts/',
		stylesheets: ['/_app/immutable/assets/shared.css', '/_app/immutable/assets/callouts.css']
	});
	await expect.element(page.getByText('Callout body')).toBeVisible();
	const hrefs = [...document.head.querySelectorAll('link[rel="stylesheet"]')].map((link) =>
		link.getAttribute('href')
	);
	expect(hrefs).toContain('/_app/immutable/assets/shared.css');
	expect(hrefs).toContain('/_app/immutable/assets/callouts.css');
});

it('keeps the host page flag after the note body goes, until a theme page renders', async () => {
	const root = document.documentElement;
	delete root.dataset.svartzHostPage;
	const note = render(SvartzNoteContent, { pathname: '/work/plain/', stylesheets: [] });
	await expect.element(page.getByText('Plain body')).toBeVisible();
	note.unmount();
	// base.css stays loaded after client navigation, so the host's next page must stay unstyled by it.
	expect(root.dataset.svartzHostPage).toBe('');

	const theme = render(SvartzRuntimePage, { pathname: '/work/plain/' });
	await expect.element(page.getByText('Plain body')).toBeVisible();
	expect(root.dataset.svartzHostPage).toBeUndefined();
	theme.unmount();
});
