/** Typed pages through the real pipeline, from parsing frontmatter to the index. */
import { createVaultView, mergeProtectedIndex, runStages, type Index, type ProcessedFile, type ProtectedGroupPayload } from '@svartz/core';
import { createCorePlugins } from '@svartz/plugins';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extensions } from '../index.js';
import { contextOf, note, type BuildOptions } from '../pipeline.test.harness.js';
import { articleLists } from '../wiki.js';
import { fieldKindsWith, readFields, readPageTypes } from './index.js';

/** Afresh for each build, which parses the file in place. */
const placeType = () =>
	note('types/Place.md', 'defines: place\nfields:\n  ruler: { kind: link }\n  allies: { kind: links }\n  size: { kind: number }\n  flag: { kind: media }\n  image: { kind: media }');

/** Builds the index of `files` and answers it with every warning printed. */
async function build(files: ProcessedFile[], options?: BuildOptions) {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const ctx = contextOf(files, options);
	const plugins = [...createCorePlugins(), ...extensions.flatMap((extension) => extension.plugins ?? [])];
	await runStages(plugins, ctx, ['parseFrontmatter', 'filterUnpublished', 'allocateRoutes', 'resolveLinks', 'indexContent']);
	// Of the emitters, only this one reads a page's image; the others write to disk.
	await runStages(plugins.filter((plugin) => 'id' in plugin && plugin.id === 'core:emit-images'), ctx, ['emitArtifacts']);
	return { ctx, index: ctx.index!, warnings: warn.mock.calls.map(([message]) => String(message)) };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

it('counts link fields as backlinks, resolved as links in the body are, and never to an unpublished page', async () => {
	const { index, warnings } = await build([
		placeType(),
		note('places/Vessa.md', 'type: place\nruler: "[[Quill]]"\nallies: ["[[Harbour|the harbour]]", "[[Secret]]", "[[Quill]]"]', 'Home of [[Quill]].'),
		note('people/Quill.md', 'title: Harbourmaster Quill'),
		note('places/Harbour.md', 'title: Harbour'),
		note('places/Secret.md', 'draft: true')
	]);
	expect(index.backlinks['people/quill']).toEqual(['places/vessa']);
	expect(index.backlinks['places/harbour']).toEqual(['places/vessa']);
	const vessa = index.entries.find(({ slug }) => slug === 'places/vessa')!;
	expect(vessa.links.map(({ raw, href }) => [raw, href])).toEqual([
		['[[Quill]]', '/people/quill/'],
		['[[Harbour|the harbour]]', '/places/harbour/'],
		['[[Secret]]', null]
	]);
	expect(warnings).toEqual([]);
});

it("warns about a list from a type nobody defines, though the vault has no types", async () => {
	const { warnings } = await build([note('Atlas.md', 'type: anything\nnavboxes: [{ title: Atlas, from: place }]')]);
	expect(warnings).toEqual([expect.stringMatching(/Atlas\.md: field "navboxes" has a mistake in "Atlas": `from` names the page type "place", which no page/)]);
});

it('warns with the page and field for each mistake, and still builds', async () => {
	const { index, warnings } = await build([
		placeType(),
		note('places/Vessa.md', 'type: place\nsize: vast\nmotto: Keep it lit\nflag: vessa.svg\ninfobox: { rows: { Size: 9 } }'),
		note('places/Harbour.md', 'type: plaec')
	]);
	expect(warnings).toEqual([
		'[svartz:theme-wiki] places/Vessa.md: field "size" expected a number, got "vast"',
		'[svartz:theme-wiki] places/Vessa.md: field "motto" isn\'t a field of the page type "place"',
		expect.stringMatching(/^\[svartz:theme-wiki\] places\/Vessa\.md: has both `type: place` and `infobox:`/),
		expect.stringMatching(/^\[svartz:theme-wiki\] places\/Vessa\.md: field "flag" names the file "vessa\.svg"/),
		expect.stringMatching(/^\[svartz:theme-wiki\] places\/Harbour\.md: has the type "plaec"/)
	]);
	expect(index.entries).toHaveLength(3);
});

it('keeps an impossible date as its author wrote it, and names the page and the field', async () => {
	const { index, warnings } = await build([
		note('types/Book.md', 'defines: book\nfields:\n  released: { kind: date }'),
		note('Lanterns.md', 'type: book\nreleased: 2026-02-30')
	]);
	expect(warnings).toEqual(['[svartz:theme-wiki] Lanterns.md: field "released" expected a date such as 2026-08-01, got "2026-02-30"']);
	expect(index.entries.find(({ slug }) => slug === 'lanterns')!.properties.released).toBe('2026-02-30');
});

it('builds a typed page whose image is missing', async () => {
	const { index, warnings } = await build([placeType(), note('places/Vessa.md', 'type: place\nimage: vessa.png')]);
	expect(warnings).toEqual([expect.stringMatching(/places\/Vessa\.md: field "image" names the file "vessa\.png", which isn't published/)]);
	expect(index.entries.map(({ slug }) => slug)).toEqual(['places/vessa', 'types/place']);
});

it('leaves a preview field to the kind its type gives it', async () => {
	const type = note('types/Map.md', 'defines: map\nfields:\n  image: { kind: url }\n  cover: { kind: choice, options: [hard, soft] }');
	const { warnings } = await build([
		type,
		note('North.md', 'type: map\nimage: htps://example.com/map.png'),
		note('South.md', 'type: map\ncover: soft')
	]);
	expect(warnings).toEqual([expect.stringMatching(/^\[svartz:theme-wiki\] North\.md: field "image" expected a web address/)]);
});

it("warns about a missing preview image in a field the page's type doesn't define", async () => {
	const page = note('places/Vessa.md', 'type: place\nimage: https://i.example/vessa.png\nsocialImage: missing.png');
	const { warnings } = await build([placeType(), page]);
	expect(warnings).toEqual([expect.stringMatching(/^\[svartz:images\] places\/Vessa\.md: `socialImage` names "missing\.png"/)]);
});

it('finds a published file whose name is written percent-encoded', async () => {
	const map: ProcessedFile = { path: 'assets/Map #2.png', slug: 'assets/map-2', extension: '.png', content: '' };
	const page = note('places/Vessa.md', 'type: place\nflag: assets/Map%20%232.png', '![Map](/assets/Map%20%232.png)');
	const { index, warnings } = await build([placeType(), page, map]);
	expect([index.assets.map(({ path }) => path), warnings]).toEqual([['assets/Map #2.png'], []]);
});

it("warns when only a protected page publishes a public page's file", async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const flag: ProcessedFile = { path: 'flag.png', slug: 'flag', extension: '.png', content: '' };
	const locked = note('places/Vault.md', 'password_group: staff', '![](/flag.png)');
	const { warnings } = await build([placeType(), note('places/Vessa.md', 'type: place\nflag: flag.png'), locked, flag], {
		passwordGroups: { staff: { env: 'WIKI_STAFF' } },
		meta: { 'svartz:protectionReady': true }
	});
	expect(warnings).toEqual([expect.stringMatching(/places\/Vessa\.md: field "flag" names the file "flag\.png"/)]);
});

it('drops the image exemptions of page types that are gone from the last build', async () => {
	const stale = { 'svartz:checkedImages': new Map([['Vessa.md', new Set(['image'])]]) };
	const { warnings } = await build([note('Vessa.md', 'image: missing.png')], { meta: stale });
	expect(warnings).toEqual([expect.stringContaining('"missing.png"')]);
});

it('leaves renamed metadata out of the warnings, and publishes its names for the theme', async () => {
	const { index, warnings } = await build([placeType(), note('Vessa.md', 'type: place\nlabels: [city]')], { frontmatter: { tagsField: 'labels' } });
	expect(warnings).toEqual([]);
	expect(index.metadataFields).toContain('labels');
});

it('reads types from the folder `theme.typesFolder` names, and leaves `type` alone in a vault without any', async () => {
	const pages = () => [note('kinds/Place.md', 'defines: place\nfields: { ruler: { kind: link } }'), note('Vessa.md', 'type: place\nruler: "[[Quill]]"'), note('Quill.md', 'title: Quill')];
	expect((await build(pages(), { theme: { typesFolder: 'kinds' } })).index.backlinks.quill).toEqual(['vessa']);
	vi.restoreAllMocks();
	const { index, warnings } = await build(pages());
	expect([index.backlinks.quill, warnings]).toEqual([[], []]);
});

const artworkType = () =>
	note(
		'types/Artwork.md',
		[
			'defines: artwork',
			'fields:',
			'  image: { kind: media, required: true }',
			'  status: { kind: choice, options: [griefed, in progress], category: "{value} artworks" }',
			'  restorations: { kind: records, fields: { by: { kind: link }, proof: { kind: media } } }'
		].join('\n')
	);

it('files a page under the category its field gives, on the page a hand-written tag leads to', async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const { index } = await build(
		[
			artworkType(),
			note('Tide.md', 'type: artwork\nstatus: griefed\ntags: [ocean, griefed-artworks]\nimage: https://i.example/t.png'),
			note('Mural.md', 'type: artwork\nstatus: in progress'),
			note('Essay.md', 'tags: [Griefed artworks]'),
			note('Vault.md', 'type: artwork\nstatus: griefed\npassword_group: staff')
		],
		{ passwordGroups: { staff: { env: 'WIKI_STAFF' } }, meta: { 'svartz:protectionReady': true } }
	);
	expect(index.entries.filter(({ tags }) => tags.length > 0).map(({ slug, tags }) => [slug, tags])).toEqual([
		['essay', ['griefed-artworks']],
		['mural', ['in-progress-artworks']],
		['tide', ['ocean', 'griefed-artworks']]
	]);
	expect(index.tags).toEqual([
		{ slug: 'griefed-artworks', title: 'Griefed artworks', noteCount: 2, href: '/tags/griefed-artworks/' },
		{ slug: 'in-progress-artworks', title: 'In progress artworks', noteCount: 1, href: '/tags/in-progress-artworks/' },
		{ slug: 'ocean', title: 'ocean', noteCount: 1, href: '/tags/ocean/' }
	]);
	// Authored frontmatter is published as written.
	expect(index.entries.find(({ slug }) => slug === 'mural')!.properties.tags).toBeUndefined();
});

it("keeps a protected page's category out of the public index, and with the page", async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const meta = { 'svartz:protectionReady': true };
	const { index, ctx } = await build([artworkType(), note('Vault.md', 'type: artwork\nstatus: griefed\npassword_group: staff')], { passwordGroups: { staff: { env: 'WIKI_STAFF' } }, meta });
	expect(index.tags).toEqual([]);
	const sealed = ctx.meta.get('svartz:protectedEntries') as Map<string, { tags: string[] }[]>;
	expect(sealed.get('staff')!.map(({ tags }) => tags)).toEqual([['griefed-artworks']]);
});

it("counts a record's links as backlinks and checks its files, and builds when a required field is blank", async () => {
	const { index, warnings } = await build([artworkType(), note('Tide.md', 'type: artwork\nrestorations:\n  - { by: "[[Osu]]", proof: gone.png }'), note('Osu.md', '')]);
	expect(index.backlinks.osu).toEqual(['tide']);
	expect(warnings).toEqual([
		'[svartz:theme-wiki] Tide.md: field "image" is required, but left blank',
		expect.stringMatching(/Tide\.md: field "proof" names the file "gone\.png"/)
	]);
});

it('builds with page types that extend each other in a circle, and names them', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const files = [note('types/Raid.md', 'defines: raid\nextends: conflict'), note('types/Conflict.md', 'defines: conflict\nextends: raid')];
	await build(files);
	expect(warn.mock.calls).toEqual([[expect.stringMatching(/^\[svartz:theme-wiki\] types\/Raid\.md: .*conflict → raid → conflict/)]]);
});

