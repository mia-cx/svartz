# Obsidian content in v1

Use `[[Note]]` to link to a published note. A missing target appears as a disabled link and does not enter the graph. `![[Note]]` remains an embed, even when the same note also has a normal wikilink.
Links shown in code samples, escaped prose, or raw HTML do not become graph edges. In raw HTML, `<a href="Paris.md">` still links to the note, on its page, where another note embeds it, and in its Markdown copy. It finds the note as `[[Paris]]` would, by vault path and then by name; `./Paris.md` starts from the note's own folder. An address from the site's root, such as `/paris.md`, stays as written. The table of contents recognizes ATX and Setext headings and gives repeated titles distinct IDs.

Inline `#topic` and nested `#topic/subtopic` tags become links to the vault's tag routes. They join normalized frontmatter tags in listings and search. Tags in published note embeds become links too. Numeric-only tags and tags inside code or authored links are left alone. Publication filtering runs before tag extraction, so drafts and private notes do not add public tags.

Highlights, `%%` comments, and inline tags also work in nested list items. Fenced, indented, and inline code stays literal, even when it contains those markers.
Executable `.svx` script and HTML blocks stay literal too, including JavaScript template strings with those markers.

Callouts use Obsidian's blockquote syntax. Their title and first body line render as separate paragraphs:

```md
> [!note] Read this
> Body text
```

A `timeline` callout's list items may start with an ISO date (`2026-09-04`, `2026-09`, or two joined by a dash). Svartz wraps it in `<span class="callout-date">`, with a `<time>` for each date, and a `:` or dash after it in `<span class="callout-date-separator">`, so a theme can set the date apart. Without a theme's styles the item reads as written.

Fenced `mermaid` blocks render as diagrams in the browser. Svartz loads Mermaid only for vaults that contain a diagram and uses Mermaid's strict security level. The original diagram text remains in the prerendered page until the browser renders it. An encrypted note keeps its diagram source in the encrypted payload until unlock.

````md
```mermaid
graph TD
  A --> B
```
````

Fenced code-block slots receive a `language` prop, such as `typescript`, with or without syntax highlighting. A theme that replaces the code-block slot should preserve the rendered children and HTML attributes to keep highlighting and Mermaid diagrams functional.

Math in a published note embed renders in both Markdown and executable `.svx` notes. Svartz keeps the authored `$...$` source for search and word counts, then renders KaTeX during compilation. To turn off a built-in transformer for one vault, replace its plugin by ID with its disabled factory, such as `transformLatex({ disabled: true })`.

## Optional formats

The built-in GFM, Obsidian, math, and code transforms remain the default. Add an optional format only to the vault that uses it:

```ts
import { defineConfig } from '@svartz/config';
import { citations, hardLineBreaks, oxHugoFlavoredMarkdown, roamFlavoredMarkdown } from '@svartz/plugins';

export default defineConfig({
  version: '1.0.0',
  vaults: [{
    id: 'notes', path: 'vault', target: { type: 'host' },
    plugins: [hardLineBreaks(), roamFlavoredMarkdown(), oxHugoFlavoredMarkdown(), citations({ bibliographyFile: 'bibliography.bib' })]
  }]
});
```

`hardLineBreaks()` turns prose newlines into line breaks. `roamFlavoredMarkdown()` handles Roam's underscore italics, highlights, TODO/DONE controls, `{{or:...}}`, `[[>]]` quotes, and audio/video/PDF embeds. Roam markers remain syntax, even when a note named `TODO` exists. Local media references keep their attachments in the published vault. Generated controls are native HTML and media URLs must use HTTP(S) or a relative path. `oxHugoFlavoredMarkdown()` normalizes relrefs, heading anchors, figures, shortcodes, and Org math before Svartz resolves links. Its options can disable each conversion. It processes Markdown files, leaving executable `.svx` source intact. Svartz parses both YAML (`---`) and TOML (`+++`) frontmatter before applying publication rules. The source normalizers leave fenced and inline code alone.

`citations()` reads `bibliography.bib` from the vault directory by default. Override `bibliographyFile`, `csl`, `linkCitations`, and `suppressBibliography` as needed. Bibliography paths resolve from the vault, including in a SvelteKit host. A missing file fails the build with its path. Only cited entries appear in a generated note bibliography. Disable or remove the plugin to leave citation text unchanged.

## Presentations

`presentation()` lets readers present any note of the vault as slides:

```ts
plugins: [presentation()]            // or presentation({ key: 's' })
```

On a note, press `P` to start. Each top-level `---` begins a new slide; a `---` inside a callout or quote stays part of its slide, and a note without one plays as a single slide. The arrow keys, Space and Shift+Space, Enter, and PageUp/PageDown move through the deck, Home and End jump to its ends, and Esc (or leaving fullscreen) ends it. A slide taller than the screen scrolls before the deck moves on. The key does nothing while typing in a field or with Ctrl, Cmd, or Alt held. Slides are 16:9 at 1280×720, scaled to fit the screen, and use the theme's colours and prose type. They're static copies of the note: diagrams, maths, highlighted code, and links carry over, but copy buttons and callout fold toggles don't.
