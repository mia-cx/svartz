# @svartz/plugin-submissions

## 2.8.0

### Minor Changes

- 4c07d2f: On a site with uploads, people drop, paste or pick images and other files while they write, in every editor mode and in a page type's image field. Progress shows where the file will land, and one that fails can be tried again there. Photos lose their location and camera details before they leave the browser, with no loss of quality. `@svartz/plugin-media`, which stores the files, ships in a later release.

  An uploaded picture in a wiki's infobox holds its space while it loads.

  A plugin's browser script can offer functions to the vault's other scripts as `provides`, which they read with `context.provided(id)`.

- 4da2c13: Opening a page's history no longer costs one of GitHub's hourly requests when nothing changed: the site keeps the list with GitHub's ETag and asks whether it still holds.
- 2b5c31a: A mistake in one page no longer keeps the whole site from being published. These give a warning in the build log:
  - a dead link or an address that isn't one, which leads to the site's "not found" page
  - `image`, `cover` or `socialImage` naming a missing file; the page gets the generated preview or the site's image
  - a `slug` that can't be used, or that another page has; the page keeps the address of its file name
  - page types that extend each other in a circle

  If you relied on the build to fail on dead links, check its log for "which this site doesn't have".

  What decides who may read a page still fails the build: properties that can't be read, and a `password_group` or `hide_locked` that makes no sense. The on-site editor now refuses to save those, and says what to change.

  Fixes: `password_group` works on `.md` pages, where only `.svx` pages could be protected, and a title with control characters gets its preview image.

- 2cb56ca: The on-site editor shows a page's type as a form. New page offers the wiki's page types, and each field gets an input that fits it: a date, a list of options, a colour, a search over the site's pages, or entries that people add and remove. Mistakes show at their field before saving. A save rewrites only the lines someone changed, so comments, quotes and order stay as they were. On a site with page types, the editor opens in Rich text until the reader picks another mode.

  A plugin's field kind can bring an `input` component for the form, which readers never download.

  Theme authors: an extension's `pageForms` gives the editor the fields of the theme's page types.

- 3a95a0a: The Reports panel covers three more cases. A moderator can unhide a comment they or someone else hid, from its report, open or closed. A report about a submission's merge commit offers to suspend whoever sent the submission. **Close submission** goes once the pull request is closed or retargeted to another branch, and one retargeted after the panel was shown comes back to the panel with a message instead of an error.
- 9fe40e3: A moderator can revert a page to any of the 1,000 changes its history lists, up from the latest 100. Each account's reverts are now limited by the submissions plugin's `guard.rateLimit` (10 an hour by default), counted apart from its saves and reviews; raise it if moderators clean up more than that. Reverted edits lose the reputation they earned even when the site's database fails right after the revert lands.
- 4da2c13: A submission that changes more than seven pages can be reviewed at once. The Submissions panel reads up to 20 pages in one request, where pages past the seventh used to show as "files you can't review" until the page was reloaded. When GitHub can't be asked for a page, the panel says so and to try again, apart from files the reviewer may not review.
- 4955ebd: Notes can show uploaded files as `media:<hash>.<ext>`, ahead of `@svartz/plugin-media`, which stores them in R2 and ships in a later release. The Split preview, Live Preview and Rich text show uploads as the site does: images in the space they take, videos in a player, PDFs as downloads. `@svartz/plugins/media` reads references for themes and plugins, and `assetHref` resolves them, so theme-wiki's infobox images and page types' `media` fields take uploads too. A vault with a `mountPath` no longer fails to build when a page links to a plugin's URL.
- 2cba00c: The wiki theme renders five callouts its own way: `main` and `see` as "Main article" and "See also" lines, `timeline` as a vertical timeline over a dated list, `gallery` as a captioned grid with a lightbox, and `spoiler` hidden behind a blur until opened. Other themes show them as ordinary callouts. Rich text's toolbar inserts each one from More callouts.

  A plain quote that contains a callout stays a quote, in every theme. Formatting several lines in Rich text no longer includes a line the selection only reaches the start of.

### Patch Changes

- 440c7b6: In Rich text, taking a callout out of another one no longer pulls the next line of the page into the outer callout. The editor also remembers which blank lines it added around a callout after a switch to another mode, and after undo and redo, so removing the callout takes them out again.
- 8b8c070: Svartz asks for newer releases of the packages it builds on, which close their published security advisories: `effect`, `hast-util-from-html`, `js-yaml`, `minimatch`, `moment`, `semver` and `sharp`. Update Svartz and reinstall to get them. Nothing about your site changes.
- 6ce65c6: Closing the on-site editor while the cursor is in a property asks before it discards what you typed there, and no longer brings back a draft you discarded. Going to another page, reloading or closing the tab keeps that text too.
- 7629825: A stray line such as `----` in a note's frontmatter now stops the build, which names the note and the line. Svartz used to ignore every field below it, so a note with `private: true` there was published. Page history no longer shows a revision whose frontmatter can't be read, and saving such a note opens a pull request instead of breaking the site's build.

  `extractFrontmatter` from `@svartz/plugins/routes` throws when a note's frontmatter can't be read, where it used to answer without fields.

- 62aa3d0: Long pages, and pages with many links, build faster. In `[[one [[two]]`, only `two` is a link.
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

- Updated dependencies [1918a88]
- Updated dependencies [d137c69]
- Updated dependencies [493573f]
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
- Updated dependencies [5b9f083]
- Updated dependencies [1a10fbb]
- Updated dependencies [3efc878]
- Updated dependencies [ccd6cec]
- Updated dependencies [d6b25ba]
- Updated dependencies [4955ebd]
- Updated dependencies [2cba00c]
- Updated dependencies [7621cb5]
- Updated dependencies [00524b9]
- Updated dependencies [62a4843]
- Updated dependencies [4986b9c]
  - @svartz/plugins@2.8.0
  - @svartz/auth@2.8.0
  - @svartz/core@2.8.0

## 2.7.0

### Patch Changes

- Updated dependencies [a766950]
- Updated dependencies [0b7e0ca]
- Updated dependencies [38c347c]
- Updated dependencies [5411016]
  - @svartz/core@2.7.0
  - @svartz/plugins@2.7.0
  - @svartz/auth@2.7.0

## 2.6.0

### Patch Changes

- b7f2573: A page's history numbers its pages from 1, as GitHub does: `?page=1` is the first page, the same as no `?page`, and `?page=10` the last, which reaches the latest 1,000 changes. `?page=0` now answers 404. `CommitReader.history` takes GitHub's page number as it is, counting from 1.
- dbf8b88: Svartz's plugin packages carry the npm keyword `svartz-plugin`, and its themes `svartz-theme`, so an npm search for either keyword finds them. Tag your own Svartz plugin or theme the same way to be found beside them.
- Updated dependencies [5596543]
- Updated dependencies [1ddaf7e]
- Updated dependencies [dbf8b88]
- Updated dependencies [8f0291d]
- Updated dependencies [04e44dd]
- Updated dependencies [ba0f490]
  - @svartz/plugins@2.6.0
  - @svartz/auth@2.6.0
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
- Updated dependencies [3aac18d]
- Updated dependencies [8c57dcf]
- Updated dependencies [72e30fc]
- Updated dependencies [b0548e3]
- Updated dependencies [2c11831]
  - @svartz/auth@2.5.0
  - @svartz/core@2.5.0
  - @svartz/plugins@2.5.0
