import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { expect, it } from 'vitest';
import SvartzVaultPage from './SvartzVaultPage.svelte';
import TagPage from './testing/TagPage.svelte';
import { artifacts, theme } from './testing/host';

/** A theme with a page of its own at the address of the fixture's hidden note, matched as the real resolver matches one. */
const runtimeTheme = {
	...theme,
	resolveRuntimeRoute: ({ pathname, slug }: { pathname: string; slug?: string }) => ({
		route: { id: 'list', pattern: pathname, component: { default: TagPage } },
		pathname,
		params: { slug },
		artifactKey: `pages/${slug}.svelte`
	})
};
const show = (pathname: string) => render(SvartzVaultPage, { pathname, runtimeTheme, artifacts } as never);

it("asks for a hidden note's password at its address, ahead of a page the theme has there", async () => {
	show('/work/hidden/');
	await expect.element(page.getByLabelText('Password')).toBeVisible();
	await expect.element(page.getByText('Tag page')).not.toBeInTheDocument();
});

it("shows the theme's page where no note is", async () => {
	show('/work/free/');
	await expect.element(page.getByText('Tag page')).toBeVisible();
	await expect.element(page.getByLabelText('Password')).not.toBeInTheDocument();
});
