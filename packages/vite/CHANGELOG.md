# @svartz/vite

## 2.8.0

### Minor Changes

- 2cb56ca: The on-site editor shows a page's type as a form. New page offers the wiki's page types, and each field gets an input that fits it: a date, a list of options, a colour, a search over the site's pages, or entries that people add and remove. Mistakes show at their field before saving. A save rewrites only the lines someone changed, so comments, quotes and order stay as they were. On a site with page types, the editor opens in Rich text until the reader picks another mode.

  A plugin's field kind can bring an `input` component for the form, which readers never download.

  Theme authors: an extension's `pageForms` gives the editor the fields of the theme's page types.

- 5b9f083: Plugins can add field kinds to the wiki's page types. A plugin's `fieldKinds` names a file that reads the value and a Svelte component that shows it, and both can live in the site's own repository. Two plugins that register one kind, or one that takes a built-in kind's name, fail the build by name.

  A build that fails in a plugin now prints each plugin's error, not only the stage it failed in. A build also fails when browser code imports a plugin's server module.

### Patch Changes

- 8b8c070: Svartz asks for newer releases of the packages it builds on, which close their published security advisories: `effect`, `hast-util-from-html`, `js-yaml`, `minimatch`, `moment`, `semver` and `sharp`. Update Svartz and reinstall to get them. Nothing about your site changes.
- eee55fc: Lists on wiki pages drop fewer pages and say more about mistakes. A filter works when another page type uses the same field name for links, and sorting uses the words a plugin gives its field. The build warns about a blank `where`, a list from a page type that doesn't exist, and a notice's list that hides a category.

  A notice on a section keeps the title of the note that defines it, and one that holds only an image stays as written. The line number in a frontmatter error is right after blank lines and Templater tags.

  Nothing links to a category or feed whose address a hidden password-protected note has. In a vault mounted inside another one, an alias works even where the outer vault has a note at that address.

  Theme authors: the new `tagPageHref` gives `undefined` for a tag without a page, and `listingHref` does the same for a feed or other listing, so leave the link out. `tagHrefFor` still gives every tag an address, and is deprecated. Callout components get `untitled` and `bodiless`, which say whether the author wrote a title and a body.

- b09c085: Vaults with non-ASCII titles and bare URLs in Chinese or Japanese prose now build. An alias of a page such as `常青笔记` redirects to its encoded URL instead of failing the build. A bare URL followed by full-width punctuation, as in `http://localhost:9090，然后`, links to the URL alone.
- 2b5c31a: A mistake in one page no longer keeps the whole site from being published. These give a warning in the build log:
  - a dead link or an address that isn't one, which leads to the site's "not found" page
  - `image`, `cover` or `socialImage` naming a missing file; the page gets the generated preview or the site's image
  - a `slug` that can't be used, or that another page has; the page keeps the address of its file name
  - page types that extend each other in a circle

  If you relied on the build to fail on dead links, check its log for "which this site doesn't have".

  What decides who may read a page still fails the build: properties that can't be read, and a `password_group` or `hide_locked` that makes no sense. The on-site editor now refuses to save those, and says what to change.

  Fixes: `password_group` works on `.md` pages, where only `.svx` pages could be protected, and a title with control characters gets its preview image.

- 1a10fbb: **Check your private pages.** Until now only a plain `private: true` kept a page out. Pages with `private: yes`, `private: "true"`, `on`, `1` or a property name written another way, such as `Private: true`, were public. So were drafts marked like that, and pages with `publish: false`, which Svartz didn't read. If a page of yours says any of these, people may have seen it, and search engines may still hold a copy.

  From this release those pages stay out. Only `false`, `no`, `off`, `0` and a blank value leave a page public. Anything else that isn't a clear yes keeps it out too, with a warning that names the page and the value. The same goes for `hidden`, `encrypted` and `hide_locked`, and page history and the on-site editor's server judge a page the same way.
  - `publish: false` keeps a page out, as in Obsidian Publish.
  - `published_at` publishes a draft only for a yes or a date it can be sure of. That is `2026-04-01`, `1 April 2026`, `1 Apr 2026`, `April 1, 2026` and `Apr 1, 2026`, each with or without a time, or a date in the vault's `dateFormat`. `published_at: no`, or any other text, used to publish it. A date such as `02/03/26` no longer does, since nobody can tell which day it is.
  - `Password-Group` or `passwordGroup` protects a page like `password_group`.

  Some pages may leave your site with this release. The build log names each one whose value is unclear.

  For plugin and theme authors: `pageAccess` from `@svartz/core` reads all of this from a page's properties. Use it instead of comparing `private` or `draft` with `true`.

