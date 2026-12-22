---
"@svartz/theme-wiki": minor
"@svartz/plugins": minor
"@svartz/core": minor
---

A wiki's page types can build on each other. `extends: item` starts a type from another one's fields; it can add fields and narrow choices, and its pages count as items too. The new `records` kind holds repeated groups, such as an artwork's restorations, and shows each as a group in the infobox. `category: "{value} artworks"` on a field files pages into a category by what they set, and `required: true` warns about pages that leave a field blank. Types that extend each other in a circle fail the build.

Plugin authors: titles in a file's `categories` become tags in the index.
