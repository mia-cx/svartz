# @svartz/plugin-history

## 2.8.0

### Minor Changes

- 9fe40e3: A moderator can revert a page to any of the 1,000 changes its history lists, up from the latest 100. Each account's reverts are now limited by the submissions plugin's `guard.rateLimit` (10 an hour by default), counted apart from its saves and reviews; raise it if moderators clean up more than that. Reverted edits lose the reputation they earned even when the site's database fails right after the revert lands.

### Patch Changes

- d137c69: A page that is nested too deeply is left out with a warning, and the rest of the site is published.
- 7629825: A stray line such as `----` in a note's frontmatter now stops the build, which names the note and the line. Svartz used to ignore every field below it, so a note with `private: true` there was published. Page history no longer shows a revision whose frontmatter can't be read, and saving such a note opens a pull request instead of breaking the site's build.

  `extractFrontmatter` from `@svartz/plugins/routes` throws when a note's frontmatter can't be read, where it used to answer without fields.

- 4da2c13: Opening a page's history no longer costs one of GitHub's hourly requests when nothing changed: the site keeps the list with GitHub's ETag and asks whether it still holds.
- 218171d: A link to a heading in an older version of a page follows the heading when the note it is in changes.
- 62aa3d0: Long pages, and pages with many links, build faster. In `[[one [[two]]`, only `two` is a link.
- 1a10fbb: **Check your private pages.** Until now only a plain `private: true` kept a page out. Pages with `private: yes`, `private: "true"`, `on`, `1` or a property name written another way, such as `Private: true`, were public. So were drafts marked like that, and pages with `publish: false`, which Svartz didn't read. If a page of yours says any of these, people may have seen it, and search engines may still hold a copy.

  From this release those pages stay out. Only `false`, `no`, `off`, `0` and a blank value leave a page public. Anything else that isn't a clear yes keeps it out too, with a warning that names the page and the value. The same goes for `hidden`, `encrypted` and `hide_locked`, and page history and the on-site editor's server judge a page the same way.
  - `publish: false` keeps a page out, as in Obsidian Publish.
  - `published_at` publishes a draft only for a yes or a date it can be sure of. That is `2026-04-01`, `1 April 2026`, `1 Apr 2026`, `April 1, 2026` and `Apr 1, 2026`, each with or without a time, or a date in the vault's `dateFormat`. `published_at: no`, or any other text, used to publish it. A date such as `02/03/26` no longer does, since nobody can tell which day it is.
  - `Password-Group` or `passwordGroup` protects a page like `password_group`.

  Some pages may leave your site with this release. The build log names each one whose value is unclear.

  For plugin and theme authors: `pageAccess` from `@svartz/core` reads all of this from a page's properties. Use it instead of comparing `private` or `draft` with `true`.

- Updated dependencies [440c7b6]
- Updated dependencies [1918a88]
- Updated dependencies [d137c69]
- Updated dependencies [493573f]
- Updated dependencies [8b8c070]
- Updated dependencies [6ce65c6]
- Updated dependencies [4c07d2f]
- Updated dependencies [af1a4d2]
- Updated dependencies [bf6292f]
- Updated dependencies [a4280f5]
- Updated dependencies [b72eee9]
- Updated dependencies [7629825]
- Updated dependencies [df64d04]
- Updated dependencies [c6e4e97]
- Updated dependencies [4da2c13]
- Updated dependencies [2fb3674]
- Updated dependencies [eee55fc]
- Updated dependencies [62aa3d0]
- Updated dependencies [1c80f13]
- Updated dependencies [b09c085]
- Updated dependencies [2b5c31a]
- Updated dependencies [2cb56ca]
- Updated dependencies [6a98d3d]
- Updated dependencies [5b9f083]
- Updated dependencies [1a10fbb]
- Updated dependencies [3a95a0a]
- Updated dependencies [9fe40e3]
- Updated dependencies [4da2c13]
- Updated dependencies [3efc878]
- Updated dependencies [ccd6cec]
- Updated dependencies [d6b25ba]
- Updated dependencies [4955ebd]
- Updated dependencies [2cba00c]
- Updated dependencies [7621cb5]
- Updated dependencies [00524b9]
- Updated dependencies [62a4843]
- Updated dependencies [4986b9c]
  - @svartz/plugin-submissions@2.8.0
  - @svartz/plugins@2.8.0
  - @svartz/auth@2.8.0
  - @svartz/core@2.8.0

## 2.7.0

### Patch Changes