- 7621cb5: Wiki pages carry notices. `notices: [stub]` in a page's frontmatter shows a compact banner above the article, and `> [!stub]` flags one section. Stub, outdated, disputed, needs sources and ongoing work without setup, and a note in the vault's `notices/` folder replaces one or adds another. Each notice has a page that lists what carries it, and the moderation plugin's new Page notices panel links them from the dashboard.

  A hidden password-protected note always keeps its address: no list, alias, version or other vault's redirect takes it, and the sitemap no longer names it. In the editor's Split preview, clicking a linked image in a gallery opens only the lightbox.

  Theme authors: an extension's `routes` add pages at addresses of the theme's own, and `getContentPage()` from `@svartz/ui` gives a content component the site and the title of the page it's on. A plugin's browser script names that page with `render(html, { title })`.

- 00524b9: Wikis get page types. A note in `types/` defines a type's fields, and a page that sets `type:` gets its infobox from them, with links that count as backlinks, choices as badges and colours as swatches. A type's own page lists its fields. Mistakes print build warnings and never fail the build. Nested `infobox:` blocks still work.

  Attachments with `#`, spaces or other special characters in their names load in infoboxes and blog covers. Dates in a protected note's frontmatter are still dates after it's unlocked. API docs' browser snippets work in Safari 16 and Chrome before 120.

  Theme authors: a page renderer's `detect` receives the site's entries, metadata keys and theme settings as a third argument.

- Updated dependencies [1918a88]
- Updated dependencies [d137c69]
- Updated dependencies [8b8c070]
- Updated dependencies [4c07d2f]
- Updated dependencies [af1a4d2]
- Updated dependencies [bf6292f]
- Updated dependencies [a4280f5]
- Updated dependencies [b72eee9]
- Updated dependencies [7629825]
- Updated dependencies [df64d04]
- Updated dependencies [c6e4e97]
- Updated dependencies [2fb3674]
- Updated dependencies [eee55fc]
- Updated dependencies [62aa3d0]
- Updated dependencies [1c80f13]
- Updated dependencies [b09c085]
- Updated dependencies [2b5c31a]
- Updated dependencies [2cb56ca]
- Updated dependencies [6a98d3d]
- Updated dependencies [84bff16]
- Updated dependencies [5b9f083]
- Updated dependencies [1a10fbb]
- Updated dependencies [ccd6cec]
- Updated dependencies [d6b25ba]
- Updated dependencies [4955ebd]
- Updated dependencies [2cba00c]
- Updated dependencies [7621cb5]
- Updated dependencies [00524b9]
- Updated dependencies [62a4843]
- Updated dependencies [4986b9c]
  - @svartz/plugins@2.8.0
  - @svartz/theme-minimal@2.8.0
  - @svartz/core@2.8.0

## 2.7.0

### Minor Changes

- a766950: The API and MCP docs themes document several API versions in one site. List them in `theme.versions`, such as `[{ id: "2026-04", status: "latest" }, { id: "2026-01", ref: "api/2026-01" }, { id: "2025-07", ref: "api/2025-07", status: "deprecated" }]`, and the `version` badge becomes a picker. The latest version is the vault as it stands, at its usual URLs. Every other version is the vault's folder at its git `ref`, published below its id, `/2026-01/pets/get-pet/`, and read from git without touching the checkout. The latest version's own id redirects to its pages, `/2026-04/pets/get-pet/` to `/pets/get-pet/`, so a link to a version keeps meaning that version after the next one ships. Those redirects are temporary (307) wherever a target emits one, such as Cloudflare Pages' `_redirects`, while note aliases stay permanent (308); `virtual:svartz/host` lists them apart as `routes.temporaryRedirects`, and `svartz init` adds them to a host app's generated catchall. A versioned vault's managed Turbo build is never cached, since a ref can move while its inputs stay the same.

  The picker keeps the reader on the page they're reading, or opens the version's home page when it lacks the page. A deprecated version's pages link the same page in the latest version. Search covers the version being read, and the sitemap and feed list the latest version only. Each older version's build is cached in `.svartz/vaults/<id>/versions/` and reused until its ref moves or Svartz, the config, a file a plugin reads or the lockfile changes. A vault with password groups builds every version each time, so a changed password applies to all of them.

  Several vaults in one standalone app now share one `virtual:svartz/server`, and a path is served by the vault with the deepest mount holding it. `@svartz/core` exports `describeValue`, the stable text the build caches key on.

