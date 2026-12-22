---
"@svartz/theme-wiki": patch
"@svartz/plugins": patch
"@svartz/core": patch
---

A wiki article with a page type, an infobox or a hatnote shows a description above its text only when somebody wrote one, so it no longer repeats its first paragraph. The description the build makes for search results and link previews has no footnote marks or table syntax in it any more. A theme can tell the two apart: `isDescriptionGenerated` is set on an index entry whose description the build made.