it('files pages that link to one page together, by its title, however they spell the link', async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const type = note('types/Artwork.md', 'defines: artwork\nfields:\n  alliance: { kind: link, category: "{value} artworks" }');
	const artwork = (name: string, link: string) => note(`${name}.md`, `type: artwork\nalliance: "[[${link}]]"`);
	const { index } = await build(
		[
			type,
			note('alliances/osu.md', 'title: The Osu! circle\naliases: [Circle]'),
			note('alliances/Plain.md', ''),
			note('alliances/Vault.md', 'title: Staff only\npassword_group: staff'),
			...[artwork('A', 'osu'), artwork('B', 'Circle'), artwork('C', 'alliances/osu|them'), artwork('D', 'Plain'), artwork('E', 'Nobody'), artwork('F', 'Vault')]
		],
		{ passwordGroups: { staff: { env: 'WIKI_STAFF' } }, meta: { 'svartz:protectionReady': true } }
	);
	expect(index.tags.map(({ title, noteCount }) => [title, noteCount])).toEqual([
		['Nobody artworks', 1],
		['Plain artworks', 1],
		['The Osu! circle artworks', 3],
		// What a protected page is called stays with it; this is what the public page wrote.
		['Vault artworks', 1]
	]);
});

it("reads a category's title typed as a tag as that category, punctuation and all", async () => {
	const type = note('types/Guide.md', 'defines: guide\nfields:\n  level: { kind: text, category: "{value} guides" }');
	const { index } = await build([type, note('A.md', 'type: guide\nlevel: Beginner’s'), note('B.md', 'tags: ["#Beginner’s guides", c++]'), note('C.md', 'type: guide\nlevel: C')]);
	expect(index.tags.map(({ slug, noteCount }) => [slug, noteCount])).toEqual([['beginner-s-guides', 2], ['c-guides', 1], ['c++', 1]]);
});