- 38c347c: Each vault served at the origin root writes its own `robots.txt`, beside `sitemap.xml`. It names the sitemap's absolute URL whenever the sitemap is on, and still admits every crawler by default. `discovery.robots` chooses who comes in: `bots: false` blocks every crawler, `training: false` keeps search engines and AI search and agent fetchers while blocking AI training crawlers such as GPTBot, ClaudeBot and Google-Extended, and `bots: false, search: true` admits only search. `rules` adds groups for any other crawler, such as `{ userAgent: "Amazonbot", disallow: ["/drafts/"] }`, and `contentSignals: { search: true, aiInput: true, aiTrain: false }` adds Cloudflare's `Content-Signal` line. A vault below the origin root, under a mount or a deployment base, writes none, since crawlers fetch only `/robots.txt`. A host app's own `robots.txt` takes priority, whether it's a route or a file in `static/`; any other file in the host's `static/` folder at the vault's mount likewise takes priority over a generated discovery file of the same name, and `svartz dev` notices one as it's added or removed.

### Patch Changes

- Updated dependencies [a766950]
- Updated dependencies [0b7e0ca]
- Updated dependencies [38c347c]
- Updated dependencies [7e8955a]
- Updated dependencies [5411016]
  - @svartz/core@2.7.0
  - @svartz/plugins@2.7.0
  - @svartz/theme-minimal@2.7.0

## 2.6.0

### Minor Changes

- ba0f490: Svartz builds a full site in any repository from just `svartz.config.ts` and its vaults: the `svartz` package now ships the app every vault builds with, unless its target is `host`. A host app's config can mix both: `svartz build` builds the host vaults in the app, then each other vault on its own, and `--vault <id>` builds a standalone vault there too.

  Each `cloudflare-workers` vault is its own Worker. Its target is the Worker's Wrangler config, written to `.svartz/vaults/<id>/wrangler.json`: `name` defaults to the vault's id, and `routes`, `vars`, `d1_databases` and the other bindings come from the target. Two vaults in one config deploy to their own domains, each with its own theme, with `npx wrangler deploy --config .svartz/vaults/<id>/wrangler.json`. Under `svartz dev`, plugins read the target's bindings and the project's `.dev.vars` and `.env`.

  The shipped app runs SvelteKit 3, so `svartz` now needs Node `^22.17.0 || >=24.0.0` and Vite `^8.0.12`, host apps included.

  `npx svartz init` in an empty directory now writes only `svartz.config.ts` with one `static` vault, a starter note, `.gitignore` and `package.json`. `svartz({ projectRoot })` in `@svartz/vite` now also resolves themes and Wrangler, and `wranglerDir` names the Wrangler config the dev server reads bindings from.

### Patch Changes

- a4084cd: A vault of around a thousand notes or more builds again on Linux. The build kept every published file's path in one environment variable, and once that outgrew the size Linux allows one variable, every process the build started afterwards failed with `spawn E2BIG`.
- Updated dependencies [4334c0f]
- Updated dependencies [5596543]
- Updated dependencies [1ddaf7e]
- Updated dependencies [dbf8b88]
- Updated dependencies [8f0291d]
- Updated dependencies [04e44dd]
- Updated dependencies [ba0f490]
  - @svartz/theme-minimal@2.6.0
  - @svartz/plugins@2.6.0
  - @svartz/core@2.6.0

## 2.5.0

### Minor Changes

