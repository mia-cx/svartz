# @svartz/plugins

## 2.8.0

### Minor Changes

- a4280f5: The build warns about a page with `encrypted: true` and no `password_group`. Everyone can read such a page: `encrypted` only keeps it out of feeds, sitemaps and `llms.txt`. Use `password_group` to protect a page, or `private: true` to keep it out of the site. What `encrypted` does hasn't changed.
- 2fb3674: A link to a note's file in raw HTML, `<a href="Paris.md">`, now leads to the note's page, in the build, in embeds and Markdown copies, and in the editor's preview. It finds the note as a wikilink does. HTML tables can link notes without spelling out addresses that break when a note moves.
- 2b5c31a: A mistake in one page no longer keeps the whole site from being published. These give a warning in the build log:
  - a dead link or an address that isn't one, which leads to the site's "not found" page
  - `image`, `cover` or `socialImage` naming a missing file; the page gets the generated preview or the site's image
  - a `slug` that can't be used, or that another page has; the page keeps the address of its file name
  - page types that extend each other in a circle

  If you relied on the build to fail on dead links, check its log for "which this site doesn't have".

  What decides who may read a page still fails the build: properties that can't be read, and a `password_group` or `hide_locked` that makes no sense. The on-site editor now refuses to save those, and says what to change.

  Fixes: `password_group` works on `.md` pages, where only `.svx` pages could be protected, and a title with control characters gets its preview image.

- 6a98d3d: A wiki's page types can build on each other. `extends: item` starts a type from another one's fields; it can add fields and narrow choices, and its pages count as items too. The new `records` kind holds repeated groups, such as an artwork's restorations, and shows each as a group in the infobox. `category: "{value} artworks"` on a field files pages into a category by what they set, and `required: true` warns about pages that leave a field blank. Types that extend each other in a circle give a warning.

  In a wiki whose page types give categories, a tag written with spaces, such as `Griefed artworks`, is read as a category's title and gets the address `griefed-artworks`. Other vaults' tag addresses stay as they are.

  Plugin authors: titles in a file's `categories` become tags in the index.

- 1a10fbb: **Check your private pages.** Until now only a plain `private: true` kept a page out. Pages with `private: yes`, `private: "true"`, `on`, `1` or a property name written another way, such as `Private: true`, were public. So were drafts marked like that, and pages with `publish: false`, which Svartz didn't read. If a page of yours says any of these, people may have seen it, and search engines may still hold a copy.

  From this release those pages stay out. Only `false`, `no`, `off`, `0` and a blank value leave a page public. Anything else that isn't a clear yes keeps it out too, with a warning that names the page and the value. The same goes for `hidden`, `encrypted` and `hide_locked`, and page history and the on-site editor's server judge a page the same way.
  - `publish: false` keeps a page out, as in Obsidian Publish.
  - `published_at` publishes a draft only for a yes or a date it can be sure of. That is `2026-04-01`, `1 April 2026`, `1 Apr 2026`, `April 1, 2026` and `Apr 1, 2026`, each with or without a time, or a date in the vault's `dateFormat`. `published_at: no`, or any other text, used to publish it. A date such as `02/03/26` no longer does, since nobody can tell which day it is.
  - `Password-Group` or `passwordGroup` protects a page like `password_group`.

  Some pages may leave your site with this release. The build log names each one whose value is unclear.

  For plugin and theme authors: `pageAccess` from `@svartz/core` reads all of this from a page's properties. Use it instead of comparing `private` or `draft` with `true`.

- ccd6cec: Three more mistakes in one page no longer keep the site from being published. Each gives a warning that names the page:
  - a `theme:` the site doesn't have; the page uses the next folder's theme, or the site's own
  - a page that two renderers claim, or whose metadata one rejects, such as an API page with a broken schema; it shows as a plain note
  - an address that can't be read, such as `/50%/` or `/\`; the link leads to the site's "not found" page

  If you relied on the build to fail on broken API or tool metadata, check its log for "rejected its metadata".

  A tag that an address can't hold works now: `100%` has its page at `/tags/100-percent/`, and `c#` at `/tags/c-sharp/`. The page still shows the tag as you wrote it.

  `ThemeSelectionError` from `@svartz/theme-minimal/runtime` is deprecated, since nothing throws it any more.