it("keeps a hand-written category at one address when another page's field changes", async () => {
	const pages = (status: string) => [artworkType(), note('Tide.md', `type: artwork\nstatus: ${status}`), note('Essay.md', 'tags: [Griefed artworks, c++]')];
	const essay = async (status: string) => (await build(pages(status))).index.entries.find(({ slug }) => slug === 'essay')!.tags;
	expect(await essay('griefed')).toEqual(['griefed-artworks', 'c++']);
	vi.restoreAllMocks();
	expect(await essay('in progress')).toEqual(['griefed-artworks', 'c++']);
	vi.restoreAllMocks();
	const { index } = await build(pages('in progress'));
	expect(index.tags.find(({ slug }) => slug === 'griefed-artworks')).toMatchObject({ title: 'Griefed artworks', noteCount: 1 });
	vi.restoreAllMocks();
	// A vault whose types give no categories keeps the tag pages it has.
	expect((await build([placeType(), note('Essay.md', 'tags: [Old maps]')])).index.tags.map(({ slug }) => slug)).toEqual(['old maps']);
});

it('adds to the categories another plugin gave a page', async () => {
	const { index } = await build([artworkType(), { ...note('Tide.md', 'type: artwork\nstatus: griefed'), categories: ['Featured'] }]);
	expect(index.tags.map(({ slug }) => slug)).toEqual(['featured', 'griefed-artworks']);
});

