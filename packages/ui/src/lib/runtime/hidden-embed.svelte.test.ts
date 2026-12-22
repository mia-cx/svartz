import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createProtectionSalt, deriveProtectionKey, sealProtectedPayload } from '@svartz/core';
import { afterEach, expect, it, vi } from 'vitest';
import Embed from '../content/Embed.svelte';
import { lockProtectedGroup } from './protected-client.js';
import SvartzVaultPage from './SvartzVaultPage.svelte';
import PageTitleNote from './testing/PageTitleNote.svelte';
import { artifacts, theme } from './testing/host';

const GROUP = 'vault:work:group:fixture';

afterEach(() => {
	lockProtectedGroup(GROUP);
	vi.unstubAllGlobals();
});

it("titles an embed of a hidden note once their group is unlocked, and one of a note that isn't unlocked not at all", async () => {
	const [listed] = artifacts.index.entries;
	const entries = [
		{ ...listed, slug: 'secret', href: '/work/secret/', path: 'secret.md', title: 'War' },
		{ ...listed, slug: 'siege', href: '/work/siege/', path: 'siege.md', title: 'The siege' }
	];
	// A compiled note's component: its body embeds both notes, each with a component that names its page.
	const js = `export function note0(anchor, { contentComponents: { embed, callout } }) {
		for (const target of ['siege', 'elsewhere']) {
			const place = anchor.parentNode.insertBefore(document.createComment(''), anchor);
			embed(place, { tag: 'div', attributes: {}, text: '', target, children: (inner) => callout(inner, {}) });
		}
	}`;
	const payload = { version: 1, notes: [{ slug: 'secret', exportName: 'note0' }], entries, search: [], graph: {}, js, css: '', assets: [], bridgeImports: [] };
	const salt = createProtectionSalt();
	const envelope = await sealProtectedPayload(await deriveProtectionKey('pass', salt), salt, GROUP, new TextEncoder().encode(JSON.stringify(payload)));
	vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(envelope), { status: 200 })));

	render(SvartzVaultPage, { pathname: '/work/secret/', runtimeTheme: theme, artifacts, contentComponents: { embed: Embed, callout: PageTitleNote } } as never);
	await page.getByLabelText('Password').fill('pass');
	await page.getByRole('button', { name: 'Unlock note' }).click();

	await expect.element(page.getByText('On: The siege')).toBeVisible();
	await expect.element(page.getByText('On: no title')).toBeVisible();
	// The hidden note joins no list.
	expect(artifacts.vault.entries.some(({ slug }) => slug === 'siege')).toBe(false);
});
