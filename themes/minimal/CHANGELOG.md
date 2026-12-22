# @svartz/theme-minimal

## 2.8.0

### Minor Changes

- 2cb56ca: The on-site editor shows a page's type as a form. New page offers the wiki's page types, and each field gets an input that fits it: a date, a list of options, a colour, a search over the site's pages, or entries that people add and remove. Mistakes show at their field before saving. A save rewrites only the lines someone changed, so comments, quotes and order stay as they were. On a site with page types, the editor opens in Rich text until the reader picks another mode.

  A plugin's field kind can bring an `input` component for the form, which readers never download.

  Theme authors: an extension's `pageForms` gives the editor the fields of the theme's page types.

- 5b9f083: Plugins can add field kinds to the wiki's page types. A plugin's `fieldKinds` names a file that reads the value and a Svelte component that shows it, and both can live in the site's own repository. Two plugins that register one kind, or one that takes a built-in kind's name, fail the build by name.

  A build that fails in a plugin now prints each plugin's error, not only the stage it failed in. A build also fails when browser code imports a plugin's server module.

- ccd6cec: Three more mistakes in one page no longer keep the site from being published. Each gives a warning that names the page:
  - a `theme:` the site doesn't have; the page uses the next folder's theme, or the site's own
  - a page that two renderers claim, or whose metadata one rejects, such as an API page with a broken schema; it shows as a plain note
  - an address that can't be read, such as `/50%/` or `/\`; the link leads to the site's "not found" page

  If you relied on the build to fail on broken API or tool metadata, check its log for "rejected its metadata".

  A tag that an address can't hold works now: `100%` has its page at `/tags/100-percent/`, and `c#` at `/tags/c-sharp/`. The page still shows the tag as you wrote it.

  `ThemeSelectionError` from `@svartz/theme-minimal/runtime` is deprecated, since nothing throws it any more.

- 7621cb5: Wiki pages carry notices. `notices: [stub]` in a page's frontmatter shows a compact banner above the article, and `> [!stub]` flags one section. Stub, outdated, disputed, needs sources and ongoing work without setup, and a note in the vault's `notices/` folder replaces one or adds another. Each notice has a page that lists what carries it, and the moderation plugin's new Page notices panel links them from the dashboard.

  A hidden password-protected note always keeps its address: no list, alias, version or other vault's redirect takes it, and the sitemap no longer names it. In the editor's Split preview, clicking a linked image in a gallery opens only the lightbox.

  Theme authors: an extension's `routes` add pages at addresses of the theme's own, and `getContentPage()` from `@svartz/ui` gives a content component the site and the title of the page it's on. A plugin's browser script names that page with `render(html, { title })`.

- 00524b9: Wikis get page types. A note in `types/` defines a type's fields, and a page that sets `type:` gets its infobox from them, with links that count as backlinks, choices as badges and colours as swatches. A type's own page lists its fields. Mistakes print build warnings and never fail the build. Nested `infobox:` blocks still work.

  Attachments with `#`, spaces or other special characters in their names load in infoboxes and blog covers. Dates in a protected note's frontmatter are still dates after it's unlocked. API docs' browser snippets work in Safari 16 and Chrome before 120.

  Theme authors: a page renderer's `detect` receives the site's entries, metadata keys and theme settings as a third argument.

### Patch Changes

- 1918a88: A date the calendar doesn't have, such as `2026-02-30`, no longer turns into another day. It stays as written, a note's own dates fall back to git or the file, and the build names the note and the field.

  The table of contents shows the words of a heading with a link, highlight or picture, where it showed HTML or a file name, and its entries lead to the heading. In `.svx` notes, a web address in Chinese or Japanese text ends at the punctuation after it, as in other notes.

  The phone menu moves focus to its first control in Safari 16 too.