/** The lists on the page `slug`, as titles, under the deployment base a site may have. */
function listsOn(index: Index, slug: string) {
	const vault = createVaultView(index, 'wiki', '/base');
	return articleLists(vault.note(slug)!.entry, vault).map(({ title, groups }) => [title, groups.flatMap(({ pages }) => pages.map((page) => page.title))]);
}

it('lists published pages only, and a protected one once the reader has unlocked it', async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const { index, ctx, warnings } = await build(
		[
			note('types/Alliance.md', 'defines: alliance\nnavboxes:\n  - { title: Artworks, from: artwork, via: alliance }\n  - { title: All artworks, from: artwork }\n  - { title: Colours, from: colour }'),
			note('types/Artwork.md', 'defines: artwork\nfields: { alliance: { kind: link } }'),
			note('types/Mural.md', 'defines: mural\nextends: artwork'),
			note('types/Colour.md', 'defines: colour'),
			note('Osu.md', 'type: alliance\naliases: [Circle]'),
			note('Tide.md', 'title: Tide\ntype: artwork\nalliance: "[[Osu]]"'),
			note('Wall.md', 'title: Wall\ntype: mural\nalliance: "[[Circle]]"'),
			note('Essay.md', '', 'About [[Osu]].'),
			note('Draft.md', 'title: Draft\ntype: artwork\nalliance: "[[Osu]]"\ndraft: true'),
			note('Private.md', 'title: Private\ntype: artwork\nalliance: "[[Osu]]"\nprivate: true'),
			note('Vault.md', 'title: Vault\ntype: artwork\nalliance: "[[Osu]]"\npassword_group: staff'),
			note('Hidden.md', 'title: Hidden\ntype: artwork\nalliance: "[[Osu]]"\npassword_group: staff\nhide_locked: true')
		],
		{ passwordGroups: { staff: { env: 'WIKI_STAFF' } }, meta: { 'svartz:protectionReady': true } }
	);
	expect(warnings).toEqual([]);
	expect(listsOn(index, 'osu')).toEqual([['Artworks', ['Tide', 'Wall']], ['All artworks', ['Tide', 'Wall']]]);
	const entries = (ctx.meta.get('svartz:protectedEntries') as Map<string, Index['entries']>).get('staff')!;
	const listed = entries.filter(({ slug }) => slug === 'vault');
	const unlocked = { entries, search: listed.map(({ slug }) => ({ slug })), graph: { vault: ['osu'] } } as unknown as ProtectedGroupPayload;
	expect(listsOn(mergeProtectedIndex(index, [unlocked]), 'osu')).toEqual([['Artworks', ['Tide', 'Vault', 'Wall']], ['All artworks', ['Tide', 'Vault', 'Wall']]]);
});

