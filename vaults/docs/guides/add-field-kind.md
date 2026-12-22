---
title: "Add a field kind"
description: "Give the wiki's page types a kind of field of your own, from a plugin in your site's repository."
---

The wiki theme's [[themes/wiki#Page types|page types]] have kinds for text, dates, links and more. A plugin can add another, such as a place that shows on a map. The plugin can live in your site's own repository or in a package.

A kind is two files: the kind itself, which reads a value, and the Svelte component that shows it. A third, optional one gives the [[plugins/submissions#Page types|on-site editor]] an input for it. The plugin says where they are.

```ts
// plugins/atlas/index.ts
import { definePlugin } from "@svartz/core";

export const atlas = definePlugin(() => ({
  id: "atlas",
  fieldKinds: [
    {
      kind: new URL("./place.ts", import.meta.url).href,
      component: new URL("./Place.svelte", import.meta.url).href,
      input: new URL("./PlaceInput.svelte", import.meta.url).href,
    },
  ],
}));
```

```ts
// svartz.config.ts
import { defineConfig } from "@svartz/config";
import { atlas } from "./plugins/atlas/index.ts";

export default defineConfig({
  version: "1.0.0",
  vaults: [
    {
      id: "wiki",
      path: "vault",
      target: { type: "static" },
      theme: { base: "@svartz/theme-wiki" },
      plugins: [atlas()],
    },
  ],
});
```

## The kind

The file default-exports a [[reference/api/theme-wiki/page-types/FieldKind|FieldKind]]. This one reads an OpenStreetMap link:

```ts
// plugins/atlas/place.ts
import type { FieldKind } from "@svartz/theme-wiki/page-types";

export interface Place {
  readonly zoom: number;
  readonly latitude: number;
  readonly longitude: number;
}

export interface PlaceSettings {
  /** The date field that says when the place opened. */
  readonly since?: string;
}

const LINK = /^https:\/\/www\.openstreetmap\.org\/#map=(\d{1,2})\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/;

const place: FieldKind<Place, PlaceSettings> = {
  name: "place",
  settings: ({ since }) =>
    since === undefined || typeof since === "string"
      ? { ok: true, value: { since } }
      : { ok: false, problem: "`since` must name a date field" },
  describe: () => "An OpenStreetMap link to a place",
  parse(raw) {
    const match = LINK.exec(String(raw).trim());
    if (!match) return { ok: false, problem: `expected an OpenStreetMap link, got "${raw}"` };
    const [zoom, latitude, longitude] = match.slice(1).map(Number) as [number, number, number];
    return { ok: true, value: { zoom, latitude, longitude } };
  },
  text: ({ latitude, longitude }) => `${latitude}, ${longitude}`,
};

export default place;
```

| Part | What it does |
| --- | --- |
| `name` | What a field's `kind:` says. No two plugins on a vault can use one name, and none can use a built-in kind's: the build fails and names the plugins. |
| `parse(raw, settings)` | Reads a page's value, or says what is wrong with it. A blank field never reaches it. |
| `describe(settings)` | Says what the field holds, in the table on the page type's own page. |
| `text(value)` | Optional. The value in words, for `{value}` in a [[themes/wiki#Categories from fields\|category]] and for [[themes/wiki#Lists that fill themselves\|lists]] that group, sort or filter by the field. Two values with the same text count as one. |
| `settings(definition, context)` | Optional. Reads the kind's own keys from the field's definition, such as `since` here. The [[reference/api/theme-wiki/page-types/SettingsContext\|context]] has what a parent page type's definition gave. |
| `links(value)` | Optional. The pages the value links to, which then count as backlinks. |
| `attachment(value)` | Optional. The vault file the value names. The build warns when it isn't published. |
| `options(settings)` | Optional. The values a field can hold, as text, when they are a fixed set. Lists group and sort in that order. |

Categories and lists name a value by the pages it links to, then by its `text`. Without either, text, numbers and dates stand for themselves, and any other value goes by what the page wrote. So the two spellings `52.36, 4.88` and `52.36,4.88` would make two groups.

When `parse` refuses a value, or any part of the kind throws on it, the page shows the value as plain text and the build prints a warning with the page and field.

## The component

```svelte
<!-- plugins/atlas/Place.svelte -->
<script lang="ts">
  import type { FieldKindProps } from "@svartz/theme-wiki/page-types";
  import type { Place, PlaceSettings } from "./place.ts";

  let { value, settings, title, fields }: FieldKindProps<Place, PlaceSettings> = $props();

  let shown = $state(false);
  const opened = $derived(settings.since && fields.get(settings.since));
  const map = $derived.by(() => {
    const reach = 180 / 2 ** value.zoom;
    const box = [value.longitude - reach, value.latitude - reach, value.longitude + reach, value.latitude + reach];
    return `https://www.openstreetmap.org/export/embed.html?bbox=${box.join(",")}`;
  });
</script>

{#if shown}
  <iframe src={map} title="Map of {title}"></iframe>
{:else}
  <button type="button" onclick={() => (shown = true)}>Show on a map</button>
{/if}
{#if opened}<p>Open since {opened}</p>{/if}

<style>
  iframe {
    inline-size: 100%;
    border: 0;
  }
</style>
```

It receives:

| Prop | Value |
| --- | --- |
| `value` | What `parse` read. |
| `settings` | What `settings` read, or `undefined` for a kind without it. |
| `label` | The field's label, which already heads the value. |
| `title` | The page's title. |
| `fields` | A `Map` of the page's values by field name, each as its own kind read it. Inside a `records` field, it holds that record's values only. A blank or unreadable field is absent, as is one whose definition has a mistake. |

Anyone who can edit a page writes its frontmatter, so the component never gets the raw text. Let `parse` accept only what the component can show safely.

The component renders in the build and again in the browser. Svartz supplies `svelte`, so a standalone site doesn't install it.

## The input

Without an `input`, people fill the field in as text, with the field's own `hint` or else the kind's `describe` below it. An input of your own can make that easier. This one takes any link copied from the map and keeps only the place:

```svelte
<!-- plugins/atlas/PlaceInput.svelte -->
<script lang="ts">
  import type { FieldInputProps } from "@svartz/theme-wiki/page-types";

  let { id, value, describedBy, invalid, disabled, onchange }: FieldInputProps = $props();

  /** The place in a link copied from the map, without the markers and layers that come with it. */
  function clean(text: string) {
    const place = /#map=[\d./-]+/.exec(text)?.[0];
    return place ? `https://www.openstreetmap.org/${place}` : text.trim();
  }
</script>

<input
  {id}
  type="text"
  inputmode="url"
  value={String(value ?? "")}
  aria-describedby={describedBy}
  aria-invalid={invalid}
  {disabled}
  oninput={(event) => onchange(clean(event.currentTarget.value) || undefined)}
/>
<a href="https://www.openstreetmap.org/" target="_blank" rel="noopener">Find it on the map</a>
```

| Prop | Value |
| --- | --- |
| `id` | The id your control must have, so the field's label names it. |
| `value` | The value as the page has it, even one `parse` refuses. `undefined` when blank. |
| `settings`, `label` | As in the component. |
| `describedBy` | The id for `aria-describedby`: the editor shows what to enter and what is wrong there. |
| `invalid` | Whether `parse` refuses the value. |
| `disabled` | Whether the editor takes no writing, as while it saves. |
| `onchange(value)` | Call it with what `parse` reads: text, a number, a list or a map. `undefined` clears the field. The editor writes it to the page. |

The editor checks the value with `parse` and says what is wrong, so the input doesn't have to. Only the editor loads the file. Readers never download it.

## Use it in a page type

```yaml
# types/Museum.md
title: Museum
defines: museum
fields:
  where: { kind: place, label: Location, since: opened }
  opened: { kind: date }
```

```yaml
# museums/Rijksmuseum.md
type: museum
where: https://www.openstreetmap.org/#map=16/52.36/4.8852
opened: 1885-07-13
```

## Keep server code out of the browser

Readers download the kind, the component and everything those two files import. The input and its imports load in the editor. Readers never download the plugin's own file, its build hooks or its [[plugins/server-plugins|server module]]. If browser code imports the server module, the build fails and names the plugin. Put code that both sides need in a file of its own.

To publish the plugin as a package, keep the files in it as they are and point at them the same way. Ship the components as `.svelte`, and the kind compiled to a JavaScript ES module.
