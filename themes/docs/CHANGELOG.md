# @svartz/theme-docs

## 2.8.0

### Patch Changes

- 95b8990: Docs' search bar lines up with the page column, as it already does on API docs. API and MCP reference pages narrow to a 40rem reading width, which leaves their request and response examples about 454px, enough to fit a typical curl request on one line.
- Updated dependencies [1918a88]
- Updated dependencies [8b8c070]
- Updated dependencies [95b8990]
- Updated dependencies [4c07d2f]
- Updated dependencies [a4280f5]
- Updated dependencies [eee55fc]
- Updated dependencies [b09c085]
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
  - @svartz/theme-minimal@2.8.0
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
  - @svartz/theme-minimal@2.7.0

## 2.6.0

### Minor Changes

- 67eb970: Symbol pages link `[[Name]]` in signatures, in member signatures and in type parameter defaults, as they already did in parameter types. A member takes a `default`, shown under its description, so an options interface lists each field's type, default and description:

  ```yaml
  members:
    - {
        name: mode,
        kind: property,
        signature: "mode?: [[Mode]]",
        default: '`"light"`',
      }
  ```

  A class with a `constructor` member renders again; it used to fail the build.

  A frontmatter wikilink that names a note by its vault path now resolves when the file name has an underscore, as in `[[reference/api/core/CONTRACT_VERSION|CONTRACT_VERSION]]`.

### Patch Changes

- dbf8b88: Svartz's plugin packages carry the npm keyword `svartz-plugin`, and its themes `svartz-theme`, so an npm search for either keyword finds them. Tag your own Svartz plugin or theme the same way to be found beside them.
- Updated dependencies [4334c0f]
- Updated dependencies [dbf8b88]
- Updated dependencies [8f0291d]
- Updated dependencies [ba0f490]
- Updated dependencies [67eb970]
  - @svartz/theme-minimal@2.6.0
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
  - @svartz/theme-minimal@2.5.0

## 2.4.0

### Minor Changes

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
- Updated dependencies [9d8dbee]
- Updated dependencies [14bc204]
- Updated dependencies [639e96d]
- Updated dependencies [274ba31]
- Updated dependencies [6681829]
- Updated dependencies [2624a50]
  - @svartz/core@2.4.0
  - @svartz/ui@2.4.0
  - @svartz/theme-minimal@2.4.0

## 2.3.0

### Patch Changes

- Updated dependencies [276d9a0]
- Updated dependencies [bdc5800]
  - @svartz/ui@2.3.0
  - @svartz/core@2.3.0
  - @svartz/theme-minimal@2.3.0

## 2.2.0

### Minor Changes

- 39f24e9: `theme.logo` shows a site's mark before its title in every theme's header. `src` is the mark; an optional `dark` replaces it in dark mode, following the reader's pinned colour mode or else the OS. Paths from the site root get the deployment base; URLs pass through. `SiteLogo` renders it for custom headers.

### Patch Changes

- Updated dependencies [6e7aab6]
- Updated dependencies [39f24e9]
  - @svartz/ui@2.2.0
  - @svartz/theme-minimal@2.2.0
  - @svartz/core@2.2.0

## 2.1.3

### Patch Changes

- 4cd36f7: Two link labels that share a URL in `nav` or `footer.links` no longer crash the page. The blog footer shows a label in both lists once.

  Vite no longer fails its dependency scan on `ColorModeToggle`, so the first browser test run in a theme stops reloading mid-run.

- Updated dependencies [4cd36f7]
  - @svartz/theme-minimal@2.1.3
  - @svartz/ui@2.1.3
  - @svartz/core@2.1.3

## 2.1.2

### Patch Changes

- Updated dependencies [cbad902]
  - @svartz/ui@2.1.2
  - @svartz/theme-minimal@2.1.2
  - @svartz/core@2.1.2

## 2.1.1

### Patch Changes

- Updated dependencies [3209fb1]
  - @svartz/ui@2.1.1
  - @svartz/theme-minimal@2.1.1
  - @svartz/core@2.1.1

## 2.1.0

### Patch Changes

- @svartz/core@2.1.0
  - @svartz/ui@2.1.0
  - @svartz/theme-minimal@2.1.0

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
  - @svartz/theme-minimal@2.0.0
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