- 4955ebd: Notes can show uploaded files as `media:<hash>.<ext>`, ahead of `@svartz/plugin-media`, which stores them in R2 and ships in a later release. The Split preview, Live Preview and Rich text show uploads as the site does: images in the space they take, videos in a player, PDFs as downloads. `@svartz/plugins/media` reads references for themes and plugins, and `assetHref` resolves them, so theme-wiki's infobox images and page types' `media` fields take uploads too. A vault with a `mountPath` no longer fails to build when a page links to a plugin's URL.
- 2cba00c: The wiki theme renders five callouts its own way: `main` and `see` as "Main article" and "See also" lines, `timeline` as a vertical timeline over a dated list, `gallery` as a captioned grid with a lightbox, and `spoiler` hidden behind a blur until opened. Other themes show them as ordinary callouts. Rich text's toolbar inserts each one from More callouts.

  A plain quote that contains a callout stays a quote, in every theme. Formatting several lines in Rich text no longer includes a line the selection only reaches the start of.

- 62a4843: On a vault with live history, the wiki theme's **Recent changes** link opens the page of every edit, `/-/changes/`, instead of the theme's own list. Themes can read which pages a vault's server plugins render from `vault.routes.pluginPages`.

### Patch Changes

- 1918a88: A date the calendar doesn't have, such as `2026-02-30`, no longer turns into another day. It stays as written, a note's own dates fall back to git or the file, and the build names the note and the field.

  The table of contents shows the words of a heading with a link, highlight or picture, where it showed HTML or a file name, and its entries lead to the heading. In `.svx` notes, a web address in Chinese or Japanese text ends at the punctuation after it, as in other notes.

  The phone menu moves focus to its first control in Safari 16 too.

- d137c69: A page that is nested too deeply is left out with a warning, and the rest of the site is published.
- 8b8c070: Svartz asks for newer releases of the packages it builds on, which close their published security advisories: `effect`, `hast-util-from-html`, `js-yaml`, `minimatch`, `moment`, `semver` and `sharp`. Update Svartz and reinstall to get them. Nothing about your site changes.
- af1a4d2: An embed's label can hold inline code with a `]` in it. A page that opens with a wikilink such as `[[1. Getting Started]]` gets its generated description from that line, and a description keeps an embed that is written as code.
- bf6292f: A footnote in an embedded note leads to that note's own text, also when the page has a footnote with the same name. The page's own footnotes come first and keep their numbers. An embedded section brings the footnotes and named links it uses from the rest of its note.
- b72eee9: A wikilink's label can hold bold, italics, strikethrough and inline code: `[[Dawn|the *raid*]]` is a link now, with its formatting, on the page, in backlinks and the graph, in the editor's preview and in the page's Markdown copy. The same goes for an embed's label. A file that is only named that way is published too, and one named in a locked note stays locked.

  The contents list shows a heading made from a download, such as `## ![[brief.zip|Brief]]`. An embedded section is found when its heading holds an embedded picture, and its link goes to that heading.

- 7629825: A stray line such as `----` in a note's frontmatter now stops the build, which names the note and the line. Svartz used to ignore every field below it, so a note with `private: true` there was published. Page history no longer shows a revision whose frontmatter can't be read, and saving such a note opens a pull request instead of breaking the site's build.

  `extractFrontmatter` from `@svartz/plugins/routes` throws when a note's frontmatter can't be read, where it used to answer without fields.

- df64d04: The headings of a page keep their addresses whatever notes the page embeds, and each embedded heading gets an address of its own. If one of your links points at a heading that appears both on a page and in a note it embeds, it may now open the other one of the two, so check links like that.
- c6e4e97: A link to a heading finds it the way an embedded section does, by the heading's words even with a picture beside them. `[[#Costs]]` links to a heading on the same page and shows its words. Markdown links in an embedded note lead where they lead on the note's own page.
- eee55fc: Lists on wiki pages drop fewer pages and say more about mistakes. A filter works when another page type uses the same field name for links, and sorting uses the words a plugin gives its field. The build warns about a blank `where`, a list from a page type that doesn't exist, and a notice's list that hides a category.

  A notice on a section keeps the title of the note that defines it, and one that holds only an image stays as written. The line number in a frontmatter error is right after blank lines and Templater tags.

  Nothing links to a category or feed whose address a hidden password-protected note has. In a vault mounted inside another one, an alias works even where the outer vault has a note at that address.

  Theme authors: the new `tagPageHref` gives `undefined` for a tag without a page, and `listingHref` does the same for a feed or other listing, so leave the link out. `tagHrefFor` still gives every tag an address, and is deprecated. Callout components get `untitled` and `bodiless`, which say whether the author wrote a title and a body.

