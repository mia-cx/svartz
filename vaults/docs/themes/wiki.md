---
title: "Wiki"
description: "Organize articles into sections with page types, notices, categories, infoboxes, and recent changes."
---

Try the [Lanternfall Wiki](https://wiki.demo.svartz.dev). Install `@svartz/theme-wiki` and configure `svartz.config.ts`:

```ts
import { defineConfig } from "@svartz/config";

export default defineConfig({
  version: "1.0.0",
  vaults: [
    {
      id: "wiki",
      path: "vault",
      target: { type: "static" },
      theme: { base: "@svartz/theme-wiki", routes: { tags: "categories" } },
    },
  ],
});
```

The home shows its note, a featured article, recent changes, and category portals. The section bar comes from the vault's top-level folders. Folder notes name the sections. The theme lists all pages by title on the folders index and groups the chronological feed by day.

```yaml
featured: true
hatnote: "For related entries, see the category list."
image: lantern.svg
infobox:
  caption: A harbour lantern
  rows:
    Fuel: Oil
  sections:
    - heading: Measurements
      rows:
        Height: 32 cm
```

`featured` picks a home-page feature; `type`, `notices`, `hatnote`, `infobox` or `navboxes` selects the article renderer in a composed vault. Use top-level `image` for a vault attachment; `infobox.image` does not publish a local attachment on its own. Use `order` to put pages or sections first.

## Page types

A **page type** gives every page of one kind the same infobox. A note in the vault's `types/` folder defines the type and its fields; a page picks it with `type` and fills the fields in as plain frontmatter.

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

The type's own page shows its body, as documentation for editors, above a table of its fields. Each field has a kind:

| Kind | A page writes | The infobox shows |
| --- | --- | --- |
| `text` | `role: Harbourmaster` | The text. `[[links]]` in it work, but only link kinds count as backlinks. |
| `number` | `cost: 6` | The number, grouped from five digits: 40,000. |
| `date` | `added: 2026-08-10` | Aug 10, 2026 |
| `link` | `home: "[[Vessa]]"` | A link to the page. Keep the quotes. |
| `links` | `allies: ["[[Quill]]", "[[Mirelle Ashford]]"]` | A link to each page. |
| `choice` | `status: unlockable` | A badge. Needs `options`: a list, or a map of each option to its badge colour. |
| `colour` | `glass: "#f3c969"` | A swatch and the hex code. Keep the quotes: YAML reads a bare `#` as a comment. |
| `url` | `patch notes: https://example.com/1-3` | A link to the address. |
| `media` | `image: https://example.com/lantern.png` | The image. The first one without a `section` leads the infobox. |
| `records` | A list of small records. See [[themes/wiki#Records\|Records]]. | Each record as a group of its own fields. |

- Fields show in the order the type lists them: those without a `section` first, then each section. Blank fields are left out.
- A field's `label` defaults to its name. The type's own `label` defaults to its page's title.
- `required: true` makes the build warn about each page that leaves the field blank. The type's own page says the field is required.
- `hint` tells whoever fills the page in what to enter: `hint: "Weigh it empty"`. The [[plugins/submissions#Page types|on-site editor]] shows it below the input, for a field of a record too, in place of the one some kinds bring. Readers of the page never see it. Keep the quotes, since a comma or a colon in it means something to YAML.
- `to` names the page type a link should point at, or a list of them. It shows in the field table; links to other pages still work.
- `options` colours are `blue`, `cyan`, `teal`, `green`, `amber`, `orange`, `red`, `violet` and `neutral`.
- `link` and `links` fields count as links from the page: they join the graph and the other page's "What links here". They find a page by its file name or alias, as links in the body do.
- A value its kind can't read, or a field the type doesn't have, shows as plain text, and the build prints a warning naming the page and the field. The build still succeeds.
- A field can't use the name of page metadata, such as `title`, `tags`, `aliases`, `order`, `notices`, `navboxes` or `type`, or a name the vault's [[reference/configuration|frontmatter settings]] give it. The build warns and skips it.
- A password-protected note can't define a type, since public pages depend on it.
- A `media` value is a web address. An attachment's file name works in `image`, or wherever another part of the vault already publishes the file.

A plugin can add kinds of its own, such as a place on a map: see [[guides/add-field-kind|Add a field kind]].

### Records

A `records` field holds a repeated group, such as an item's upgrades. Its `fields` define what each record has, with any kind except `records`:

```yaml
# types/Item.md
fields:
  upgrades:
    kind: records
    fields:
      name: { kind: text, required: true }
      cost: { kind: number }
      fitted by: { kind: link, to: character }
```

```yaml
# items/Storm lantern.md
upgrades:
  - name: Brass cap
    cost: 4
    fitted by: "[[Harbourmaster Quill]]"
  - name: Double wick
    cost: 9
```

Links in a record count as links from the page. A warning names the entry and the field, such as `entry 2: "cost"`, and the other entries still show.

### Categories from fields

A field's `category` files each page that sets it into a category, with `{value}` for what the page sets:

```yaml
# types/Item.md
fields:
  rarity: { kind: choice, options: [common, rare], category: "{value} items" }
```

A page with `rarity: rare` joins "Rare items". The category is the tag `rare-items`, so a page with `tags: [rare-items]` or `tags: [Rare items]` is on the same category page. In a wiki whose page types give categories, every tag with a space in it is read as a title like this. So the first time one of your types uses `category`, the tags with spaces your wiki already has get new addresses: `/tags/old maps/` becomes `/tags/old-maps/`. A tag without spaces keeps its spelling, so `c++` and `c#` stay apart. Titles that differ only in punctuation, such as "C++ guides" and "C# guides", share one address and one page, and the build warns about them. In a `link` or `links` field, `{value}` is the title of each page it links to. A `records` field takes a `category` without `{value}`; the fields in it can use either.

### Extending a page type

`extends` starts a page type from another one's fields:

```yaml
# types/Lantern.md
title: Lantern
defines: lantern
extends: item
fields:
  rarity: { options: [uncommon, rare] }
  burn time: { kind: text }
```

A lantern has every field of an item, then `burn time`. Its pages count as items wherever pages are picked by type.

- To change an inherited field, write only what differs. The field keeps its place, and the options keep their badge colours.
- To leave an inherited field out, set it to `false`, such as `cost: false`. It is gone from the form and the infobox, and a page that still sets it shows it like any field its type doesn't have. The build warns when the field isn't inherited.
- A list that reads a field through the parent type skips it on pages of a type that leaves it out. If the type says the same in a field of its own, name both in `via`.
- A type can narrow the options it inherits, but it can't add options or change a field's kind. The build warns and keeps the inherited setting.
- A type can extend one that extends another.
- When types extend each other in a circle, the build names them in a warning, and the one that closes the circle extends nothing.

### Lists that fill themselves

A page type's `navboxes` give each of its pages lists of other pages, below the article:

```yaml
# types/Character.md
defines: character
navboxes:
  - { title: Sells, from: item, via: sold by, groupBy: rarity, sortBy: cost }
```

Every character then lists the items whose `sold by` links to them. A page of any kind can have lists of its own in the same way:

```yaml
# items/Rare items.md
navboxes:
  - { title: Rare items, from: item, where: { rarity: rare } }
```

| Key | Use |
| --- | --- |
| `title` | The list's heading. |
| `from` | The page type to list. Pages of types that extend it are in the list too. |
| `via` | The field that links to this page, or a list of fields. A `records` field counts when any link in it does. Without `via`, the list holds every page of the type. |
| `where` | The value a field must have, or a list of values: `{ rarity: [uncommon, rare] }`. With several fields, a page needs all of them. |
| `groupBy` | Groups pages by a field. A choice's groups follow the order of its options, and pages without a value come last. |
| `sortBy` | Orders pages by a field, lowest or earliest first. Without it, they go by title. |
| `order` | `descending` puts the highest or latest `sortBy` first, as for releases. The default is `ascending`. Pages without a value come last either way. |

- A page is in a list once, however many of its links lead here. An empty list doesn't show.
- A list opens and closes. One with more than 50 pages starts closed, as do its groups.
- A page in a list isn't repeated under "What links here".
- A type inherits the lists of the type it extends. A list with the same `title` replaces the inherited one, and a page's own list replaces its type's.
- Unpublished pages are never listed. A password-protected page is listed only for a reader who has unlocked it.
- A mistake prints a build warning. One in `title`, `from`, `via` or `where`, or a key that isn't in the table, leaves the list out, and one in `groupBy`, `sortBy` or `order` only leaves that out.

Set `theme.typesFolder` to keep page types in another folder. The nested `infobox:` block above still suits a one-off page. A page with both uses its type and prints a warning.

The [[plugins/submissions#Page types|on-site editor]] shows a page's type as a form.

The build and an editor can read types with [[reference/api/theme-wiki/page-types/index|@svartz/theme-wiki/page-types]].

## Notices

A **notice** tells readers the state of a page: a short row with an icon, a title and a sentence, above the article. Name the ones a page carries in its frontmatter:

```yaml
notices: [stub, outdated]
```

To flag one section, use a callout with the notice's name. A title or text of your own replaces the notice's:

```md
> [!stub]

> [!disputed]
> Two alliances claim this raid.
```

Every wiki has these five. `{page}` stands for the page's title:

| Name | Tone | Tells readers |
| --- | --- | --- |
| `stub` | info | There's more to say about {page}. |
| `outdated` | caution | {page} has changed since this was written. |
| `disputed` | critical | Editors disagree about whether this is accurate. |
| `needs-sources` | caution | Some of this doesn't say where it comes from. |
| `ongoing` | info | {page} is still in progress, so this may change. |

A note in the vault's `notices/` folder adds a notice, named by its file:

```yaml
# notices/Ongoing war.md, for `notices: [ongoing-war]` and `> [!ongoing-war]`
title: Ongoing war
icon: swords
tone: caution
text: "{page} is still being fought, so this may change from day to day."
```

- `tone` is `info`, `caution` or `critical`, and sets the colour. The default is `info`.
- `icon` is one of `book-open`, `calendar`, `clock`, `construction`, `eye-off`, `flag`, `hammer`, `heart`, `history`, `image`, `info`, `languages`, `lock`, `map-pin`, `megaphone`, `octagon-alert`, `quote`, `scale`, `shield`, `sprout`, `star`, `swords`, `triangle-alert`, `trophy` and `users`. Without one, the tone picks.
- `text` can hold `[[links]]` and `code`, and `{page}` works inside both. Keep the quotes: YAML can't read a bare `{page}` at the start.
- A note named after one of the five, such as `notices/stub.md`, replaces it. What the note leaves out stays as it was.
- A note in the folder that has another name and sets none of `icon`, `tone` and `text` is an ordinary page.
- A callout named after a notice is always that notice, even when the name is also a callout type, such as `todo`.
- A name no notice has shows nothing, and the build prints a warning naming the page. So does a setting it can't read. The build still succeeds.
- A password-protected note can't define a notice, since public pages show it.

Each notice has a page at `/notices/<name>/` that lists every page carrying it, on the whole page or on a section. For a notice the vault defines, the list follows the note's own text, and `/notices/<name>/` redirects there when the note's address differs. A note that has a shipped notice's address without defining it, as a password-protected one does, leaves that notice without a list, and the build says so. Keep categories out of `/notices/` too: with `theme.routes.tags: notices`, the list of the stub notice hides the category `stub`, and the build warns about it. The lists are public, as categories are. With the [[plugins/moderation|moderation plugin]], moderators find them all under **Page notices** on the dashboard.

## Callouts

Five callouts render the wiki's own way. In a theme without them, each is an ordinary callout box.

```md
> [!main] [[Alliance wars]]

> [!see] [[Guilds]], [[Storm lantern]]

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

[[plugins/submissions|The on-site editor]] inserts each of them from **More callouts** in its Rich text toolbar.

## Extending the theme

The theme extends [[themes/minimal|minimal]], retaining its search, drawer, contents, and shared options. Wiki swaps the article chrome and listings. Its ordinary feed lists built notes. On a site with live [[plugins/history|history]], **Recent changes** in the navigation opens the page of every edit instead.

API reference: [[reference/api/theme-wiki/index|@svartz/theme-wiki]], configured with [[reference/api/theme-wiki/WikiThemeConfig|WikiThemeConfig]].
