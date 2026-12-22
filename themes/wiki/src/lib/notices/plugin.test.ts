/** Notices through the real pipeline, from parsing frontmatter to the index. */
import { runStages, STAGE_NAMES, type IndexEntry, type ProcessedFile } from '@svartz/core';
import { createCorePlugins } from '@svartz/plugins';
import { afterEach, expect, it, vi } from 'vitest';
import { extensions } from '../index.js';
import { contextOf, note } from '../pipeline.test.harness.js';
import { SECTION_NOTICES } from './notices.js';

/** Builds the index of `files`, mounted at `/wiki`, and answers it with the lists it left for the dashboard and every warning printed. */
async function build(files: ProcessedFile[], { reservedRoutes = [], theme }: { reservedRoutes?: string[]; theme?: object } = {}) {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const [extension] = extensions;
	const ctx = contextOf(files, {
		theme,
		mountPath: '/wiki',
		passwordGroups: { staff: { env: 'WIKI_STAFF' } },
		meta: { 'svartz:theme': { routes: extension!.routes }, 'svartz:protectionReady': true, reservedRoutes: new Set(reservedRoutes) }
	});
	const stages = STAGE_NAMES.slice(STAGE_NAMES.indexOf('parseFrontmatter'), STAGE_NAMES.indexOf('indexContent') + 1);
	await runStages([...createCorePlugins(), ...extension!.plugins!], ctx, stages);
	const lists = ctx.meta.get('svartz:noticeLists') as { title: string; href: string; count: number }[];
	return { index: ctx.index!, meta: ctx.meta, lists, warnings: warn.mock.calls.map(([message]) => String(message)) };
}

const sectionsOf = (entries: readonly IndexEntry[]) => Object.fromEntries(entries.map(({ slug, properties }) => [slug, properties[SECTION_NOTICES]]));

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

it('publishes a list for each shipped notice, empty ones too, and counts the pages that carry it', async () => {
	const { index, lists, warnings } = await build([note('Vessa.md', 'notices: [stub]'), note('Harbour.md', 'title: Harbour', '> [!stub]\n\n> [!outdated] Old prices')]);
	expect(lists).toEqual([
		{ title: 'Stub', href: '/wiki/notices/stub/', count: 2 },
		{ title: 'Outdated', href: '/wiki/notices/outdated/', count: 1 },
		{ title: 'Disputed', href: '/wiki/notices/disputed/', count: 0 },
		{ title: 'Needs sources', href: '/wiki/notices/needs-sources/', count: 0 },
		{ title: 'Ongoing', href: '/wiki/notices/ongoing/', count: 0 }
	]);
	expect(index.routes.all).toEqual(expect.arrayContaining(lists.map(({ href }) => href)));
	expect(warnings).toEqual([]);
});

it("lists a notice on the vault's own page for it", async () => {
	const { lists } = await build([note('notices/Ongoing war.md', 'title: At war\ntone: caution'), note('notices/stub.md', 'title: Seedling'), note('Vessa.md', 'notices: [ongoing-war, stub]')]);
	expect(lists).toContainEqual({ title: 'At war', href: '/wiki/notices/ongoing-war/', count: 1 });
	expect(lists).toContainEqual({ title: 'Seedling', href: '/wiki/notices/stub/', count: 1 });
	expect(lists).toHaveLength(6);
});

it('finds the notices on sections at any depth, and none in code, comments or the pages it embeds', async () => {
	const { index } = await build([
		note('Deep.md', 'title: Deep', '> Quoted\n>\n> > [!Needs-Sources]\n> > Who says?'),
		note('Quoting.md', 'title: Quoting', '```md\n> [!stub]\n```\n\n`> [!stub]`\n\n%%\n> [!stub]\n%%\n\n> [!warning]\n> Not a notice.'),
		note('Embedding.md', 'title: Embedding', '![[Deep]]')
	]);
	expect(sectionsOf(index.entries)).toEqual({ deep: ['needs-sources'], quoting: undefined, embedding: undefined });
});

