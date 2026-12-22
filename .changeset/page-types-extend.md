---
"@svartz/theme-wiki": minor
"@svartz/plugins": minor
"@svartz/core": minor
---

A wiki's page types can build on each other. `extends: item` starts a type from another one's fields; it can add fields and narrow choices, and its pages count as items too. The new `records` kind holds repeated groups, such as an artwork's restorations, and shows each as a group in the infobox. `category: "{value} artworks"` on a field files pages into a category by what they set, and `required: true` warns about pages that leave a field blank. Types that extend each other in a circle give a warning.

In a wiki whose page types give categories, a tag written with spaces, such as `Griefed artworks`, is read as a category's title and gets the address `griefed-artworks`. Other vaults' tag addresses stay as they are.

Plugin authors: titles in a file's `categories` become tags in the index.