- 62aa3d0: Long pages, and pages with many links, build faster. In `[[one [[two]]`, only `two` is a link.
- 1c80f13: A PDF that labels another link keeps that link working on the page, and a video or PDF does in the page's Markdown copy. Uploads in a `srcset` load. Uploads written as `<media:…>`, in an unquoted HTML attribute, or in a link definition whose address sits on a quoted line of its own get addresses that work. Links and images on every line of quoted or listed HTML go to the right place in `llms-full.txt`.
- b09c085: Vaults with non-ASCII titles and bare URLs in Chinese or Japanese prose now build. An alias of a page such as `常青笔记` redirects to its encoded URL instead of failing the build. A bare URL followed by full-width punctuation, as in `http://localhost:9090，然后`, links to the URL alone.
- 7621cb5: Wiki pages carry notices. `notices: [stub]` in a page's frontmatter shows a compact banner above the article, and `> [!stub]` flags one section. Stub, outdated, disputed, needs sources and ongoing work without setup, and a note in the vault's `notices/` folder replaces one or adds another. Each notice has a page that lists what carries it, and the moderation plugin's new Page notices panel links them from the dashboard.

  A hidden password-protected note always keeps its address: no list, alias, version or other vault's redirect takes it, and the sitemap no longer names it. In the editor's Split preview, clicking a linked image in a gallery opens only the lightbox.

  Theme authors: an extension's `routes` add pages at addresses of the theme's own, and `getContentPage()` from `@svartz/ui` gives a content component the site and the title of the page it's on. A plugin's browser script names that page with `render(html, { title })`.

- 00524b9: Wikis get page types. A note in `types/` defines a type's fields, and a page that sets `type:` gets its infobox from them, with links that count as backlinks, choices as badges and colours as swatches. A type's own page lists its fields. Mistakes print build warnings and never fail the build. Nested `infobox:` blocks still work.

  Attachments with `#`, spaces or other special characters in their names load in infoboxes and blog covers. Dates in a protected note's frontmatter are still dates after it's unlocked. API docs' browser snippets work in Safari 16 and Chrome before 120.

  Theme authors: a page renderer's `detect` receives the site's entries, metadata keys and theme settings as a third argument.

- 4986b9c: A wiki article with a page type, an infobox or a hatnote shows a description above its text only when somebody wrote one, so it no longer repeats its first paragraph. The description the build makes for search results and link previews has no footnote marks or table syntax in it any more. A theme can tell the two apart: `isDescriptionGenerated` is set on an index entry whose description the build made.
- Updated dependencies [8b8c070]
- Updated dependencies [4c07d2f]
- Updated dependencies [a4280f5]
- Updated dependencies [2cb56ca]
- Updated dependencies [6a98d3d]
- Updated dependencies [5b9f083]
- Updated dependencies [1a10fbb]
- Updated dependencies [d6b25ba]
- Updated dependencies [7621cb5]
- Updated dependencies [00524b9]
- Updated dependencies [62a4843]
- Updated dependencies [4986b9c]
  - @svartz/core@2.8.0

## 2.7.0

### Minor Changes

