# @svartz/theme-wiki

Publish a vault as a wiki: a reference for a game, a product's user guide, or anything people look things up in. The structure follows Wikipedia and wiki.gg; the look is Svartz's.

```ts
// svartz.config.ts
vaults: [{ id: "wiki", path: "vault", target: { type: "static" }, theme: { base: "@svartz/theme-wiki" } }],
```

## What it renders

| Page | Contents |
| --- | --- |
| Article | Title and tagline, hatnote, infobox, numbered contents in the rail, references (footnotes), categories bar, "What links here", last-edited date |
| Main page | The home note, then the featured article, recent changes, and category portals |
| Categories | `/tags/` lists every category; `/tags/:tag/` lists its pages A–Z |
| All pages | `/folders/` lists every page A–Z; `/folders/:path/` lists one folder |
| Recent changes | `/feed/`, grouped by day |

The rail also has a Random page button. Page actions (Copy page, View as Markdown, and a plugin's Edit) sit beside the article title like Wikipedia's tabs, and a plugin's site actions (New page) follow Random page in the rail. On narrow screens the rail becomes a menu drawer and the infobox leads the article.

The wiki extends `@svartz/theme-minimal`, which supplies search, the drawer, contents, and the footer. A note with a page type, an `infobox`, a `hatnote`, `notices` or `navboxes` renders as a wiki article in any site that composes the wiki, and `theme: wiki` in a note's frontmatter picks it explicitly.

## Section bar

The header is one bar: the site name, the sections, then search and colour mode. The vault's folders become the sections, so you group pages by moving them into folders:

```
characters/                  → "Characters" in the bar
  Harbourmaster Quill.md     → a page in its dropdown
  lamplighters/              → a flyout in the dropdown
    index.md                 → names the flyout ("Lamplighters' Guild") and is its link
    Mirelle Ashford.md
```

Each top-level folder is a bar item that links to its folder note, or to its folder page if it has none. A dropdown shows 12 pages, then links to the rest. Folders deeper than a flyout appear as plain links. Notes at the vault root stay out of the bar. Sections that don't fit the bar's width wait in a **More** menu at its end. More scrolls when it runs long, and each section's chevron there expands its pages below its row. More carries the current section's mark while it waits there. On narrow screens the same tree opens in the menu drawer.

Sections and pages sort by title. To put one first, give it an `order` number: lower comes first, and anything without one follows in title order. A folder takes the `order` of its folder note.

```yaml
# getting-started/index.md
title: Getting started
order: 1
```

## Frontmatter

```yaml
hatnote: "For the guild she leads, see [[Lamplighters' Guild]]."   # wikilinks and `code` render
featured: true        # show on the main page
image: portrait.svg   # the infobox image; a vault attachment here is published with the page
infobox:
  caption: Mirelle in the 1.4 update
  rows:
    Role: Lamplighter
    Home: "[[Vessa]], Lower Wards"   # wikilinks resolve to pages
  sections:
    - heading: Abilities
      rows:
        Trim wick: Doubles a lantern's burn time
```

`infobox.image` also works, but only for URLs: the pipeline publishes attachments named by top-level `image`, `cover`, or `socialImage`. The types are exported as `Infobox` and `InfoboxSection`. Plugins that generate wiki pages should emit this shape.

## Page types

A note in the vault's `types/` folder defines a page type: its label, and its fields in order. A page sets `type` and the fields as flat frontmatter, and its infobox follows from the definition.

```yaml
# types/Item.md
title: Item
defines: item
fields:
  image: { kind: media }
  rarity: { kind: choice, options: { common: neutral, rare: violet } }
  cost: { kind: number, label: Cost in coins }
  sold by: { kind: links, to: character }
  added: { kind: date, section: Release }
```

```yaml
# items/Storm lantern.md
type: item
image: storm-lantern.svg
rarity: rare
cost: 6
sold by: ["[[Harbourmaster Quill]]"]
added: 2026-08-10
```

The kinds are `text`, `number`, `date`, `link`, `links`, `choice`, `colour`, `url`, `media` and `records`, a list of small records with typed fields of their own. A field can be `required: true`, and `category: "{value} items"` files its pages into a category.

`extends: item` starts a type from another one's fields. It can add fields and narrow choices, and its pages count as items too:

```yaml
# types/Lantern.md
title: Lantern
defines: lantern
extends: item
fields:
  rarity: { options: [rare] }
  upgrades: { kind: records, fields: { name: { kind: text, required: true }, cost: { kind: number } } }
```

`navboxes` lists pages at the article's foot: the pages of a type that link here through a field, or every page of the type. A page type gives them to all its pages, and any page can have its own:

```yaml
# types/Character.md
navboxes:
  - { title: Sells, from: item, via: sold by, groupBy: rarity, sortBy: cost }
```

A mistake shows as plain text and prints a build warning. Only types that extend each other in a circle fail the build. The type's own page lists its fields below its body. The [wiki theme docs](https://svartz.dev/themes/wiki/) cover each kind and rule.

`@svartz/theme-wiki/page-types` exports the reader and the kinds. It imports nothing from Svelte or Node, so an editor in the browser can use it. A plugin can add its own kinds: see [Add a field kind](https://svartz.dev/guides/add-field-kind/).

## Notices

`notices: [stub, outdated]` in a page's frontmatter shows a compact row above the article for each, and `> [!stub]` flags one section. Every wiki has five:

| Name | Tone | Tells readers |
| --- | --- | --- |
| `stub` | info | There's more to say about {page}. |
| `outdated` | caution | {page} has changed since this was written. |
| `disputed` | critical | Editors disagree about whether this is accurate. |
| `needs-sources` | caution | Some of this doesn't say where it comes from. |
| `ongoing` | info | {page} is still in progress, so this may change. |

A note in the vault's `notices/` folder adds a notice named by its file, or replaces one of the five:

```yaml
# notices/Ongoing war.md, for `notices: [ongoing-war]` and `> [!ongoing-war]`
title: Ongoing war
icon: swords
tone: caution
text: "{page} is still being fought, so this may change from day to day."
```

`/notices/<name>/` lists the pages that carry each one, and `@svartz/plugin-moderation` links the lists from its dashboard. The [wiki theme docs](https://svartz.dev/themes/wiki/) cover the icons, the tones and every rule.

## Callouts

Five callouts render the wiki's own way. In a theme without them, each is an ordinary callout box.

```md
> [!main] [[Alliance wars]]

> [!see] [[Lamplighters' Guild]], [[Storm lantern]]

> [!timeline]
> - 2026-08-03 The mode opens in early access.
> - 2026-09-04 – 2026-09-07 A weekend event floods every turn.
> - 2026-10 Two more turns are added.

> [!gallery]
> ![[before.png|Before the raid]]
> ![[after.png|After the raid]]

> [!spoiler] The thirteenth turn
> A tenth lantern is burning on the sea floor.
```

| Callout | Renders as |
| --- | --- |
| `main` | "Main article:" and its links, on a line under a heading |
| `see` | "See also:" and its links, on a line under a heading |
| `timeline` | The list as a vertical timeline, in the order written. An item starts with its date, `2026-09-04` or `2026-09`, or with a range of two joined by a dash. An item without a date keeps its place |
| `gallery` | The images as a grid, each captioned with its alt text, with a lightbox. The arrow keys move through it and Escape closes it |
| `spoiler` | Its title above a blurred preview. The text stays hidden, from screen readers and the browser's find in page too, until the reader opens it |

A title is optional on `timeline`, `gallery` and `spoiler`. A spoiler's title always shows, and its text is still in the page's source, in site search and in the Markdown copy. Fold marks (`+` and `-`) change nothing on these five.

The Rich text editor of `@svartz/plugin-submissions` inserts each of them from **More callouts** in its toolbar.

## Settings

`theme.typesFolder` names the folder page types live in, `types` by default.

`theme.routes` renames the list URLs (`tags`, `folders`, `feed`); `theme.footer.links` and `theme.comments` work as in every Svartz theme.

## Develop

```sh
pnpm svartz dev --vault showcase-wiki
```