it('warns with the page for each mistake, and still builds', async () => {
	const { index, warnings } = await build([note('notices/raid.md', 'tone: loud'), note('Vessa.md', 'notices: [stubb]')]);
	expect(warnings).toEqual([
		'[svartz:theme-wiki] notices/raid.md: field "tone" expected one of info, caution, critical, got "loud"',
		expect.stringMatching(/^\[svartz:theme-wiki\] Vessa\.md: field "notices" names "stubb", which isn't a notice/)
	]);
	expect(index.entries).toHaveLength(2);
});

it("counts neither unpublished nor protected pages, and seals a protected page's section notices with it", async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const { index, lists, meta } = await build([
		note('Draft.md', 'draft: true\nnotices: [stub]'),
		note('Vault.md', 'password_group: staff\nnotices: [stub]', '> [!disputed]\n> Whose is it?'),
		note('notices/outdated.md', 'password_group: staff\ntext: Hidden.')
	]);
	expect(lists.map(({ title, count }) => [title, count])).toEqual([['Stub', 0], ['Disputed', 0], ['Needs sources', 0], ['Ongoing', 0]]);
	expect(JSON.stringify(index)).not.toMatch(/disputed"\]|Hidden/);
	const sealed = (meta.get('svartz:protectedEntries') as Map<string, IndexEntry[]>).get('staff')!;
	expect(sectionsOf(sealed).vault).toEqual(['disputed']);
});

it("sends a notice's own address to its note, wherever the note's URL is, and never over another page", async () => {
	const { index, lists } = await build([
		note('notices/Café.md', 'tone: info'),
		note('notices/Raids & wars.md', 'tone: info'),
		note('notices/stub.md', 'slug: stubs'),
		note('notices/a+b.md', 'tone: info'),
		note('notices/Taken.md', 'slug: a-b')
	]);
	expect(index.routes.redirects).toMatchObject({ '/wiki/notices/caf-/': '/wiki/notices/café/', '/wiki/notices/raids-wars/': '/wiki/notices/raids-and-wars/', '/wiki/notices/stub/': '/wiki/notices/stubs/' });
	expect(index.routes.redirects).not.toHaveProperty('/wiki/notices/a-b/');
	const reachable = new Set(index.routes.all);
	expect(lists.filter(({ href }) => !reachable.has(href) || index.routes.redirects[href])).toEqual([]);
	expect(reachable).toContain('/wiki/notices/caf-/');
});

it("gives up a list's address to a hidden note, says so in the build, and names it nowhere public", async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const { index, lists, warnings } = await build([note('Vessa.md', 'notices: [stub]'), note('notices/stub.md', 'password_group: staff\nhide_locked: true')]);
	expect(lists.map(({ title }) => title)).toEqual(['Outdated', 'Disputed', 'Needs sources', 'Ongoing']);
	expect(index.routes.theme).not.toContain('/wiki/notices/stub/');
	expect(warnings).toEqual([
		expect.stringMatching(/^\[svartz:theme-wiki\] notices\/stub\.md: is password-protected/),
		expect.stringMatching(/^\[svartz:theme-wiki\] notices\/stub\.md: has the address of the notice "stub"/)
	]);
});

it("says in the build which category a notice's list hides, when the vault puts categories in `notices/`", async () => {
	const { warnings } = await build([note('Vessa.md', 'tags: [stub, heroes]')], { theme: { routes: { tags: 'notices' } } });
	expect(warnings).toEqual([expect.stringMatching(/^\[svartz:theme-wiki\] \/wiki\/notices\/stub\/: lists the pages with the notice "stub"/)]);
});

it("leaves out a list whose address a host app's own route holds", async () => {
	const { lists } = await build([note('Vessa.md', 'title: Vessa')], { reservedRoutes: ['notices/stub'] });
	expect(lists.map(({ title }) => title)).toEqual(['Outdated', 'Disputed', 'Needs sources', 'Ongoing']);
});
