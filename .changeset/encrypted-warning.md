---
"@svartz/core": minor
"@svartz/plugins": minor
---

The build warns about a page with `encrypted: true` and no `password_group`. Everyone can read such a page: `encrypted` only keeps it out of feeds, sitemaps and `llms.txt`. Use `password_group` to protect a page, or `private: true` to keep it out of the site. What `encrypted` does hasn't changed.
