---
"@svartz/theme-wiki": patch
"@svartz/theme-minimal": patch
"@svartz/theme-blog": patch
"@svartz/ui": minor
"@svartz/plugins": patch
"@svartz/vite": patch
---

Lists on wiki pages drop fewer pages and say more about mistakes. A filter works when another page type uses the same field name for links, and sorting uses the words a plugin gives its field. The build warns about a blank `where`, a list from a page type that doesn't exist, and a notice's list that hides a category.

A notice on a section keeps the title of the note that defines it, and one that holds only an image stays as written. The line number in a frontmatter error is right after blank lines and Templater tags.

Nothing links to a category or feed whose address a hidden password-protected note has. In a vault mounted inside another one, an alias works even where the outer vault has a note at that address.

Theme authors: the new `tagPageHref` gives `undefined` for a tag without a page, and `listingHref` does the same for a feed or other listing, so leave the link out. `tagHrefFor` still gives every tag an address, and is deprecated. Callout components get `untitled` and `bodiless`, which say whether the author wrote a title and a body.