it('warns about a list with a mistake, on a type and on a page, and still builds', async () => {
	const { warnings } = await build([
		note('types/Place.md', 'defines: place\nfields: { ruler: { kind: link } }\nnavboxes:\n  - { title: Places, from: plaec }'),
		note('Atlas.md', 'navboxes:\n  - { title: Rulers, from: place, via: king }')
	]);
	expect(warnings).toEqual([
		'[svartz:theme-wiki] Atlas.md: field "navboxes" has a mistake in "Rulers": `via` names "king", which isn\'t a field of "place"',
		expect.stringMatching(/types\/Place\.md: field "navboxes" has a mistake in "Places": `from` names the page type "plaec"/)
	].sort((left) => (String(left).includes('types') ? 1 : -1)));
});

it('gives a category called Index an address of its own', async () => {
	const type = note('types/Note.md', 'defines: note\nfields:\n  topic: { kind: text, category: "Research notes / {value}" }\n  shelf: { kind: text, category: "{value}" }');
	const { index } = await build([type, note('A.md', 'type: note\ntopic: Index\nshelf: Index'), note('B.md', 'tags: [Research notes, Research notes / Index]')]);
	const hrefs = index.tags.map(({ href }) => href);
	expect(index.tags.map(({ title, noteCount }) => [title, noteCount]).sort()).toEqual([['Index', 1], ['Research notes / Index', 2], ['Research notes', 1]]);
	expect(new Set([...hrefs, '/tags/']).size).toBe(4);
});

