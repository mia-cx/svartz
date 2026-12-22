# @svartz/theme-api-docs

## 2.8.0

### Patch Changes

- 00524b9: Wikis get page types. A note in `types/` defines a type's fields, and a page that sets `type:` gets its infobox from them, with links that count as backlinks, choices as badges and colours as swatches. A type's own page lists its fields. Mistakes print build warnings and never fail the build. Nested `infobox:` blocks still work.

  Attachments with `#`, spaces or other special characters in their names load in infoboxes and blog covers. Dates in a protected note's frontmatter are still dates after it's unlocked. API docs' browser snippets work in Safari 16 and Chrome before 120.

  Theme authors: a page renderer's `detect` receives the site's entries, metadata keys and theme settings as a third argument.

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

- a766950: The API and MCP docs themes document several API versions in one site. List them in `theme.versions`, such as `[{ id: "2026-04", status: "latest" }, { id: "2026-01", ref: "api/2026-01" }, { id: "2025-07", ref: "api/2025-07", status: "deprecated" }]`, and the `version` badge becomes a picker. The latest version is the vault as it stands, at its usual URLs. Every other version is the vault's folder at its git `ref`, published below its id, `/2026-01/pets/get-pet/`, and read from git without touching the checkout. The latest version's own id redirects to its pages, `/2026-04/pets/get-pet/` to `/pets/get-pet/`, so a link to a version keeps meaning that version after the next one ships. Those redirects are temporary (307) wherever a target emits one, such as Cloudflare Pages' `_redirects`, while note aliases stay permanent (308); `virtual:svartz/host` lists them apart as `routes.temporaryRedirects`, and `svartz init` adds them to a host app's generated catchall. A versioned vault's managed Turbo build is never cached, since a ref can move while its inputs stay the same.

  The picker keeps the reader on the page they're reading, or opens the version's home page when it lacks the page. A deprecated version's pages link the same page in the latest version. Search covers the version being read, and the sitemap and feed list the latest version only. Each older version's build is cached in `.svartz/vaults/<id>/versions/` and reused until its ref moves or Svartz, the config, a file a plugin reads or the lockfile changes. A vault with password groups builds every version each time, so a changed password applies to all of them.

  Several vaults in one standalone app now share one `virtual:svartz/server`, and a path is served by the vault with the deepest mount holding it. `@svartz/core` exports `describeValue`, the stable text the build caches key on.

### Patch Changes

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

### Patch Changes

- Updated dependencies [6e7aab6]
- Updated dependencies [39f24e9]
  - @svartz/ui@2.2.0
  - @svartz/theme-minimal@2.2.0
  - @svartz/core@2.2.0

## 2.1.3

### Patch Changes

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

### Minor Changes

- 65ac6c4: WebSocket endpoints and browser routes render as reference operations. `operation.protocol: websocket` shows a `WS` badge and the path, the upgrade's parameters and handshake responses, `messages` by direction, and `close` codes, with connection examples in websocat, JavaScript, and Python. `client: browser` on a REST operation shows its request as an HTML form and raw HTTP in place of cURL, fetch, and requests. Responses take `headers`, shown on the page and as an HTTP status line in the examples, and a path with a query joins its query parameters with `&`.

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

### Minor Changes

- 1debbc9: Schema trees list every `oneOf`/`anyOf` alternative with its own fields and required marks, named by its `title` or discriminator value (`kind: webhook`), including inside arrays and nested objects. A `null` type or alternative makes a field nullable: `anyOf: [{ type: string, format: uri }, { type: 'null' }]` reads `string (uri) | null`, and `type: [string, number, null]` keeps both types.

  REST request examples no longer assume JSON. They read each success response for what it holds: nothing for a 204 or a response with `empty: true`, text for `contentType: text/markdown`, bytes for `image/png`, JSON otherwise, branching on the status when successes differ. A request body with `contentType: application/x-www-form-urlencoded` or `multipart/form-data` encodes as a form. Only `bearer`, `oauth2`, `openIdConnect`, and `basic` generate an `Authorization` header; other schemes send none. `operation.server` overrides the theme's `baseUrl` for one operation, and `order` frontmatter sorts reference sidebar sections, groups, and pages.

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
- 6a78dcc: New `@svartz/theme-mcp-docs` documents MCP tools: input and output schemas, annotations, and `tools/call` examples that label tool errors and JSON-RPC errors apart. It and `@svartz/theme-api-docs` now share one reference shell from `@svartz/ui/reference`, so one site can combine REST, GraphQL, and MCP pages with `referenceTheme({ renderers: [...apiRenderers, ...mcpRenderers] })`. Each page's `operation.protocol` or `model` metadata picks its renderer, and metadata no renderer can read fails the build with the page's path. The sidebar gains a filter, nested folder groups, and fixed-width method badges beside each path. Operation pages show defaults, allowed values, limits, and "Defined in" source links.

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
