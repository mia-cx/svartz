---
title: "Import a wiki"
description: "Bring a MediaWiki wiki, such as one on Miraheze or wiki.gg, into a vault with its history."
---

`svartz import` reads a MediaWiki wiki over its public API and writes each article as a note. Every edit to an article becomes a git commit by the person who made it, on the day they made it.

```sh
git init
npm init -y
npm install -D svartz @svartz/import-mediawiki
echo node_modules > .gitignore
git add -A && git commit -m "Start the site"

npx svartz import wikiplace.live
npx svartz init --vault vault --theme wiki
```

Give it the wiki's address, or any page on it. The importer shows the licence the wiki publishes under and asks before it writes anything. Add `--yes` to accept the licence without being asked.

| Flag | Default |
| --- | --- |
| `--vault <path>` | `vault`. The folder to write to. A note that's already there stays as it is. |
| `--mapping <file>` | None. The articles and files to leave out. |
| `--page <title>` | Every article. Import this one alone; repeat for more. |
| `--no-history` | Every edit comes over as a commit. With this, only the current text comes over, as files, with or without a git repository. |
| `--files <where>` | None: articles show their files from the wiki. `site` uploads them to the site's storage on Cloudflare, `local` to the one `svartz dev` uses. See [Bring the files](#bring-the-files). |
| `--config <path>` | The `svartz.config` file in this folder or above it. Only used to find where files go. |
| `--yes` | Off. Accept the licence without being asked. |

## What arrives