it("doesn't head a group with a locked or hidden page's title", async () => {
	vi.stubEnv('WIKI_STAFF', 'secret');
	const { index, ctx } = await build(
		[
			note('types/Artwork.md', 'defines: artwork\nfields: { alliance: { kind: link } }'),
			note('All.md', 'navboxes: [{ title: Artworks, from: artwork, groupBy: alliance }]'),
			note('Tide.md', 'title: Tide\ntype: artwork\nalliance: "[[osu]]"'),
			note('Wall.md', 'title: Wall\ntype: artwork\nalliance: "[[ring]]"'),
			note('osu.md', 'title: Secret name\npassword_group: staff'),
			note('ring.md', 'title: Hidden name\npassword_group: staff\nhide_locked: true')
		],
		{ passwordGroups: { staff: { env: 'WIKI_STAFF' } }, meta: { 'svartz:protectionReady': true } }
	);
	const headings = (shown: Index) => {
		const vault = createVaultView(shown, 'wiki');
		return articleLists(vault.note('all')!.entry, vault).flatMap(({ groups }) => groups.map(({ heading }) => heading));
	};
	expect(headings(index)).toEqual(['Osu', 'Ring']);
	// A hidden note keeps its title even from readers who have unlocked its group.
	const entries = (ctx.meta.get('svartz:protectedEntries') as Map<string, Index['entries']>).get('staff')!;
	const unlocked = { entries, search: [{ slug: 'osu' }], graph: {} } as unknown as ProtectedGroupPayload;
	expect(headings(mergeProtectedIndex(index, [unlocked]))).toEqual(['Ring', 'Secret name']);
});

it('warns when two categories share an address, and names both', async () => {
	const type = note('types/Guide.md', 'defines: guide\nfields:\n  language: { kind: choice, options: [C++, C#, Go], category: "{value} guides" }');
	const guide = (name: string, language: string) => note(`${name}.md`, `type: guide\nlanguage: ${language}`);
	// The same title in another case is the same category.
	const { warnings } = await build([type, guide('A', 'C++'), guide('B', '"C#"'), guide('D', 'C++'), guide('E', 'Go'), note('F.md', 'tags: [go guides]')]);
	expect(warnings).toEqual(['[svartz:index] The categories "C++ guides" and "C# guides" share the address /tags/c-guides/, so one page lists both']);
});

it("gives a notice's page and a page type's page none of a type's lists", async () => {
	const { index } = await build([
		note('types/Place.md', 'defines: place\ntype: place\nnavboxes: [{ title: Places, from: place }]'),
		note('notices/Flooded.md', 'title: Flooded\ntone: caution\ntype: place\nnavboxes: [{ title: Dry places, from: place }]'),
		note('Vessa.md', 'title: Vessa\ntype: place')
	]);
	const titles = (slug: string) => listsOn(index, slug).map(([title]) => title);
	expect(titles('vessa')).toEqual(['Places']);
	expect(titles('types/place')).toEqual([]);
	// A list of its own is the notice's to have.
	expect(titles('notices/flooded')).toEqual(['Dry places']);
});

