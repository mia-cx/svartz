---
"@svartz/plugin-submissions": minor
"@svartz/theme-wiki": patch
"@svartz/core": minor
---

On a site with uploads, people drop, paste or pick images and other files while they write, in every editor mode and in a page type's image field. Progress shows where the file will land, and one that fails can be tried again there. Photos lose their location and camera details before they leave the browser, with no loss of quality. `@svartz/plugin-media`, which stores the files, ships in a later release.

An uploaded picture in a wiki's infobox holds its space while it loads.

A plugin's browser script can offer functions to the vault's other scripts as `provides`, which they read with `context.provided(id)`.