- eee55fc: Lists on wiki pages drop fewer pages and say more about mistakes. A filter works when another page type uses the same field name for links, and sorting uses the words a plugin gives its field. The build warns about a blank `where`, a list from a page type that doesn't exist, and a notice's list that hides a category.

  A notice on a section keeps the title of the note that defines it, and one that holds only an image stays as written. The line number in a frontmatter error is right after blank lines and Templater tags.

  Nothing links to a category or feed whose address a hidden password-protected note has. In a vault mounted inside another one, an alias works even where the outer vault has a note at that address.

  Theme authors: the new `tagPageHref` gives `undefined` for a tag without a page, and `listingHref` does the same for a feed or other listing, so leave the link out. `tagHrefFor` still gives every tag an address, and is deprecated. Callout components get `untitled` and `bodiless`, which say whether the author wrote a title and a body.

- 84bff16: On a phone, picking a heading under Contents closes the menu and goes on from that heading, and so does going back to another heading of the page. The menu used to stay open over it.
- 1a10fbb: **Check your private pages.** Until now only a plain `private: true` kept a page out. Pages with `private: yes`, `private: "true"`, `on`, `1` or a property name written another way, such as `Private: true`, were public. So were drafts marked like that, and pages with `publish: false`, which Svartz didn't read. If a page of yours says any of these, people may have seen it, and search engines may still hold a copy.

  From this release those pages stay out. Only `false`, `no`, `off`, `0` and a blank value leave a page public. Anything else that isn't a clear yes keeps it out too, with a warning that names the page and the value. The same goes for `hidden`, `encrypted` and `hide_locked`, and page history and the on-site editor's server judge a page the same way.
  - `publish: false` keeps a page out, as in Obsidian Publish.
  - `published_at` publishes a draft only for a yes or a date it can be sure of. That is `2026-04-01`, `1 April 2026`, `1 Apr 2026`, `April 1, 2026` and `Apr 1, 2026`, each with or without a time, or a date in the vault's `dateFormat`. `published_at: no`, or any other text, used to publish it. A date such as `02/03/26` no longer does, since nobody can tell which day it is.
  - `Password-Group` or `passwordGroup` protects a page like `password_group`.

  Some pages may leave your site with this release. The build log names each one whose value is unclear.

  For plugin and theme authors: `pageAccess` from `@svartz/core` reads all of this from a page's properties. Use it instead of comparing `private` or `draft` with `true`.

- Updated dependencies [8b8c070]
- Updated dependencies [95b8990]
- Updated dependencies [4c07d2f]
- Updated dependencies [a4280f5]
- Updated dependencies [eee55fc]
- Updated dependencies [b09c085]
- Updated dependencies [2cb56ca]
- Updated dependencies [6a98d3d]
- Updated dependencies [5b9f083]
- Updated dependencies [1a10fbb]
- Updated dependencies [d6b25ba]
- Updated dependencies [4955ebd]
- Updated dependencies [2cba00c]
- Updated dependencies [7621cb5]
- Updated dependencies [00524b9]
- Updated dependencies [62a4843]
- Updated dependencies [4986b9c]
  - @svartz/core@2.8.0
  - @svartz/ui@2.8.0

## 2.7.0

### Minor Changes

- 5411016: Every page describes itself in JSON-LD when the vault sets `site.url`. Each page carries the site's `WebSite`, a note adds its `Article` (title, description, dates, URL, `site.author` and social image), and a page that shows breadcrumbs adds its `BreadcrumbList`. The docs theme publishes guides as `TechArticle` and symbol pages as `APIReference`; the API and MCP docs themes publish operations, tools and schemas as `APIReference`; the blog publishes posts as `BlogPosting`, described by the post's `excerpt` and by its own `author` when it names them. The blog and the wiki show no breadcrumbs, so they publish none. `<` is escaped in the script, so note text can't close it.

  A theme maps its own page kinds with `structuredData`: on a theme-minimal extension it maps the article of each note the theme renders, and learns which renderer claimed it. The new `chrome.breadcrumbs` flag hides minimal's breadcrumbs and their structured data together.

### Patch Changes

