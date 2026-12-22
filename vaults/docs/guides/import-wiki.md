---
title: "Import a wiki"
description: "Bring a MediaWiki wiki, such as one on Miraheze or wiki.gg, into a vault."
---

`svartz import` reads a MediaWiki wiki over its public API and writes each current article as a note.

```sh
npm install -D svartz @svartz/import-mediawiki
npx svartz import wikiplace.live
npx svartz init --vault vault --theme wiki
```

Give it the wiki's address, or any page on it. The importer shows the licence the wiki publishes under and asks before it writes anything. Add `--yes` to accept the licence without being asked.

| Flag | Default |
| --- | --- |
| `--vault <path>` | `vault`. The folder to write to. A note that's already there stays as it is. |
| `--mapping <file>` | None. The articles to leave out. |
| `--page <title>` | Every article. Import this one alone; repeat for more. |
| `--yes` | Off. Accept the licence without being asked. |

## What arrives

- Headings, lists, tables, links, footnotes and images become Markdown. The wiki's main page becomes the vault's `index.md`.
- Links between articles become wikilinks. A redirect becomes an alias of the article it leads to.
- Categories become tags, except those the wiki hides.
- Images, sound and video keep pointing at the source wiki.
- A gallery becomes a `[!gallery]` callout with each caption under its image.
- An infobox becomes its images and a table, where it sat in the article. Other templates keep what they showed.
- A table that Markdown can't hold, such as one with merged cells, stays HTML. So does a table readers can fold.

Two notes come with the articles. `Source licence` credits the wiki and is published with them. `Import report` is private and lists what needs a look: templates, missing files, errors, HTML tables, renamed articles and links to articles that didn't come over. The next import from the same wiki replaces its report. If you already have a note with either name, yours stays and the importer's gets a number.

Each article's `imported-from` property holds its address on the wiki. A later import knows the note by it, even after you move or rename the file, and leaves it as it is. When a note without that property already has an article's name, the article stays behind and the report lists it under Name taken.

## Leave articles out

A mapping file lists articles by title:

```yaml
# These don't come over.
skip:
  - Sandbox

# These wait for a decision. They don't come over either, and the report lists them.
hold:
  - Disputed article
```

```sh
npx svartz import wikiplace.live --mapping mapping.yaml
```

Write a title in any way the wiki itself accepts. If the wiki has since renamed the article, the old title still counts. The import stops before it writes anything when the file names an article the wiki doesn't have, so a typo can't let a held article through.

## When the wiki's API is elsewhere

A wiki's pages say where its API is. The importer uses that address only when it's on the same host as the page. For any other, such as a wiki on your own machine, give the API's address yourself:

```sh
npx svartz import http://localhost:8080/api.php
```

## Limits

- Only the current text comes over. Each article's authors stay named in its history on the source wiki, which `Source licence` links to.
- Fandom only answers browsers, so a Fandom wiki can't be imported from its address.
