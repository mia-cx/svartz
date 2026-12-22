---
"@svartz/plugins": minor
"@svartz/plugin-submissions": minor
"@svartz/ui": minor
"@svartz/theme-wiki": minor
"svartz": patch
---

Notes can show uploaded files as `media:<hash>.<ext>`, ahead of `@svartz/plugin-media`, which stores them in R2 and ships in a later release. The Split preview, Live Preview and Rich text show uploads as the site does: images in the space they take, videos in a player, PDFs as downloads. `@svartz/plugins/media` reads references for themes and plugins, and `assetHref` resolves them, so theme-wiki's infobox images and page types' `media` fields take uploads too. A vault with a `mountPath` no longer fails to build when a page links to a plugin's URL.