- a766950: The API and MCP docs themes document several API versions in one site. List them in `theme.versions`, such as `[{ id: "2026-04", status: "latest" }, { id: "2026-01", ref: "api/2026-01" }, { id: "2025-07", ref: "api/2025-07", status: "deprecated" }]`, and the `version` badge becomes a picker. The latest version is the vault as it stands, at its usual URLs. Every other version is the vault's folder at its git `ref`, published below its id, `/2026-01/pets/get-pet/`, and read from git without touching the checkout. The latest version's own id redirects to its pages, `/2026-04/pets/get-pet/` to `/pets/get-pet/`, so a link to a version keeps meaning that version after the next one ships. Those redirects are temporary (307) wherever a target emits one, such as Cloudflare Pages' `_redirects`, while note aliases stay permanent (308); `virtual:svartz/host` lists them apart as `routes.temporaryRedirects`, and `svartz init` adds them to a host app's generated catchall. A versioned vault's managed Turbo build is never cached, since a ref can move while its inputs stay the same.

  The picker keeps the reader on the page they're reading, or opens the version's home page when it lacks the page. A deprecated version's pages link the same page in the latest version. Search covers the version being read, and the sitemap and feed list the latest version only. Each older version's build is cached in `.svartz/vaults/<id>/versions/` and reused until its ref moves or Svartz, the config, a file a plugin reads or the lockfile changes. A vault with password groups builds every version each time, so a changed password applies to all of them.

  Several vaults in one standalone app now share one `virtual:svartz/server`, and a path is served by the vault with the deepest mount holding it. `@svartz/core` exports `describeValue`, the stable text the build caches key on.

- Updated dependencies [a766950]
- Updated dependencies [0b7e0ca]
- Updated dependencies [38c347c]
- Updated dependencies [5411016]
  - @svartz/core@2.7.0
  - @svartz/plugins@2.7.0
  - @svartz/plugin-submissions@2.7.0
  - @svartz/auth@2.7.0

## 2.6.0

### Patch Changes

- b7f2573: A page's history numbers its pages from 1, as GitHub does: `?page=1` is the first page, the same as no `?page`, and `?page=10` the last, which reaches the latest 1,000 changes. `?page=0` now answers 404. `CommitReader.history` takes GitHub's page number as it is, counting from 1.
- dbf8b88: Svartz's plugin packages carry the npm keyword `svartz-plugin`, and its themes `svartz-theme`, so an npm search for either keyword finds them. Tag your own Svartz plugin or theme the same way to be found beside them.
- Updated dependencies [5596543]
- Updated dependencies [1ddaf7e]
- Updated dependencies [b7f2573]
- Updated dependencies [dbf8b88]
- Updated dependencies [8f0291d]
- Updated dependencies [04e44dd]
- Updated dependencies [ba0f490]
  - @svartz/plugins@2.6.0
  - @svartz/auth@2.6.0
  - @svartz/plugin-submissions@2.6.0
  - @svartz/core@2.6.0

## 2.5.0

### Minor Changes

- 7e8db9e: The community wiki plugins are on npm. `@svartz/plugin-submissions` turns readers' edits and new pages into commits or pull requests, `@svartz/plugin-history` gives every page a history with diffs and the wiki a Recent changes list, and `@svartz/plugin-moderation` lets readers report problems and moderators handle them from the dashboard. They ship in the fixed version group with the rest of Svartz.

### Patch Changes

- Updated dependencies [03747e2]
- Updated dependencies [7f28eb7]
- Updated dependencies [8677494]
- Updated dependencies [22acec7]
- Updated dependencies [34fe812]
- Updated dependencies [c2b0f0d]
- Updated dependencies [11aedab]
- Updated dependencies [7119bad]
- Updated dependencies [142f796]
- Updated dependencies [142f796]
- Updated dependencies [e44be06]
- Updated dependencies [b82cf41]
- Updated dependencies [35ef566]
- Updated dependencies [f6cf60e]
- Updated dependencies [e42d690]
- Updated dependencies [5178445]
- Updated dependencies [03747e2]
- Updated dependencies [a863185]
- Updated dependencies [0661dc3]
- Updated dependencies [3a2a761]
- Updated dependencies [7e8db9e]
- Updated dependencies [3aac18d]
- Updated dependencies [8c57dcf]
- Updated dependencies [72e30fc]
- Updated dependencies [b0548e3]
- Updated dependencies [2c11831]
  - @svartz/auth@2.5.0
  - @svartz/core@2.5.0
  - @svartz/plugins@2.5.0
  - @svartz/plugin-submissions@2.5.0
