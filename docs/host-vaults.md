# Multiple vaults in one SvelteKit host

Place vaults in the host's `svartz.config.ts` with separate `mountPath` values. The host keeps its own SvelteKit routes and adapter.

Svartz also loads `.mjs` and `.js` config files. Calls to `loadConfig` in the same process pick up edits to `.mjs`, ESM `.js`, and `.ts` files. An ESM `.js` config follows its nearest `package.json` with `"type": "module"`.

```ts
import { defineConfig } from '@svartz/config';

export default defineConfig({
  version: '1.0.0',
  vaults: [
    { id: 'journal', path: './content/journal', mountPath: '/journal', target: { type: 'host' } },
    { id: 'work', path: './content/work', mountPath: '/work', target: { type: 'host' } }
  ]
});
```

`svartz build` composes every host vault into one SvelteKit build. `svartz dev` serves them in one process. `--vault <id>` still validates the named vault, but a host build includes all host vaults because they share one output. A vault with any other target in the same config builds on its own with the app Svartz ships, as it would in a project without an app, and `--vault <id>` builds just that one. `npx svartz init` adds the Svartz catchall if the app has none. It preserves an existing catchall and all manual routes. A manual route such as `src/routes/journal/about/+page.svelte` takes priority over the vault page at that URL.

Each vault gets its own theme, publication filter, generated artifacts, and asset URL namespace. A file named `image.png` in both vaults is served at `/journal/image.png` and `/work/image.png`. Overlapping mounts, including `/` beside `/journal`, fail config loading. Output roots must also stay separate, even when an existing or dangling symlink makes two configured paths point to the same directory. Filesystem failures while checking those roots return a tagged `VaultBuildRootResolutionFailed` error.

The generated `virtual:svartz/host` module exposes `vaults`, combined `routes`, `resolveHostVault(pathname)`, and `prepareHostVault(pathname)`. `vaults` holds each mount's published index and site settings for route lookup and opt-in discovery. Runtime artifacts and theme code load only when `prepareHostVault` selects that mount. The default catchall uses `routes` for redirects and 404s, then awaits `prepareHostVault` before rendering. If a custom route renders `SvartzRuntimePage`, call `prepareHostVault` in its universal `load` too, using the pathname after removing SvelteKit's deployment base. This prepares lazy theme components for both server rendering and client hydration. Hosts can import `virtual:svartz/artifacts` for a single-vault build or use the registry to select a vault in a composed build. See the [published vault view](vault-view.md) for typed note data.

### Index-only hosts

A host that lists notes or links their published Markdown, and never renders a Svartz page, imports `virtual:svartz/index` instead. It exports `vaults`, one record per host vault in config order, each with `id`, `mountPath`, `basePath`, the published `index`, and `siteConfig`. It imports no page runtime or theme, so the host compiles none of Svartz's Svelte code. Entry hrefs start at the app root; prefix them with `basePath`, SvelteKit's `paths.base`.

```svelte
<!-- src/routes/+page.svelte -->
<script lang="ts">
  import { vaults } from 'virtual:svartz/index';
  const course = vaults.find((vault) => vault.id === 'course')!;
</script>

{#each course.index.entries as entry}
  <a href={course.basePath + entry.markdownHref}>{entry.title}</a>
{/each}
```

`markdownHref` is set for every public note unless the vault turns `discovery.llms` off. This is the supported way into a SvelteKit 3 host: `svartz build` builds, prerenders, and adapts it.

During `svartz dev`, edits to a local workspace theme rebuild that theme package before the host restarts. This keeps package exports pointing at `dist` in sync with source edits.

Each vault can emit its own RSS feed and sitemap. A host can also select vaults for a combined feed or sitemap in a manual SvelteKit route. See [feeds, sitemaps, and llms.txt](discovery.md).

When the CLI builds one local workspace theme, its source manifest supplies build plugins and its source path overrides the packaged theme in both SvelteKit build phases. Published themes use their runtime package entry.

An existing host can use `vite.config.ts`, `.mts`, `.cts`, `.js`, `.mjs`, or `.cjs`. During `svartz dev`, edits to local files imported by that config restart the host runner. Explicit directory themes may use package exports without a root `index.js`; the built-in theme resolves from Svartz's installation.

## Server plugins

A host vault can use [server plugins](server-plugins.md). Svartz routes their requests from the app's own hooks, so add `svartzHandle` to `src/hooks.server.ts`:

```ts
// src/hooks.server.ts
import type { Handle } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { svartzHandle } from 'virtual:svartz/server';

const handleApp: Handle = ({ event, resolve }) => resolve(event);

export const handle = sequence(svartzHandle, handleApp);
```