- Headings, lists, tables, links, footnotes and images become Markdown. The wiki's main page becomes the vault's `index.md`.
- Links between articles become wikilinks. A redirect becomes an alias of the article it leads to.
- Categories become tags, except those the wiki hides.
- Images, sound and video keep pointing at the source wiki, unless you [bring the files](#bring-the-files).
- A gallery becomes a `[!gallery]` [[themes/wiki|callout]], with each caption as its image's alt text.
- An infobox becomes its images and a table, where it sat in the article, or [[#Turn infoboxes into fields|fields of a page type]]. Other templates keep what they showed.
- A table that Markdown can't hold, such as one with merged cells, stays HTML. So does a table readers can fold.

Two notes come with the articles, and a third with [their files](#bring-the-files). `Source licence` credits the wiki and is published with them. `Import report` is private and lists what needs a look: templates, missing files, errors, HTML tables, renamed articles and links to articles that didn't come over. The next import from the same wiki replaces its report. If you already have a note with one of these names, yours stays and the importer's gets a number.

Each article's `imported-from` property links the edit it was imported from. A later import knows the note by it, even after you move or rename the file. When a note without that property already has an article's name, the article stays behind, the report lists it under Name taken, and the command exits with an error.

## The history

Edits come over in the order they were made, across all articles. The import needs a git repository without uncommitted changes. It only adds commits to the current branch, and only once it has everything, so an interrupted import leaves your branch as it was. Run the same command again to go on from where it stopped. It starts over when the mapping file changed, or when the wiki hid something or got new edits by people without an account in the meantime.

- **Who made it.** A commit's author is the wiki name, with an address that can't receive mail, such as `7+Ada@mediawiki.noreply.wikiplace.live`. Someone who edited without an account becomes `Anonymous`. Their IP address isn't kept anywhere, titles and file names included, and an edit summary that may quote one is left out. The report counts the summaries left out.
- **When.** Both of a commit's dates are the edit's, because Svartz and GitHub show the committer's date as the day a page last changed.
- **What the wiki hides** stays there: hidden edits don't come over, a hidden name becomes `Anonymous`, and a hidden summary is left out.
- **Renamed articles** keep all their edits, under the name the article has when you first import it. An article that became a redirect keeps its edits too: its note is there until the edit that made it a redirect.
- **An edit that changes nothing in the note** is still in the article's history, because `imported-from` changes with each edit.
- Older edits show today's templates and link to today's articles, since that's how the wiki itself shows them.

[[plugins/history|Page history]] shows these edits with their authors.

If the import goes through a pull request, merge it with a merge commit. Squashing or rebasing it loses the authors, or the record of what was imported.

## Import again

People can keep editing the old wiki until you move. Run the same command again to add only the edits made since.

A note you changed in the vault is left alone, and every import lists it under Changed here, with how many newer edits the wiki has. So is one you deleted. Moving or renaming a note without changing its text doesn't count as a change. Don't move the vault folder itself until your last import: what came over is recorded for that folder. Another vault in the same repository gets its own copy of the history.

When the wiki can't show an article's current text, none of its new edits come over, so an older text never looks like the current one. The next import tries again.

## Bring the files

Without `--files`, articles show their pictures from the old wiki, and lose them when it closes. Commits can't be changed later, so decide before the import you mean to keep.

Files go to the storage of [`@svartz/plugin-media`](https://github.com/mia-cx/svartz/blob/main/docs/media.md), which a site on Cloudflare has once you set it up. The import finds the bucket and the database in your `svartz.config`, so there is nothing to name a second time.

1. **Set up the storage.** Add the media plugin to the vault you import into, with the real `bucket_name` and `database_id` in its target. If a [mapping file](#leave-articles-out) makes page types of infoboxes, put those types in the vault's `types/` folder. Commit it all.
2. **Deploy the site once**, so you know the storage works.
3. **Sign in.** Install Wrangler 4.164 or newer in the project, and run `npx wrangler login` with the account that owns the bucket.
4. **Try it on this computer**, in a copy of the project. Then look at a few pages and their pictures:

   ```sh
   npx svartz import wikiplace.live --mapping ../mapping.yaml --files local
   npx svartz dev
   ```
5. **Try one article for real**, in another copy of the project. This shows that your login and the storage work:

   ```sh
   npx svartz import wikiplace.live --mapping ../mapping.yaml --files site --page "EUSR"
   ```
6. **Run the whole import** in the project itself. Leave out `--yes`, read what it says it will do, and then answer:

   ```sh
   npx svartz import wikiplace.live --mapping ../mapping.yaml --files site
   ```
7. **Read the report**, and the history of each article it says linked to something held. Then push the commits.

Without a mapping file, leave `--mapping` out. Throw the copies away afterwards. The storage keeps one copy of each file, so what they uploaded doesn't take up room twice.

The import reads every edit first. Then it says how many files there are, how large they are together, which bucket and database they go to, which ones can't come over and why, and asks. It uploads nothing before you answer. While it runs, Wrangler has a temporary Worker of its own in your account that can reach that bucket and database, and nothing else of the site.

- **What comes over.** Every file that an article shows or links to, in any edit: in the text, galleries, infoboxes, tables and links to a file's page. It's always the original, never a thumbnail. Each is uploaded once, however often it's used.
- **What can't.** The storage takes PNG, JPEG, GIF, WebP and AVIF images, MP4 and WebM video, and PDFs, up to the largest size any role of your site may upload. Any other file keeps its address on the wiki, and the report lists it with the articles that show it. To take larger ones, raise the plugin's `limits` before the import.
- **Several versions of a file.** An edit shows each file as it was on the day of the edit, or its first version when it was uploaded later. Someone who replaced a file on the wiki has a commit for it, on that day, in the articles that showed it.
- **In an infobox** that becomes a page type, pictures go into the fields. A link to a file, or a document shown as a picture of its first page, stays in the article, since no field can hold it.
- **Held files** stay on the wiki under every name, and so does any other file with the same content. A file whose name has the name of something held in it isn't uploaded either. The report lists it.
- **Credit.** A published note, `File credits`, names who uploaded each file, when, its page on the wiki, its licence if that page states one, and the articles that show it, by letter. Readers find it under **What links here** on those articles. Someone who uploaded without an account becomes `Anonymous`. Later imports only add new files and articles to it, so your corrections stay. When a file has the IP address of someone without an account in its name, the import stops before it writes or uploads anything: rename the file on the wiki, or hold it.
- **Taken down here.** A file with the same content as one that a moderator of your site took down isn't uploaded or shown from the wiki. Articles show **Image removed** in its place.
- **Importing again** uploads only what's new, and goes on where an interrupted import stopped. Files that the storage lacks are uploaded again, so after trying it with `local`, or with a new bucket, `--files site` brings everything. A file replaced on the wiki in the meantime becomes a commit in the notes you haven't changed. With `--page`, only those articles and their files change. When two files had the same content and one of them got a new version, the report names the notes that may show it. The report lists files that are gone from both the wiki and the storage. An import with `--no-history` keeps no record of which file is which, so after a change of storage it needs a new vault.

Files are stored as they are, so a photo keeps the place and camera it was taken with if it had them on the wiki.

Articles you already imported without `--files` keep their addresses. To give them their files, start again in a new repository.

## Leave articles out

A mapping file lists articles by title, and files as `File:Name`:

```yaml
# These don't come over.
skip:
  - Sandbox

# These wait for a decision. They don't come over either, and the report lists them.
hold:
  - Disputed article
  - File:Screenshot of the dispute.png
```

```sh
npx svartz import wikiplace.live --mapping ../mapping.yaml
```

Keep the file outside the repository when it holds something: it names what's held, and git keeps every name for good. A new file in the repository also stops the import, which needs everything committed.

Write a title in any way the wiki itself accepts. If the wiki has since renamed the article, the old title still counts. The import stops before it writes anything when the file names an article the wiki doesn't have, so a typo can't let a held article through.

What's held stays out of the history as well. No edit of a held article comes over, links to held articles and files, or to redirects that lead to them, become plain text in every edit of the others, and an edit summary that names one is left out. The report says which articles linked to them.

A wiki has many addresses for one page, so while anything is held, a link to the wiki itself only stays when it plainly leads to another page or a file. Links to a page's history, an old version or a special page keep their label and lose their address. The report counts them for each article. Without holds they all stay.

The report can't tell when an older edit of another article has the same text in it, so check those articles' histories before you publish. The report itself stays out of git, because it names what's held. If an older report is in git already, the new one gets another name.

When the importer can't tell whether a title is held, it holds back and the report says so. That happens when you import single articles and one links to a title that differs from a held one only in its capitals.

A mapping only counts for edits that aren't imported yet. To hold something you already imported, start again in a new repository.

## Turn infoboxes into fields

An imported article can get the same infobox as the pages you write in Svartz: a [[themes/wiki#Page types|page type]] with its fields. Under `infoboxes`, the mapping file says which page type a template stands for, and where each of its parameters goes:

```yaml
infoboxes:
  - template: Alliance
    type: alliance
    fields:
      logo: { field: avatar, kind: media }
      creationdate: { field: founded, kind: date }
      allies: { field: allies, kind: links }
      status: { field: status, kind: choice, options: [active, disbanded] }
      # "109 (November 16 2026)": the number, then the day it was counted.
      members:
        - { field: member count, kind: number }
        - { field: counted on, kind: date }
```

An article with that infobox then starts with fields, and the infobox leaves its text:

```yaml
type: "alliance"
avatar: "https://static.example.org/a/ab/Logo.png"
founded: "2025-08-18"
allies:
  - "[[La Commune]]"
member count: 109
counted on: "2026-11-16"
```

Use the kind the field has in your page type:

| `kind` | What it reads |
| --- | --- |
| `text` | What the wiki shows, on one line. Links to articles stay links. Use it for a kind that isn't in this table, too. |
| `number` | `1,093` and `1 093` become `1093`. |
| `date` | `August 18th 2025`, `18 August 2025` and `21/8/2025`, with English months. For dates like `12/08/2025`, say which number is the month: `written: day/month/year` or `written: month/day/year`. |
| `choice` | One of its `options`, in any capitals. |
| `link`, `links` | Names, linked on the wiki or not. Each becomes a link, also when nobody has written its article yet. |
| `media` | The address of an image, on the wiki. |
| `url` | A web address. |

- What a field can't hold stays in the article: "August 2025" is no day, and "all over France" is no name. The infobox then keeps those rows, and the report lists them, so you can fill in the field by hand and delete the row. A parameter that isn't in the mapping stays too.
- A link to an article that isn't there yet shows as plain text, and starts to work once somebody writes it. In plain text, only up to five words that look like a name become one: "Dr. Kranz" does, "other French cities" doesn't.
- Some words say there's nothing to say. List them under `blank`, beside `infoboxes`, and a value of nothing else is left out: `blank: [Unknown, None, TBA]`.
- A held name never becomes a link, in any spelling. It stays in the article as text.
- With two fields for one parameter, the first gets what stands before the brackets and the second what's in them.
- To give some articles another page type, add the template a second time, above or below, with those articles under `pages`.
- Each older edit gets the fields its infobox had then. When a parameter had another name in the past, add that name to `fields` as well. A template's old names count by themselves as long as the wiki still redirects them.
- An article has one page type, from its first infobox that's in the mapping. The import doesn't make the page types: define them in the vault's `types/` folder.
- It reads portable infoboxes, which Fandom, wiki.gg and Miraheze wikis use. One made from a table stays a table.

The import stops before it writes anything when the mapping names a template or article the wiki doesn't have, or a kind it doesn't know. The mapping has to be right before you import the history: it only counts for edits that aren't imported yet.

## When the wiki's API is elsewhere

A wiki's pages say where its API is. The importer uses that address only when it's on the same host as the page. For any other, such as a wiki on your own machine, give the API's address yourself:

```sh
npx svartz import http://localhost:8080/api.php
```

## Limits

- Only articles come over, with their files if you ask. Talk pages, user pages, the pages of files and templates stay on the wiki, and so do their edits.
- An edit the wiki can't show any more still credits its author, without what it changed. The report says how many there are.
- Fandom only answers browsers, so a Fandom wiki can't be imported from its address.