- e44be06: A server plugin can start before everything else. With `server: { module, eager: true }`, its factory runs before the site answers its first request at runtime (a page, a plugin or one of the app's own routes), instead of on its own first request. Use it for a plugin whose factory sets up what other code reads. `@svartz/auth` is eager, so accounts are always read with the deployed `admins`.
- 03747e2: Server plugins can render pages inside the theme's shell. A plugin claims page names with `server: { module, pages: ["greet"] }`, and its factory returns `{ handle, page }`: `page` answers each request under `<mount>/-/greet/` with a title and HTML, which the theme's default layout renders as its body, beside the explorer and under the header and search. Plugin pages render on every request and are never cached or prerendered; notes stay prerendered, and `/_svartz/<id>/` stays raw HTTP. A static vault with a plugin page fails the build, naming the vault and the plugin.

  The standalone shell renders plugin pages through a new `src/routes/[...mount=svartzMount]/-/[...page=svartzPage]/` route. Its param matchers, `isPluginPageMount` and `isPluginPageName` from `virtual:svartz/host`, send it only the page names claimed by the plugins of the vault at that mount, so a note in a folder named `-` stays a prerendered note, also under a name only another vault claims. A vault that publishes a note under a claimed name fails the build, naming the note. `npx svartz init` adds the route and its matchers (`src/params.ts` on SvelteKit 3, `src/params/` on SvelteKit 2) to host apps with a server adapter. A host app's build fails when a vault claims pages and no route renders them; run `npx svartz init`, or copy the route from the host vaults guide. The route renders `SvartzPluginPage` from `@svartz/ui/runtime` with what `svartzPage` from `virtual:svartz/server` answers.

- a863185: Plugins can declare permissions and check them with one call. A plugin lists what it checks under `permissions`, as `namespace:feature:action` slugs with a name, a description and optional defaults for the built-in actors `guest` (everyone) and `signed-in` (everyone with an account). Auth collects the declarations at build time, a theme preset's plugins included, and fails the build on a malformed one. Build hooks can read every plugin the build runs as `ctx.plugins`.

  `can(account, permission, object, env)` from `@svartz/auth/server` answers whether an account, or a guest, holds a permission on the site, a vault or a page. Grants live in `SVARTZ_DB` and give an actor `allow`, `deny` or `unset` on an object: the most specific object with a grant that applies decides, then the most specific actor, and a deny beats an allow between equals. Admins are allowed everything, and every account everything on its own `users/<handle>` page. Without `SVARTZ_DB`, `can()` answers `false`.

  Annotations now declares `annotations:comments:write`, which every signed-in reader holds by default, and `annotations:comments:delete`, which lets a reader delete anyone's annotations on a page. On a site with accounts, each identity in the `moderators` option becomes a grant of `annotations:comments:delete` on the vault once its owner has an account, and the grant decides from then on. `moderators` is deprecated; grant the permission instead. Sites without `SVARTZ_DB` keep using the list.

### Patch Changes

- a1a928c: A standalone `cloudflare-workers` build now produces a worker that Wrangler can bundle and deploy. Before, the worker imported its server by a path that held only from `apps/web/.svelte-kit`, the symlink the CLI puts in place during a build, so bundling `.svartz/vaults/<id>/.svelte-kit/cloudflare/_worker.js` failed with `Could not resolve`. The build now copies `apps/web/wrangler.jsonc` to `.svartz/vaults/<id>/wrangler.jsonc` and builds against that copy, so the worker resolves its imports from where it lands. Deploy with `npx wrangler deploy` from `.svartz/vaults/<id>`.

  The deployed worker also serves Svartz's own static files, such as each page's `.md` copy and attachments. Workers run the worker ahead of every asset, and SvelteKit's worker served only SvelteKit's files, so a request negotiated to Markdown was redirected to a copy that answered 404.

- Updated dependencies [34fe812]
- Updated dependencies [142f796]
- Updated dependencies [e44be06]
- Updated dependencies [35ef566]
- Updated dependencies [5178445]
- Updated dependencies [03747e2]
- Updated dependencies [a863185]
- Updated dependencies [0661dc3]
- Updated dependencies [3a2a761]
- Updated dependencies [72e30fc]
- Updated dependencies [b0548e3]
  - @svartz/core@2.5.0
  - @svartz/plugins@2.5.0
  - @svartz/theme-minimal@2.5.0

## 2.4.0

### Minor Changes

- 7a1d5f9: Browser scripts can show HTML as the page shows notes. `context.mountContent(element)` returns a view whose `render(html)` draws the HTML through the page's content components (the host's overrides, then the theme's callout, code block, image, link and embed), sanitized as the build sanitizes, keeping the blocks a render didn't change. `@svartz/plugins/preview` renders a note's Markdown to that HTML in the browser, with GitHub Flavored Markdown, Obsidian's comments, highlights, callouts and tags, and links resolved against the published notes; it imports no Node built-ins, so it also runs in a web worker. `@svartz/plugins/content` exports the content-slot classification the build and the browser renderer share.
- d7303ae: Browser scripts get the note body they serve on a host page. When a host page renders a note with `SvartzNoteContent`, each mount's `context.note` is that note's body, so plugins work on it instead of the document's first `[data-svartz-note]`, and a page with several notes keeps each one's plugin features apart. Theme pages leave it unset.
- d01cd5e: Server plugins reach their Cloudflare bindings under `svartz dev`. A vault on `cloudflare-workers`, `cloudflare-pages`, or a host app on `@sveltejs/adapter-cloudflare` gets the D1 databases, other bindings, `vars` and `.dev.vars` secrets of the `wrangler.jsonc` (or `.json`, `.toml`) beside `svartz.config.ts` in `context.env`. Local data persists in `.wrangler/state` beside that config, where `wrangler d1 execute --local` reads it. See "Bindings under `svartz dev`" in `docs/server-plugins.md`.
- e46840b: Host SvelteKit apps can run server plugins. Add `svartzHandle` from `virtual:svartz/server` to the app's `hooks.server`, and it routes `<mount>/_svartz/<plugin-id>/` to every host vault's server plugins. A host build with an active server plugin fails when the hooks don't run `svartzHandle`, printing the lines to add, and fails on `@sveltejs/adapter-static`, naming the vault and plugin. See "Server plugins" in `docs/host-vaults.md`.
- 14bc204: A plugin's hooks can hand its server module JSON that only the build knows, such as the notes it published: set it with `getCompilerContributions(ctx).serverData.set(id, data)` and the server factory receives it as its second argument, in the server bundle only. Browser scripts' `mount(pathname, options, context)` now gets `context.base`, the deployment base path, so a script can call its plugin's server at `<base><mount>/_svartz/<id>/`. See `docs/server-plugins.md`.
- 639e96d: A plugin can answer requests at runtime: give it `server: { module, options }` and a standalone vault on `cloudflare-workers`, `cloudflare-pages` or `node` routes `/_svartz/<plugin-id>/` to its handler while pages stay prerendered. A `static` vault with such a plugin fails the build, naming the vault and plugin. Secrets in options are named with `{ env: "NAME" }`. See `docs/server-plugins.md`.
- 40f109e: Build SvelteKit 3 hosts. `svartz build` runs Vite's app builder, so SvelteKit 3 builds its server, prerenders, and runs the adapter; SvelteKit 2 hosts build as before. A host that only lists notes or links their Markdown imports `virtual:svartz/index`: each vault's published index and site metadata, without Svartz's page runtime.
- 6681829: Render Svartz pages in SvelteKit 3 hosts. `virtual:svartz/host` exports SvelteKit's `base` and `assets`, which SvelteKit 3's `$app/paths` dropped; the generated catchall and `noteStylesheets` read them there, so they build on SvelteKit 2 and 3. Run `svartz init` to upgrade an existing generated catchall. A SvelteKit 3 host that sets `adapter-cloudflare` in `sveltekit({ adapter })` now gets its Wrangler bindings under `svartz dev`. `@svartz/vite` adds `svelteKitPaths`, which reads SvelteKit's `assets` as well as its `base`.

### Patch Changes

- 020d144: Send requests for a page URL that prefer text/markdown, and known AI agents, to the page's emitted Markdown copy with a 303 redirect, so the copy's relative links resolve. Standalone Node and Cloudflare adapters negotiate ahead of static serving through the shared Svartz router, including percent-encoded and slashless page URLs, while static builds retain their Markdown copies and alternate links.
- 6172acb: Server plugins work under SvelteKit 3. They read the process env on Node, and the Worker's `env` and `waitUntil` from `cloudflare:workers` on Cloudflare, since SvelteKit 3's `$env/dynamic/private` holds only declared variables and its `platform` carries no `env` or `ctx`; under `svartz dev` they also read the app's `.env`. Browser code that imports `virtual:svartz/server` fails the build, so plugin modules and options never reach client chunks. Markdown negotiation runs ahead of adapter-node 6's static files, and `sequence(svartzHandle, …)` no longer fails with "Could not get the request store" under adapter-cloudflare in dev. Svartz tells SvelteKit 2 from 3 by the version the app installs, and reads the adapter from `sveltekit({ adapter })` or `svelte.config.js`'s `kit.adapter` under either.
- f55f8fa: Prerender and serve notes with non-ASCII names in standalone builds and generated host routes. Share guarded URL-path decoding with Markdown negotiation and return 404 for malformed escapes.
- 274ba31: Take the deployment base from Svartz's generated `deploymentBasePath` instead of `$app/paths`, whose `base` SvelteKit 3 removed. Site logos and protected note payloads now use the absolute base during server rendering too, as vault links already did. A `SiteLogo` outside a Svartz page, such as in a host's own header, takes the base as a prop: `<SiteLogo {logo} base={vaults[0].basePath} />`.
- Updated dependencies [020d144]
- Updated dependencies [a4c869f]
- Updated dependencies [64ba28f]
- Updated dependencies [7a1d5f9]
- Updated dependencies [d7303ae]
- Updated dependencies [d01cd5e]
- Updated dependencies [e46840b]
- Updated dependencies [6172acb]
- Updated dependencies [f55f8fa]
- Updated dependencies [9d8dbee]
- Updated dependencies [14bc204]
- Updated dependencies [639e96d]
- Updated dependencies [6907ba3]
- Updated dependencies [8bdba67]
- Updated dependencies [9e3cabc]
- Updated dependencies [101770b]
- Updated dependencies [2624a50]
  - @svartz/core@2.4.0
  - @svartz/plugins@2.4.0
  - @svartz/theme-minimal@2.4.0

## 2.3.0

### Patch Changes

- cd87265: `svartz dev` rebuilds and reloads after a vault edit again. The vault watchers were released as soon as the dev server started.
- Updated dependencies [e199cef]
- Updated dependencies [0a0cfba]
- Updated dependencies [bdc5800]
  - @svartz/plugins@2.3.0
  - @svartz/core@2.3.0
  - @svartz/theme-minimal@2.3.0

## 2.2.0

### Patch Changes

- Updated dependencies [39f24e9]
  - @svartz/theme-minimal@2.2.0
  - @svartz/core@2.2.0
  - @svartz/plugins@2.2.0

## 2.1.3

### Patch Changes

- Updated dependencies [4cd36f7]
  - @svartz/theme-minimal@2.1.3
  - @svartz/core@2.1.3
  - @svartz/plugins@2.1.3

## 2.1.2

### Patch Changes

- @svartz/theme-minimal@2.1.2
  - @svartz/core@2.1.2
  - @svartz/plugins@2.1.2

## 2.1.1

### Patch Changes

- @svartz/theme-minimal@2.1.1
  - @svartz/core@2.1.1
  - @svartz/plugins@2.1.1

## 2.1.0

### Patch Changes

- @svartz/core@2.1.0
  - @svartz/plugins@2.1.0
  - @svartz/theme-minimal@2.1.0

## 2.0.0

### Major Changes

- 26588ee: `theme.base` accepts a list of themes to compose in one site: `theme: { base: ['@svartz/theme-api-docs', '@svartz/theme-mcp-docs'] }`. Svartz composes every listed theme's `extensions` with theme-minimal's `composeThemes`; the first listed theme styles the site, and the other `theme` keys apply to all of them. Each relative entry resolves from the config directory. A listed theme that exports no `extensions` fails the build.

  In `@svartz/vite`, `resolveThemeModuleIds` replaces `resolveThemeModuleId`, and `resolveThemeRuntimeImport` replaces `resolveThemeRuntimeImportId`; it returns a `ThemeImport`, the theme modules and composer for a list. `loadThemeModule` takes a map of workspace theme sources, and the CLI passes them in `SVARTZ_THEME_SOURCES` instead of `SVARTZ_THEME_SOURCE_ID` and `SVARTZ_THEME_SOURCE_PATH`.

### Patch Changes

- Updated dependencies [26588ee]
- Updated dependencies [0c0fb62]
  - @svartz/core@2.0.0
  - @svartz/plugins@2.0.0
  - @svartz/theme-minimal@2.0.0

## 1.2.1

### Patch Changes

- @svartz/theme-minimal@1.2.1
  - @svartz/core@1.2.1
  - @svartz/plugins@1.2.1

## 1.2.0

### Patch Changes

- @svartz/theme-minimal@1.2.0
  - @svartz/core@1.2.0
  - @svartz/plugins@1.2.0

## 1.1.1

### Patch Changes

- @svartz/core@1.1.1
  - @svartz/plugins@1.1.1
  - @svartz/theme-minimal@1.1.1

## 1.1.0

### Patch Changes

- 67b759b: Attachments, feeds, and other generated files now reach SvelteKit's client output before prerendering, so a page that links one no longer fails the build with a 404.
- Updated dependencies [67b759b]
- Updated dependencies [c2b31c8]
  - @svartz/plugins@1.1.0
  - @svartz/core@1.1.0
  - @svartz/theme-minimal@1.1.0

## 1.0.1

### Patch Changes

- Updated dependencies [dd069ad]
- Updated dependencies [6dd3049]
  - @svartz/plugins@1.0.1
  - @svartz/theme-minimal@1.0.1
  - @svartz/core@1.0.1
