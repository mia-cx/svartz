---
"svartz": minor
"@svartz/plugins": minor
"@svartz/theme-minimal": minor
---

Three more mistakes in one page no longer keep the site from being published. Each gives a warning that names the page:

- a `theme:` the site doesn't have; the page uses the next folder's theme, or the site's own
- a page that two renderers claim, or whose metadata one rejects, such as an API page with a broken schema; it shows as a plain note
- an address that can't be read, such as `/50%/` or `/\`; the link leads to the site's "not found" page

If you relied on the build to fail on broken API or tool metadata, check its log for "rejected its metadata".

A tag that an address can't hold works now: `100%` has its page at `/tags/100-percent/`, and `c#` at `/tags/c-sharp/`. The page still shows the tag as you wrote it.

`ThemeSelectionError` from `@svartz/theme-minimal/runtime` is deprecated, since nothing throws it any more.
