---
"@svartz/core": minor
"@svartz/plugins": minor
"@svartz/vite": patch
"@svartz/theme-minimal": patch
"@svartz/theme-wiki": patch
"@svartz/plugin-submissions": patch
"@svartz/plugin-history": patch
---

**Check your private pages.** Until now only a plain `private: true` kept a page out. Pages with `private: yes`, `private: "true"`, `on`, `1` or a property name written another way, such as `Private: true`, were public. So were drafts marked like that, and pages with `publish: false`, which Svartz didn't read. If a page of yours says any of these, people may have seen it, and search engines may still hold a copy.

From this release those pages stay out. Only `false`, `no`, `off`, `0` and a blank value leave a page public. Anything else that isn't a clear yes keeps it out too, with a warning that names the page and the value. The same goes for `hidden`, `encrypted` and `hide_locked`, and page history and the on-site editor's server judge a page the same way.

- `publish: false` keeps a page out, as in Obsidian Publish.
- `published_at` publishes a draft only for a yes or a date it can be sure of. That is `2026-04-01`, `1 April 2026`, `1 Apr 2026`, `April 1, 2026` and `Apr 1, 2026`, each with or without a time, or a date in the vault's `dateFormat`. `published_at: no`, or any other text, used to publish it. A date such as `02/03/26` no longer does, since nobody can tell which day it is.
- `Password-Group` or `passwordGroup` protects a page like `password_group`.

Some pages may leave your site with this release. The build log names each one whose value is unclear.

For plugin and theme authors: `pageAccess` from `@svartz/core` reads all of this from a page's properties. Use it instead of comparing `private` or `draft` with `true`.