- 0b7e0ca: `llms.txt` follows [llmstxt.org](https://llmstxt.org/) more closely. It has a `##` section per top-level folder, in explorer order, instead of one flat Pages list, and links `llms-full.txt`, a new file that holds every page's Markdown in the same order. Set `discovery: { llms: { optional: true } }` to list tag pages, folder listings and the feed under `## Optional`, which agents can skip. Every link in `llms-full.txt` is absolute, or root-relative below the deployment base without `site.url`. Each page keeps its own reference links and footnotes, and a code fence left open at the end of a page closes there. A host route at `llms-full.txt` wins, as one at `llms.txt` already did. A page whose `.md` URL a host route owns still appears in `llms-full.txt`.

  A note without a `description` now takes its first paragraph, cut at the last whole sentence within 300 characters, so a description never ends mid-sentence. A hard break counts as a space, and a note that is only an embed gets no description. This applies wherever descriptions show, including page metadata, search and RSS. Inline code and hyphenated words stay in it, and embeds stay out.

- 38c347c: Each vault served at the origin root writes its own `robots.txt`, beside `sitemap.xml`. It names the sitemap's absolute URL whenever the sitemap is on, and still admits every crawler by default. `discovery.robots` chooses who comes in: `bots: false` blocks every crawler, `training: false` keeps search engines and AI search and agent fetchers while blocking AI training crawlers such as GPTBot, ClaudeBot and Google-Extended, and `bots: false, search: true` admits only search. `rules` adds groups for any other crawler, such as `{ userAgent: "Amazonbot", disallow: ["/drafts/"] }`, and `contentSignals: { search: true, aiInput: true, aiTrain: false }` adds Cloudflare's `Content-Signal` line. A vault below the origin root, under a mount or a deployment base, writes none, since crawlers fetch only `/robots.txt`. A host app's own `robots.txt` takes priority, whether it's a route or a file in `static/`; any other file in the host's `static/` folder at the vault's mount likewise takes priority over a generated discovery file of the same name, and `svartz dev` notices one as it's added or removed.

### Patch Changes

- Updated dependencies [a766950]
- Updated dependencies [0b7e0ca]
- Updated dependencies [38c347c]
- Updated dependencies [5411016]
  - @svartz/core@2.7.0

## 2.6.0

### Minor Changes

- 1ddaf7e: A note named exactly after its folder is that folder's note, as with Obsidian's folder notes: `Guides/Guides.md` publishes at `/guides/`, names and introduces the `Guides` listing, and can't set `slug`, as `Guides/index.md` and `Guides/_index.md` do. Wikilinks to `[[Guides]]` still find it, and the `closest` and `shallowest` link strategies rank notes by where their files sit, not by their URLs.

  When a folder holds more than one folder note, `index` comes first, then `_index`, then the note named after the folder. The first present names the folder's listing and sets its `order`. It takes the folder's URL unless another note, such as a root `guides.md`, already holds it. The others take numbered URLs (`/guides-2/`), as in any collision.

  A note named after its folder that sets `slug` now fails the build, as other folder notes do: `Guides/Guides.md` with `slug: overview` used to publish at `/guides/overview/`. Before upgrading, remove its `slug`. If the old URL must keep working, add it as an alias: `aliases: [guides/overview]`.

  An account can no longer take the user page folder's own name as its handle (`users` by default), since `users/users.md` is that folder's note rather than a user page. The handle chooser offers `users-2` instead.

### Patch Changes

- 5596543: A wikilink or embed with an alias inside a table cell now resolves. Obsidian writes the alias separator there as `\|`, as in `[[Setup\|Install the sensor]]`, and Svartz used to keep the backslash in the link's target and show the link unresolved.

  The managed Turbo build task for a `cloudflare-workers` vault now caches the Worker's bundle and `wrangler.json`, which `wrangler deploy` reads, instead of `dist/`. Before, a cache hit restored no deployable Worker.

- dbf8b88: Svartz's plugin packages carry the npm keyword `svartz-plugin`, and its themes `svartz-theme`, so an npm search for either keyword finds them. Tag your own Svartz plugin or theme the same way to be found beside them.
- 04e44dd: `@svartz/plugins` exports the option types of `citations`, `oxHugoFlavoredMarkdown` and `roamFlavoredMarkdown` (`CitationOptions`, `OxHugoOptions`, `RoamOptions`), as it already exported `PresentationOptions`. A config can name them, and the API reference documents their fields.
- Updated dependencies [8f0291d]
- Updated dependencies [ba0f490]
  - @svartz/core@2.6.0

## 2.5.0

### Minor Changes

- 5178445: A plugin can say what it was made from and what it reads. `options` on `SvartzPlugin` holds plain data, such as a factory's options merged over its defaults, and `reads` lists the files its hooks read while building, as paths from the vault's folder or absolute ones. Normalization keeps both. A plugin's hooks close over their options, where nothing outside can read them, and `options` can only name a file. So `@svartz/plugin-history`'s version cache reads `options` and the contents of every `reads` file, and compiles a post's versions again when either changes. A plugin whose output depends on values it closes over should put them in `options`, and the files it reads in `reads`.

  Every option-taking plugin in `@svartz/plugins` sets `options` to its effective options: `roamFlavoredMarkdown`, `oxHugoFlavoredMarkdown`, `presentation`, `citations`, `transformGfm`, `transformSyntax` and `transformLatex`. `citations` also lists its bibliographies in `reads`, and its style when that is a `.csl` file.

  `citations` now renders every note of a build that cites the bibliography. rehype-citation resolved the bibliography's path in place, so every note after the first looked for it below the vault twice over and failed.

- 0661dc3: A second build in the same process, such as a `svartz dev` rebuild, no longer publishes a description or title the first build generated as if the note's author had written it. Parsing the same note text twice used to hand both builds one shared frontmatter object, so values a build wrote into it stayed for the next. Each parse now answers its own.

  `compileNoteVersion` also answers `resources`, the browser resources a version's steps registered, so a caller that keeps the compiled `markup` for a later build can give that build the scripts and styles the version needs.

- 3a2a761: Plugins can judge and build another version of a note, such as an earlier one from git, by the build's own rules.
  - `publishesNote(config, path, frontmatter)` answers whether the build publishes a note at `path` inside the vault with that frontmatter: discovery reads its folder, `include` and `exclude` let it through, and it isn't a draft or private, with a publication date overriding the patterns and the draft flag as before. A note it publishes may still be password-protected.
  - `keepsAttachment(config, path)` answers whether the build may publish the attachment at `path`: discovery reads its folder and `exclude` lets it through. The build publishes it once a published note references it.
  - `compileNoteVersion(ctx, note, version, options)`, called from `emitArtifacts`, compiles a version's Markdown as the build compiles the note itself: the vault's plugins run their frontmatter, link, OFM and embed stages on it among the published notes and attachments, then it compiles with the build's own Markdown steps, plus any its content alone needs, and the build's sanitizer, giving the Svelte markup a note page holds. It answers which of `options.attachments` the version references, links those `options.moved` names where it says, shows a relative link to anything `options.published` doesn't hold unresolved, and prefixes other relative URLs with `options.prefix` for a page below the note's own.

  `core:filter-unpublished` decides with `publishesNote` and `keepsAttachment`, so its behaviour is unchanged.

- 72e30fc: `@svartz/plugins/routes` exports `extractFrontmatter`, the parser the build reads frontmatter with, and `alternateRoutes(frontmatter, aliasesField)`, the routes a note's aliases ask to redirect from. A server can now work out every route a note's Markdown claims before it writes the note. `requestedSlug` accepts any object with a `path` and `frontmatter`.

### Patch Changes

- 35ef566: A folder note with no `title` is titled after its folder, as Obsidian shows it: `Guides/index.md` is "Guides", not "index". Its folder listing takes the same name.
- b0548e3: A note's raw HTML can no longer carry a script URL past the sanitizer by hiding its scheme behind a tab or newline (`java&#9;script:`), which browsers drop before reading it. `data:text/html` and `data:application/xhtml+xml` URLs are refused too, with or without a parameter after the type, and so is `vbscript:`.
- Updated dependencies [34fe812]
- Updated dependencies [142f796]
- Updated dependencies [e44be06]
- Updated dependencies [5178445]
- Updated dependencies [03747e2]
- Updated dependencies [a863185]
  - @svartz/core@2.5.0

## 2.4.0

### Minor Changes

- 7a1d5f9: Browser scripts can show HTML as the page shows notes. `context.mountContent(element)` returns a view whose `render(html)` draws the HTML through the page's content components (the host's overrides, then the theme's callout, code block, image, link and embed), sanitized as the build sanitizes, keeping the blocks a render didn't change. `@svartz/plugins/preview` renders a note's Markdown to that HTML in the browser, with GitHub Flavored Markdown, Obsidian's comments, highlights, callouts and tags, and links resolved against the published notes; it imports no Node built-ins, so it also runs in a web worker. `@svartz/plugins/content` exports the content-slot classification the build and the browser renderer share.
- 6907ba3: `@svartz/plugins/routes` exports how `core:allocate-routes` derives a note's route: `pathRoute(path)`, `requestedSlug(file)`, `routeHref(slug, mountPath)` and `isNote(file)`. Code that must predict a route, such as a server refusing a new note that would take an existing page's URL, can import it. It has no dependencies, so server bundles can import it too.
- 8bdba67: `@svartz/plugins/preview` finds attachments as the build does: from the note's folder, then by vault path, then by a file name no other attachment has, so Obsidian's shortest links such as `![chart](chart.png)` show their image. `![[…]]` attachment embeds render as images, audio, video, PDF frames or links. `renderPreview` takes the published attachments' vault paths as `attachments`, and as `sharedNames` the file names unpublished files share with them; a link to any other file, or by a shared name alone, stays unresolved. `publishedAttachments(ctx)` lists the attachments a build publishes, and `sharedAttachmentNames(ctx)` those shared names.

### Patch Changes

- 64ba28f: Preserve authored title and description properties in the index while keeping generated display values in Markdown copies.
- 9e3cabc: Preserve embed syntax inside inline, fenced, and indented code when publishing notes and rendering the Split preview, including code in embedded notes.
- 101770b: Render callouts in CRLF notes like LF notes in published pages and the Split preview.
- Updated dependencies [020d144]
- Updated dependencies [a4c869f]
- Updated dependencies [7a1d5f9]
- Updated dependencies [d7303ae]
- Updated dependencies [d01cd5e]
- Updated dependencies [e46840b]
- Updated dependencies [6172acb]
- Updated dependencies [f55f8fa]
- Updated dependencies [14bc204]
- Updated dependencies [639e96d]
  - @svartz/core@2.4.0

## 2.3.0

### Minor Changes

- e199cef: A note without a `title` is titled by its filename as written, as in Obsidian: `My Approach to Mastering.md` stays "My Approach to Mastering" and `create-plugin.md` stays "create-plugin". Add a `title` to keep a different one.
- bdc5800: `index: { markdown: true }` puts each note's body in its index entry as Markdown with links resolved, for hosts that render notes with their own renderer.

### Patch Changes

- 0a0cfba: A frontmatter date without an offset is read as UTC, so `created_at: 2023-09-08T00:00` is 8 September on every build machine rather than 7 September on one east of UTC.
- Updated dependencies [bdc5800]
  - @svartz/core@2.3.0

## 2.2.0

### Patch Changes

- @svartz/core@2.2.0

## 2.1.3

### Patch Changes

- @svartz/core@2.1.3

## 2.1.2

### Patch Changes

- @svartz/core@2.1.2

## 2.1.1

### Patch Changes

- @svartz/core@2.1.1

## 2.1.0

### Patch Changes

- @svartz/core@2.1.0

## 2.0.0

### Patch Changes

- 26588ee: `theme.base` accepts a list of themes to compose in one site: `theme: { base: ['@svartz/theme-api-docs', '@svartz/theme-mcp-docs'] }`. Svartz composes every listed theme's `extensions` with theme-minimal's `composeThemes`; the first listed theme styles the site, and the other `theme` keys apply to all of them. Each relative entry resolves from the config directory. A listed theme that exports no `extensions` fails the build.

  In `@svartz/vite`, `resolveThemeModuleIds` replaces `resolveThemeModuleId`, and `resolveThemeRuntimeImport` replaces `resolveThemeRuntimeImportId`; it returns a `ThemeImport`, the theme modules and composer for a list. `loadThemeModule` takes a map of workspace theme sources, and the CLI passes them in `SVARTZ_THEME_SOURCES` instead of `SVARTZ_THEME_SOURCE_ID` and `SVARTZ_THEME_SOURCE_PATH`.

- Updated dependencies [26588ee]
  - @svartz/core@2.0.0

## 1.2.1

### Patch Changes

- @svartz/core@1.2.1

## 1.2.0

### Patch Changes

- @svartz/core@1.2.0

## 1.1.1

### Patch Changes

- @svartz/core@1.1.1

## 1.1.0

### Minor Changes

- 67b759b: Every public page now has a Markdown copy for LLM agents at `<page>.md`, linked from the page with `<link rel="alternate" type="text/markdown">`, and each vault lists its copies in `llms.txt`. Every theme adds Copy page and View as Markdown buttons to notes. Turn it off with `discovery.llms.enabled: false`.

### Patch Changes

- Updated dependencies [67b759b]
  - @svartz/core@1.1.0

## 1.0.1

### Patch Changes

- dd069ad: Code blocks no longer emit a Svelte `a11y_no_noninteractive_tabindex` warning. The `<pre>` stays focusable so keyboards can scroll it.
- 6dd3049: Markdown links such as `[API](index.md)` resolve against the linking note's folder before vault-wide lookup, so sibling `index.md` files, `../` paths, and duplicate filenames reach the right note and its heading anchor.
- @svartz/core@1.0.1