- 7e8955a: Every first-party theme with sidebars (minimal, docs, wiki, API and MCP docs) shares one frame: at most `--sv-frame-width` (92rem) wide, `--sv-side-width` (16rem) sidebars, and Quartz's breakpoints. At 75rem a right column moves under the page, and at 50rem the explorer becomes a drawer. Docs' contents column grows from 13rem to 16rem, wiki's sidebar from 14rem to 16rem, and API docs narrow from 100rem to 92rem.
- Updated dependencies [a55dc75]
- Updated dependencies [a766950]
- Updated dependencies [323d965]
- Updated dependencies [0b7e0ca]
- Updated dependencies [38c347c]
- Updated dependencies [7e8955a]
- Updated dependencies [5411016]
- Updated dependencies [768e229]
  - @svartz/ui@2.7.0
  - @svartz/core@2.7.0

## 2.6.0

### Patch Changes

- 4334c0f: A focused control at the edge of a side column, such as the search button under the site title, shows its whole focus ring. The scrolling columns used to clip its outer edge.
- dbf8b88: Svartz's plugin packages carry the npm keyword `svartz-plugin`, and its themes `svartz-theme`, so an npm search for either keyword finds them. Tag your own Svartz plugin or theme the same way to be found beside them.
- Updated dependencies [8f0291d]
- Updated dependencies [ba0f490]
- Updated dependencies [67eb970]
  - @svartz/core@2.6.0
  - @svartz/ui@2.6.0

## 2.5.0

### Patch Changes

- Updated dependencies [34fe812]
- Updated dependencies [142f796]
- Updated dependencies [e44be06]
- Updated dependencies [5178445]
- Updated dependencies [03747e2]
- Updated dependencies [a863185]
  - @svartz/core@2.5.0
  - @svartz/ui@2.5.0

## 2.4.0

### Minor Changes

- 9d8dbee: A theme-minimal site shows annotations on every note once it enables `auth` and `annotations`, with no code, and so does every theme that extends minimal. theme-minimal marks each note's body with `data-svartz-note="<slug>"`; the plugin's browser script attaches there after each navigation, keyed by the slug, and detaches when the reader leaves. List pages and password-protected notes get none.
- 2624a50: Plugins can add actions to every page. Each note's page actions end with a page-actions region (`[data-svartz-region="page-actions"]`), and every page has a site-actions region (`[data-svartz-region="site-actions"]`) in the rail or site navigation, inside the phone drawer on narrow screens. A plugin's browser script mounts links or buttons there and removes them in its cleanup; empty regions take no space. The wiki shows page actions beside the article title and site actions under Random page. Theme authors place the new `SiteActions` component from `@svartz/ui`, and `PageActions` now renders on notes without a Markdown copy.

### Patch Changes

- Updated dependencies [020d144]
- Updated dependencies [a4c869f]
- Updated dependencies [7a1d5f9]
- Updated dependencies [d7303ae]
- Updated dependencies [d01cd5e]
- Updated dependencies [e46840b]
- Updated dependencies [6172acb]
- Updated dependencies [f55f8fa]
- Updated dependencies [dafcfc9]
- Updated dependencies [14bc204]
- Updated dependencies [639e96d]
- Updated dependencies [274ba31]
- Updated dependencies [6681829]
- Updated dependencies [2624a50]
  - @svartz/core@2.4.0
  - @svartz/ui@2.4.0

## 2.3.0

### Patch Changes

- Updated dependencies [276d9a0]
- Updated dependencies [bdc5800]
  - @svartz/ui@2.3.0
  - @svartz/core@2.3.0

## 2.2.0

### Minor Changes

- 39f24e9: `theme.logo` shows a site's mark before its title in every theme's header. `src` is the mark; an optional `dark` replaces it in dark mode, following the reader's pinned colour mode or else the OS. Paths from the site root get the deployment base; URLs pass through. `SiteLogo` renders it for custom headers.

### Patch Changes

- Updated dependencies [6e7aab6]
- Updated dependencies [39f24e9]
  - @svartz/ui@2.2.0
  - @svartz/core@2.2.0

## 2.1.3

### Patch Changes

- 4cd36f7: Two link labels that share a URL in `nav` or `footer.links` no longer crash the page. The blog footer shows a label in both lists once.

  Vite no longer fails its dependency scan on `ColorModeToggle`, so the first browser test run in a theme stops reloading mid-run.

- Updated dependencies [4cd36f7]
  - @svartz/ui@2.1.3
  - @svartz/core@2.1.3

