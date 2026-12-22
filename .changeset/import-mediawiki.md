---
"svartz": minor
---

`svartz import <wiki>` turns a MediaWiki wiki, such as one on Miraheze or wiki.gg, into a vault. Articles arrive as Markdown with their links, footnotes, tables, galleries and infoboxes, redirects become aliases, and categories become tags. Every edit becomes a git commit by its author, people who edited without an account stay anonymous, and importing again adds only what's new. It shows the wiki's licence before it writes anything, and a mapping file can leave articles and files out. The importer is a package of its own, `@svartz/import-mediawiki`, which the project installs first.
