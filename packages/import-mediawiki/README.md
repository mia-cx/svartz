# `@svartz/import-mediawiki`

Turns a MediaWiki wiki, such as one on Miraheze or wiki.gg, into a Svartz vault, with every edit as a git commit by its author. `svartz import` runs it, from a project that has both installed:

```sh
npx svartz import wikiplace.live --vault vault --mapping mapping.yaml
```

What it converts, the mapping file and the report: [Import a wiki](https://svartz.dev/guides/import-wiki/).

`importWiki()` does the same from code:

```ts
import { importWiki } from "@svartz/import-mediawiki";

await importWiki({
  address: "wikiplace.live",
  vault: "vault",
  history: true,
  accept: async ({ licence }) => licence.name.startsWith("CC BY"),
});
```

`files` takes a `FileStorage` to upload the articles' files to, such as `importStorage()` of `@svartz/plugin-media/server` gives. Without it, notes show them from the wiki.
