---
"@svartz/theme-wiki": minor
"@svartz/theme-minimal": minor
"@svartz/plugins": patch
"@svartz/core": patch
"@svartz/ui": patch
"@svartz/vite": patch
"@svartz/theme-api-docs": patch
---

Wikis get page types. A note in `types/` defines a type's fields, and a page that sets `type:` gets its infobox from them, with links that count as backlinks, choices as badges and colours as swatches. A type's own page lists its fields. Mistakes print build warnings and never fail the build. Nested `infobox:` blocks still work.

Attachments with `#`, spaces or other special characters in their names load in infoboxes and blog covers. Dates in a protected note's frontmatter are still dates after it's unlocked. API docs' browser snippets work in Safari 16 and Chrome before 120.

Theme authors: a page renderer's `detect` receives the site's entries, metadata keys and theme settings as a third argument.
