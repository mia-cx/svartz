---
"@svartz/theme-wiki": minor
"@svartz/theme-minimal": minor
"@svartz/ui": minor
"@svartz/core": minor
"@svartz/plugin-moderation": minor
"@svartz/plugin-submissions": patch
---

Wiki pages carry notices. `notices: [stub]` in a page's frontmatter shows a compact banner above the article, and `> [!stub]` flags one section. Stub, outdated, disputed, needs sources and ongoing work without setup, and a note in the vault's `notices/` folder replaces one or adds another. Each notice has a page that lists what carries it, and the moderation plugin's new Page notices panel links them from the dashboard.

Theme authors: an extension's `routes` add pages at addresses of the theme's own, and `getContentPage()` from `@svartz/ui` gives a content component the site and the title of the page it's on. A plugin's browser script names that page with `render(html, { title })`.