Put it first, so other handles never redirect or reject plugin requests; without other handles, `export const handle = svartzHandle;`. It routes `<base><mountPath>/_svartz/<plugin-id>/` to that vault's plugins, for every host vault, and passes every other request on. A build with an active server plugin fails when the hooks don't run `svartzHandle`, and prints the lines to add. `/// <reference types="@svartz/vite/virtual-modules" />` in `src/app.d.ts` types the import.

With [`@svartz/auth`](auth.md#several-vaults) on several host vaults, one sign-in covers all of them.

The app needs a server adapter, such as `@sveltejs/adapter-node` or `@sveltejs/adapter-cloudflare`. With `@sveltejs/adapter-static`, the build fails naming the vault and plugin.

While prerendering, plugin URLs answer 404. When a note links to one, tell SvelteKit's crawler to skip those 404s, or the build fails. SvelteKit 3 takes the option in `sveltekit()`; SvelteKit 2 takes the same `prerender` object under `kit` in `svelte.config.js`.

```js
// vite.config.js
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { withSvartzHost } from '@svartz/vite/host';
import { defineConfig } from 'vite';

export default withSvartzHost(defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter(),
      prerender: {
        handleHttpError: ({ status, path, message }) => {
          // Server plugins answer under /_svartz/ at runtime only.
          if (status === 404 && path.includes('/_svartz/')) return;
          throw new Error(message);
        }
      }
    })
  ]
}));
```

### Plugin pages

[Plugin pages](server-plugins.md#plugin-pages), such as auth's `/-/account/`, render through their own route beside the catchall, `src/routes/[...mount=svartzMount]/-/[...page=svartzPage]/`. Its two param matchers let it answer only at the mount of a vault with plugin pages, under a page name one of that vault's plugins claims. Every other path, a note in a folder named `-` included, reaches the catchall and stays prerendered, even under a name only another vault claims. `npx svartz init` adds the route and its matchers to an app with a server adapter. An app that has the route keeps it as it is. A build whose vault claims pages fails when no route in the app renders them.

The matchers read `virtual:svartz/host`. SvelteKit 3 reads them from `src/params.ts`. During the build it also imports that file in plain Node, only to check the matchers exist; there `import.meta.env` is undefined, so the file skips the virtual module:

```ts
// src/params.ts (SvelteKit 3)
import { defineParams } from '@sveltejs/kit/params';

// SvelteKit also imports this file in plain Node, only to check it defines the matchers below. There, without Vite,
// `import.meta.env` is undefined and the virtual module can't resolve, so it isn't loaded.
const host = import.meta.env ? await import('virtual:svartz/host') : undefined;

// Plugin pages answer `<mount>/-/<name>/` only where a plugin of the vault at <mount> claims <name>; every other path stays a note.
export const params = defineParams({
  svartzMount: (param) => (host?.isPluginPageMount(param) ? param : undefined),
  svartzPage: (param) => (host?.isPluginPageName(param) ? param : undefined)
});
```

If your app already has its own `src/params.ts`, add the two matchers to its `defineParams`; init leaves that file and the route alone. Keep both matchers as they are: SvelteKit runs `svartzPage` right after `svartzMount` accepts a mount, and it checks the name against that mount's vault. SvelteKit 2 reads one file per matcher:

```ts
// src/params/svartzMount.ts (SvelteKit 2)
export { isPluginPageMount as match } from 'virtual:svartz/host';
```

```ts
// src/params/svartzPage.ts (SvelteKit 2)
export { isPluginPageName as match } from 'virtual:svartz/host';
```

The route's files work in SvelteKit 2 and 3:

```ts
// src/routes/[...mount=svartzMount]/-/[...page=svartzPage]/+page.server.ts
import { error, redirect } from '@sveltejs/kit';
import { decodeRoutePath } from '@svartz/ui/runtime';
import { assets, base, hostStylesheets, prepareHostVault } from 'virtual:svartz/host';
import { svartzPage } from 'virtual:svartz/server';

// Plugin pages under /-/ render on every request; notes stay prerendered.
export const prerender = false;

export const load = async (event) => {
  const page = await svartzPage(event);
  if (!page) error(404);
  if ('redirect' in page) redirect(303, page.redirect);
  const pathname = decodeRoutePath(event.url.pathname.slice(base.length)) ?? '/';
  await prepareHostVault(pathname);
  return { svartzPage: page, svartzStylesheets: hostStylesheets(pathname).map((file) => `${assets}/${file}`) };
};
```

```ts
// src/routes/[...mount=svartzMount]/-/[...page=svartzPage]/+page.ts
import { decodeRoutePath } from '@svartz/ui/runtime';
import { base, prepareHostVault } from 'virtual:svartz/host';

// The theme's shell loads lazily; prepare it before rendering here and before hydrating in the browser.
export const load = async ({ url, data }) => {
  await prepareHostVault(decodeRoutePath(url.pathname.slice(base.length)) ?? '/');
  return data;
};
```

```svelte
<!-- src/routes/[...mount=svartzMount]/-/[...page=svartzPage]/+page.svelte -->
<script lang="ts">
  import type { PageData } from './$types';
  import { page } from '$app/state';
  import { SvartzPluginPage } from '@svartz/ui/runtime';
  let { data }: { data: PageData } = $props();
</script>

<svelte:head>
  {#each data.svartzStylesheets as stylesheet}
    <link rel="stylesheet" href={stylesheet} />
  {/each}
</svelte:head>

<SvartzPluginPage pathname={page.url.pathname} page={data.svartzPage} />
```

`SvartzPluginPage` draws the page with the vault's theme shell, as `SvartzRuntimePage` does for notes. The route needs `svartzHandle` in the hooks, which marks plugin pages uncacheable. An app on `@sveltejs/adapter-static` can't serve plugin pages, so init leaves the route out there.

## Render a note inside your own page

`SvartzRuntimePage` draws the whole theme page. To keep your own layout, render only the note body with `SvartzNoteContent` from `@svartz/ui/runtime`. Read the title, properties, dates and backlinks from the [published vault view](vault-view.md).

`SvartzNoteContent` takes three props:

- `pathname` is the app pathname without SvelteKit's deployment base. Pass the same value you gave `prepareHostVault`.
- `stylesheets` is required. It lists the note's CSS links. Compute it with `await noteStylesheets(pathname)` in the route's server `load` (`+page.server.ts`); the helper prepares the vault first.
- `contentComponents` is optional. It overrides the theme's callout, code block, image, link and embed components.

The body uses the theme's content components plus your overrides. A protected note shows the same unlock form as the theme page. The component renders the shared and note-specific CSS links in `<svelte:head>` while a note renders. Compute them in a server `load`, not in the universal `load` or the page: the registry knows a note's CSS only on the server, a universal `load` reruns during hydration and would pass an empty list, and server `load` data is serialized into the page. On client navigation the list is empty and Vite loads the note CSS with its module. It renders no layout, header, table of contents or backlinks. For a pathname that is not a published note it renders nothing. Your `load` decides on the 404.

This route serves the `work` vault, mounted at `/work`, inside the host's own design. Canonical note URLs end with a slash, such as `/work/maelstrom/`. The route sets `trailingSlash` to match, and `load` adds the slash before it looks up the vault.

```ts
// src/routes/work/[...slug]/+page.server.ts
import { error } from '@sveltejs/kit';
import { decodeRoutePath, noteStylesheets } from '@svartz/ui/runtime';
import { vaults } from 'virtual:svartz/host';
import type { PageServerLoad } from './$types';

const work = vaults.find((vault) => vault.id === 'work')!;

export const load: PageServerLoad = async ({ url }) => {
  const appPath = decodeRoutePath(url.pathname.slice(work.basePath.length) || '/');
  if (appPath === undefined) error(404);
  const pathname = appPath.endsWith('/') ? appPath : `${appPath}/`;
  return { stylesheets: await noteStylesheets(pathname) };
};
```

```ts
// src/routes/work/[...slug]/+page.ts
import { error, redirect } from '@sveltejs/kit';
import { decodeRoutePath } from '@svartz/ui/runtime';
import { prepareHostVault, routes, vaults } from 'virtual:svartz/host';
import type { EntryGenerator, PageLoad } from './$types';

export const prerender = true;
export const trailingSlash = 'always';

const work = vaults.find((vault) => vault.id === 'work')!;
const { notes, redirects } = work.artifacts.index.routes;

export const load: PageLoad = async ({ url, data }) => {
  const appPath = decodeRoutePath(url.pathname.slice(work.basePath.length) || '/');
  if (appPath === undefined) error(404);
  const pathname = appPath.endsWith('/') ? appPath : `${appPath}/`;
  // The host's `routes` URL-encode each destination for the `Location` header; the index's own are decoded.
  const destination = routes.redirects[pathname];
  if (destination) redirect(308, `${work.basePath}${destination}`);
  if (!notes.includes(pathname)) error(404, 'Note not found');
  const vault = await prepareHostVault(pathname);
  const note = vault?.artifacts.vault.note(`${work.basePath}${pathname}`);
  return {
    ...data,
    pathname,
    entry: note?.entry,
    backlinks: note?.backlinks ?? []
  };
};

export const entries: EntryGenerator = () =>
  [...notes, ...Object.keys(redirects)].map((pathname) => ({
    slug: pathname.slice('/work/'.length, -1)
  }));
```

```svelte
<!-- src/routes/work/[...slug]/+page.svelte -->
<script lang="ts">
  import 'virtual:svartz/tailwind-sources.css';
  import { SvartzNoteContent } from '@svartz/ui/runtime';
  import SiteHeader from '$lib/SiteHeader.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{data.entry?.title ?? 'Protected note'}</title></svelte:head>

<SiteHeader />
<article>
  {#if data.entry}<h1>{data.entry.title}</h1>{/if}
  <SvartzNoteContent pathname={data.pathname} stylesheets={data.stylesheets} />
  {#if data.backlinks.length > 0}
    <h2>Linked from</h2>
    <ul>
      {#each data.backlinks as backlink (backlink.slug)}
        <li><a href={backlink.href}>{backlink.title}</a></li>
      {/each}
    </ul>
  {/if}
</article>
```

`work.basePath` is the absolute deployment base, SvelteKit's `kit.paths.base`, so the route slices the URL with it instead of `$app/paths.base`, which can be relative during SSR. `routes.notes` includes hidden protected notes. Those have no `vault.note()` entry until unlock, so the page shows no title for them. `vault.note()` matches hrefs that include the deployment base. Redirects follow the vault's alias redirects like the generated catchall. The `entries` generator reads route metadata in `vaults`, which needs no runtime code. The route takes priority over the Svartz catchall for every URL under `/work`. Import `virtual:svartz/tailwind-sources.css` once in the host, as the generated catchall does, so theme content classes get their styles. Add `/// <reference types="@svartz/vite/virtual-modules" />` to `src/app.d.ts`, the declarations the CLI template uses.

## Annotations

With [`@svartz/plugin-annotations`](annotations.md) and `auth` on a host vault, `svartzHandle` serves both plugins' routes (see [server plugins](#server-plugins)). The app runs on `@sveltejs/adapter-cloudflare` with the D1 binding in its Wrangler config, and under `svartz dev` the plugin reads a local D1 from that config (see [bindings under `svartz dev`](server-plugins.md#bindings-under-svartz-dev)).

`SvartzNoteContent` marks a public note's body as theme-minimal does, so a page that renders a note with it shows the note's annotations with no code. A page can render several notes, from one vault or several, and each shows its own. Protected notes get none.

On notes the host renders itself (see [render notes with your own renderer](#render-notes-with-your-own-renderer)), call `attach` from `@svartz/plugin-annotations/browser` with the note's vault and slug. Svelte's `{@attach}` removes the annotations when the reader leaves the page, and attaches again when the slug changes:

```svelte
<!-- src/routes/blog/[slug]/+page.svelte -->
<script lang="ts">
  import { attach } from '@svartz/plugin-annotations/browser';
  import '@svartz/plugin-annotations/browser.css';
  import { vaults } from 'virtual:svartz/host';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const blog = vaults.find((vault) => vault.id === 'blog')!;
</script>

<article {@attach (element) => attach(element, { vault: blog, slug: data.slug })}>
  {@html data.html}
</article>
```

`attach` finds the plugin's routes under the deployment base and the vault's mount. The slug, such as `mastering` for `/blog/mastering/`, is the key the note's annotations are stored under, the same one theme pages use. `auth`'s sign-in dialog comes with the vault's browser scripts, which run on pages that render a note through Svartz; on a page with only `attach`, a reader signs in elsewhere on the site before commenting.

## Render notes with your own renderer

A host that styles and renders notes itself can use Svartz for the index alone. Set `index: { markdown: true }` on the vault, and each published entry carries `markdown`: the body without its frontmatter, with `%%comments%%` and HTML comments removed and wikilinks, embeds and Markdown links rewritten to page and attachment URLs. A link to a note that isn't public becomes its label. Protected notes never carry it.

```ts
{ id: 'blog', path: './content/blog', mountPath: '/blog', target: { type: 'host' }, index: { markdown: true } }
```

```ts
import { marked } from 'marked';
import { vaults } from 'virtual:svartz/host';

const blog = vaults.find((vault) => vault.id === 'blog')!;
export const posts = blog.artifacts.index.entries.map((entry) => ({
  title: entry.title,
  href: entry.href,
  html: marked.parse(entry.markdown ?? ''),
}));
```

Page links point at canonical URLs, such as `/blog/mastering/#low-end`, and attachments at `/blog/cover.png`. Neither includes SvelteKit's deployment base. The route needs no `prepareHostVault`, and the page loads no Svartz CSS or theme code. The entries ship in the bundle of any page that imports them, so leave the option off for vaults that render through Svartz.
