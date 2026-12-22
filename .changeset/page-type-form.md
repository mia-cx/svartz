---
"@svartz/plugin-submissions": minor
"@svartz/theme-wiki": minor
"@svartz/theme-minimal": minor
"@svartz/core": minor
"@svartz/vite": minor
"@svartz/ui": minor
---

The on-site editor shows a page's type as a form. New page offers the wiki's page types, and each field gets an input that fits it: a date, a list of options, a colour, a search over the site's pages, or entries that people add and remove. Mistakes show at their field before saving. A save rewrites only the lines someone changed, so comments, quotes and order stay as they were. On a site with page types, the editor opens in Rich text until the reader picks another mode.

A plugin's field kind can bring an `input` component for the form, which readers never download.

Theme authors: an extension's `pageForms` gives the editor the fields of the theme's page types.
