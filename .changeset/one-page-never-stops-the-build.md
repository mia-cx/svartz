---
"svartz": minor
"@svartz/plugins": minor
"@svartz/vite": patch
"@svartz/theme-wiki": minor
"@svartz/plugin-submissions": minor
---

A mistake in one page no longer keeps the whole site from being published. These give a warning in the build log:

- a dead link or an address that isn't one, which leads to the site's "not found" page
- `image`, `cover` or `socialImage` naming a missing file; the page gets the generated preview or the site's image
- a `slug` that can't be used, or that another page has; the page keeps the address of its file name
- page types that extend each other in a circle

If you relied on the build to fail on dead links, check its log for "which this site doesn't have".

What decides who may read a page still fails the build: properties that can't be read, and a `password_group` or `hide_locked` that makes no sense. The on-site editor now refuses to save those, and says what to change.

Fixes: `password_group` works on `.md` pages, where only `.svx` pages could be protected, and a title with control characters gets its preview image.