## 2.1.2

### Patch Changes

- Updated dependencies [cbad902]
  - @svartz/ui@2.1.2
  - @svartz/core@2.1.2

## 2.1.1

### Patch Changes

- Updated dependencies [3209fb1]
  - @svartz/ui@2.1.1
  - @svartz/core@2.1.1

## 2.1.0

### Patch Changes

- @svartz/core@2.1.0
  - @svartz/ui@2.1.0

## 2.0.0

### Major Changes

- 0c0fb62: Every default theme now extends theme-minimal, and themes compose. Minimal's layout is the one shell. A theme declares only what differs: a frame, any region (header, explorer, page head, right column, page foot, footer), page renderers that claim pages from their frontmatter, list pages, and chrome switches. Regions a theme doesn't swap stay minimal's, and swapped ones receive minimal's shell state: the explorer tree, the current folder path, contents, and previous and next.

  `composeThemes(extensions, config)` from `@svartz/theme-minimal` (build) and `@svartz/theme-minimal/runtime` combines themes in one site. The first theme styles the site. Each page renders with the theme its frontmatter picks: its own `theme:`, then the nearest folder note's, then whichever theme's renderer detects it (`operation`, `model`), then the first theme. A folder note's `theme:` also picks how that folder's page lists. Two themes claiming one page, or an unknown `theme:`, fails the build with the page's path.

  Docs, wiki, and blog keep their look as minimal extensions. Docs keeps its top bar, and symbol pages list in the explorer with kind badges. Wiki keeps its section bar, portal rail, infobox articles, and main page. Blog keeps its header, post feed, and archive. Every one now gets minimal's previous and next links and contents, unless its chrome turns them off.

  The API and MCP themes are minimal extensions with the reference frame: a top bar, minimal's explorer nested at any depth with method and TOOL badges and a filter, and examples in a wide right column. Guides get contents on the right, and every page gets previous and next links. Prerendered pages open the current page's folders and show previous and next without JavaScript. The explorer keeps folders closed when an open folder sits inside a closed one, and the phone drawer focuses its filter, closes on Escape, and makes the page behind it inert.

  Migration: `referenceTheme`, `ReferenceLayout`, `ReferenceNav`, the reference nav model, and the renderer registry are gone from `@svartz/ui/reference`. A site that combined API and MCP pages deletes its `theme/` folder and lists the themes in config:

  ```ts
  theme: { base: ['@svartz/theme-api-docs', '@svartz/theme-mcp-docs'], baseUrl: 'https://api.example.com' }
  ```

  Vaults that use one default theme only bump versions.

### Patch Changes

- Updated dependencies [26588ee]
- Updated dependencies [0c0fb62]
  - @svartz/core@2.0.0
  - @svartz/ui@2.0.0

## 1.2.1

### Patch Changes

- Updated dependencies [ce77637]
  - @svartz/ui@1.2.1
  - @svartz/core@1.2.1

## 1.2.0

### Patch Changes

- Updated dependencies [1debbc9]
  - @svartz/ui@1.2.0
  - @svartz/core@1.2.0

## 1.1.1

### Patch Changes

- @svartz/core@1.1.1
  - @svartz/ui@1.1.1

## 1.1.0

### Minor Changes

- 67b759b: Every public page now has a Markdown copy for LLM agents at `<page>.md`, linked from the page with `<link rel="alternate" type="text/markdown">`, and each vault lists its copies in `llms.txt`. Every theme adds Copy page and View as Markdown buttons to notes. Turn it off with `discovery.llms.enabled: false`.
- c2b31c8: Notes and folders can set their place in the explorer and the wiki section bar with an `order` number in their frontmatter, lowest first. A folder takes its folder note's `order`; anything without one follows in title order.

### Patch Changes

- Updated dependencies [67b759b]
- Updated dependencies [c2b31c8]
- Updated dependencies [6a78dcc]
  - @svartz/core@1.1.0
  - @svartz/ui@1.1.0

## 1.0.1

### Patch Changes

- @svartz/ui@1.0.1
  - @svartz/core@1.0.1
