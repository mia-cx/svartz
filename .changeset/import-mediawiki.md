---
"svartz": minor
---

`svartz import <wiki>` turns a MediaWiki wiki, such as one on Miraheze or wiki.gg, into a vault. Articles arrive as Markdown with their links, footnotes, tables, galleries and infoboxes, redirects become aliases, and categories become tags. It shows the wiki's licence before it writes anything, and a mapping file can leave articles out. The importer is a package of its own, `@svartz/import-mediawiki`, which the project installs first.