describe('kinds from plugins', () => {
	const route = {
		name: 'route',
		describe: () => 'Where it runs',
		parse: (raw: unknown) => ({ ok: true, value: new URL(String(raw)) }),
		links: ({ hash }: URL) => [{ raw: `[[${hash.slice(1)}]]`, target: hash.slice(1) }]
	};
	const type = () => note('types/Line.md', 'defines: line\nfields:\n  route: { kind: route }');

	it('counts their links as backlinks, and warns about a value they throw on', async () => {
		const { index, warnings } = await build(
			[type(), note('Coast.md', 'type: line\nroute: https://map.example/#Harbour'), note('Night.md', 'type: line\nroute: nowhere'), note('Harbour.md', 'title: Harbour')],
			{ fieldKinds: [{ plugin: 'transit', kind: route }] }
		);
		expect(index.backlinks.harbour).toEqual(['coast']);
		expect(warnings).toEqual([expect.stringMatching(/^\[svartz:theme-wiki\] Night\.md: field "route" made its kind fail: Invalid URL/)]);
	});

	it('reads a kind that is a class instance', async () => {
		class Route {
			#base = 'https://map.example/';
			name = 'route';
			describe() {
				return `A stop on ${this.#base}`;
			}
			parse(raw: unknown) {
				return { ok: true, value: new URL(String(raw), this.#base) };
			}
			links({ hash }: URL) {
				return [{ raw: `[[${hash.slice(1)}]]`, target: hash.slice(1) }];
			}
		}
		const fieldKinds = [{ plugin: 'transit', kind: new Route() }];
		const { index, warnings } = await build([type(), note('Coast.md', 'type: line\nroute: "#Harbour"'), note('Harbour.md', 'title: Harbour')], { fieldKinds });
		expect([index.backlinks.harbour, warnings]).toEqual([['coast'], []]);
		expect(fieldKindsWith(fieldKinds).get('route')!.describe(undefined)).toBe('A stop on https://map.example/');
	});

	const fail = () => {
		throw new Error('Out of service');
	};
	it.each([
		['links', { links: fail }, 'Coast.md'],
		['attachment', { attachment: fail }, 'Coast.md'],
		['text', { text: fail }, 'Coast.md'],
		['records', { records: fail }, 'Coast.md'],
		['settings', { settings: fail }, 'types/Line.md'],
		['options', { options: fail }, 'types/Line.md'],
		['fields', { fields: fail }, 'types/Line.md'],
		['describe', { describe: fail }, 'types/Line.md']
	])('warns, and shows the value as text, when a kind throws in %s', async (_, broken, path) => {
		const fieldKinds = [{ plugin: 'transit', kind: { ...route, ...broken } }];
		const page = note('Coast.md', 'type: line\nroute: https://map.example/#Harbour');
		const { index, warnings } = await build([type(), page], { fieldKinds });
		expect(warnings).toEqual([expect.stringContaining(`${path}: field "route" made its kind fail: Out of service`)]);
		const { types } = readPageTypes(index.entries, { kinds: fieldKindsWith(fieldKinds) });
		const line = types.get('line')!;
		expect(line.fields.map(({ kind, settings }) => kind.describe(settings))).toEqual([path === 'types/Line.md' ? 'Text' : 'Where it runs']);
		expect(readFields(line, page.frontmatter!)[0]!.text).toBe('https://map.example/#Harbour');
	});

	it('builds when a method throws only the second time', async () => {
		const seen = new Set<unknown>();
		const once = (what: unknown) => (seen.has(what) ? fail() : seen.add(what));
		const kind = { ...route, describe: () => (once('describe'), 'Where it runs'), links: (value: URL) => (once(value), route.links(value)) };
		const fieldKinds = [{ plugin: 'transit', kind }];
		const { index } = await build([type(), note('Coast.md', 'type: line\nroute: https://map.example/#Harbour')], { fieldKinds });
		seen.clear();
		const line = readPageTypes(index.entries, { kinds: fieldKindsWith(fieldKinds) }).types.get('line')!;
		expect(line.fields[0]!.kind.describe(undefined)).toBe('route');
	});

	describe('whose values only the plugin understands', () => {
		/** `52.36, 4.88`, with any digits. */
		const place = {
			name: 'place',
			describe: () => 'A place',
			parse: (raw: unknown) => {
				const [latitude, longitude] = String(raw).split(',').map(Number);
				return { ok: true, value: { latitude, longitude } };
			}
		};
		const inWords = { ...place, text: ({ latitude }: { latitude: number }) => (latitude > 50 ? 'North' : 'South') };
		const shownBy = async (kind: object, navbox: string) => {
			const fieldKinds = [{ plugin: 'atlas', kind }];
			const museums = note('types/Museum.md', 'defines: museum\nfields:\n  where: { kind: place, category: "{value} museums" }');
			const { index, warnings } = await build(
				[
					museums,
					note('Dam.md', 'type: museum\nwhere: 52.36, 4.88'),
					note('Eye.md', 'type: museum\nwhere: 52.360, 4.88'),
					note('Fort.md', 'type: museum\nwhere: 12.5, 9'),
					note('All.md', `navboxes:\n  - { title: Museums, from: museum, ${navbox} }`)
				],
				{ fieldKinds }
			);
			const vault = createVaultView(index, 'wiki', '', fieldKinds);
			const [list] = articleLists(vault.note('all')!.entry, vault);
			return { warnings, tags: index.tags.map(({ title }) => title), groups: list?.groups.map(({ heading, pages }) => [heading, pages.map(({ slug }) => slug)]) };
		};

		it('files, groups, orders and finds pages by the text the kind gives', async () => {
			expect(await shownBy({ ...inWords, options: () => ['South', 'North'] }, 'groupBy: where')).toEqual({
				warnings: [],
				tags: ['North museums', 'South museums'],
				groups: [['South', ['fort']], ['North', ['dam', 'eye']]]
			});
			expect((await shownBy(inWords, 'sortBy: where, order: descending')).groups).toEqual([[undefined, ['fort', 'dam', 'eye']]]);
			// A number that has words is ordered by them, as it's grouped and found.
			const latitude = { name: 'place', describe: () => 'A latitude', parse: (raw: unknown) => ({ ok: true, value: Number.parseFloat(String(raw)) }), text: (value: number) => (value > 50 ? 'North' : 'South') };
			expect((await shownBy(latitude, 'sortBy: where')).groups).toEqual([[undefined, ['dam', 'eye', 'fort']]]);
			// With blank words it stays a number: 1.12 comes before 1.2, which text puts the other way round.
			const unnamed = { ...latitude, parse: (raw: unknown) => ({ ok: true, value: Number.parseFloat(String(raw)) > 50 ? 1.12 : 1.2 }), text: () => ' ' };
			expect((await shownBy(unnamed, 'sortBy: where')).groups).toEqual([[undefined, ['dam', 'eye', 'fort']]]);
			expect((await shownBy(inWords, 'where: { where: "60, 1" }')).groups).toEqual([[undefined, ['dam', 'eye']]]);
		});

		it.each([
			['gives no text', place],
			['gives blank text', { ...place, text: () => ' ' }],
			['reads values that are blank as text', { ...place, parse: () => ({ ok: true, value: new Date(Number.NaN) }) }],
			['reads values without properties', { ...place, parse: (raw: unknown) => ({ ok: true, value: new Map([[raw, raw]]) }) }]
		])('uses what the page wrote when the kind %s', async (_, kind) => {
			expect(await shownBy(kind, 'groupBy: where')).toEqual({
				warnings: [],
				tags: ['12.5, 9 museums', '52.36, 4.88 museums', '52.360, 4.88 museums'],
				groups: [['12.5, 9', ['fort']], ['52.36, 4.88', ['dam']], ['52.360, 4.88', ['eye']]]
			});
			expect((await shownBy(kind, 'where: { where: "12.5, 9" }')).groups).toEqual([[undefined, ['fort']]]);
		});

		it('warns when what should be text is something else', async () => {
			const { warnings, tags } = await shownBy({ ...place, text: () => ({}) }, 'groupBy: where');
			expect(tags).toEqual([]);
			expect(warnings).toContainEqual(expect.stringContaining('Dam.md: field "where" made its kind fail: `text` must give a string'));
		});
	});

	it('fills a list through their links', async () => {
		const fieldKinds = [{ plugin: 'transit', kind: route }];
		const harbour = note('Harbour.md', 'navboxes: [{ title: Lines, from: line, via: route }]');
		const { index, warnings } = await build([type(), harbour, note('Coast.md', 'type: line\nroute: https://map.example/#Harbour')], { fieldKinds });
		const vault = createVaultView(index, 'wiki', '', fieldKinds);
		const [lines] = articleLists(vault.note('harbour')!.entry, vault);
		expect([lines?.groups[0]!.pages.map(({ slug }) => slug), warnings]).toEqual([['coast'], []]);
	});

	it.each([
		['a built-in name', { ...route, name: 'date' }, /Plugin "transit" registers the field kind "date", which the wiki theme already has/],
		['a file without a kind', undefined, /Plugin "transit" registers a field kind whose file doesn't default-export one/]
	])('fails the build on %s', async (_, kind, message) => {
		await expect(build([type()], { fieldKinds: [{ plugin: 'transit', kind }] })).rejects.toThrow(message);
	});
});
