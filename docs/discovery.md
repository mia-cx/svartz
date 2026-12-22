# Feeds, sitemaps, and llms.txt

Set `site.url` to the public origin and deployment base for each vault. For a site at `https://example.com/site` with a vault mounted at `/journal`, use `site.url: 'https://example.com/site'`. Svartz adds the mount and note path. A production build with an enabled feed or sitemap requires this URL.

For standalone `target.basePath: '/site'`, use the same `/site` suffix in `site.url`. The runtime keeps that base exactly once in canonical links, social images, and navigation, while generated favicon paths resolve beneath it.

`site.title` is optional. When omitted, the vault ID becomes the site and feed title.

When `site.url` exists, each vault emits `<mountPath>/rss.xml` and `<mountPath>/sitemap.xml`. Both are disabled by default without a public URL. A manual SvelteKit route at either path wins. The generated files are ordinary static assets, so the host adapter copies them without a runtime endpoint. Svartz removes old generated files on the next build when an output is disabled.

A publicly emitted vault asset named `rss.xml` or `sitemap.xml` conflicts with an enabled generated file. Rename the asset or disable that discovery output. Svartz fails the build instead of silently replacing either file. An attachment used only by protected notes stays encrypted and does not conflict.

Sitemaps include published note URLs, tag and folder listings, the feed page, and the vault home page when Svartz owns it. They omit redirects, notes with `hidden` or `encrypted`, and manually owned routes. `encrypted` protects nothing by itself: without a [password group](encrypted-notes.md) everyone can read the note, and the build warns. Combined host sitemaps use the same rules for the selected vaults.

```ts
{
  id: 'journal',
  path: './content/journal',
  mountPath: '/journal',
  target: { type: 'host' },
  site: { title: 'Journal', url: 'https://example.com' },
  discovery: {
    feed: { limit: 10, content: 'summary', sort: 'published' },
    sitemap: { enabled: true },
    dateSources: ['frontmatter', 'git', 'filesystem']
  }
}
```

`feed.content` can be `summary` or `full`. Full content renders published Markdown with the vault's active compiler plugins and makes links and responsive-image candidates absolute against each note URL. Malformed authored URLs remain as written rather than failing the feed build. Executable `.svx` notes and encrypted or hidden notes never enter feeds. Sitemaps include published note, tag, and folder routes, but omit encrypted and hidden notes. `published_at` publishes immediately and controls feed order when sorting by `published`; it never schedules a future build. Blank values, a no, and text that isn't a date Svartz can be sure of, such as `02/03/26`, do not override `draft: true`. If `published_at` is blank, the configured publication field applies to both filtering and feed dates. Date sources are tried in the configured order for creation and modification dates. A frontmatter date without an offset, such as `created_at: 2023-09-08T00:00`, is read as that time in UTC, so every build machine gives the same date. Git dates retain a note's first commit across renames within the vault, but a deleted path reused for a new note starts a new history. New files without Git history fall through to filesystem dates.

An existing SvelteKit host can opt into one combined feed or sitemap by selecting vault IDs in its own route. This keeps the host route, title, and adapter under the host's control:

```ts
// src/routes/rss.xml/+server.ts
import { vaults } from 'virtual:svartz/host';
import { renderHostRss } from '@svartz/vite/discovery';

export const prerender = true;
export const GET = () => new Response(
  renderHostRss(vaults, ['journal', 'work'], {
    title: 'All writing', url: 'https://example.com'
  }),
  { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } }
);
```

For a combined sitemap, call `renderHostSitemap(vaults, ['journal', 'work'])` in a `sitemap.xml/+server.ts` route. Selected vaults must share one public origin. Both helpers use each vault's published index; vaults outside the selected ID list are never included.

## Markdown for LLM agents

Each vault writes a Markdown copy of every public note beside its page: `/journal/trip/` has `/journal/trip.md`, and the vault home has `/journal/index.md`. A copy holds the note's published properties as YAML front matter, its title, and the authored Markdown. Links point at other copies, and attachments keep their public URLs. Obsidian `%%comments%%`, HTML comments, and `.svx` `<script>` and `<style>` blocks stay out. Protected notes get no copy, and links to them point at their locked page.

`<mountPath>/llms.txt` lists every copy with its description, in the [llms.txt](https://llmstxt.org/) format. It has a `##` section per top-level folder, in explorer order: folders before notes, each by `order` front matter and then by title, with a folder's own note first. The home page and other root notes share a `Pages` section. A note's description is its `description` front matter, or else its first paragraph, cut at the last whole sentence within 300 characters.

`<mountPath>/llms-full.txt` holds every public page in one file, in the same order, without front matter. A page whose `.md` URL a host route owns still appears. Each page starts at its own `#` heading, followed by a `Source:` line with its page URL. Each page keeps its own reference links and footnotes, and a code fence left open at the end of a page closes there.

Set `discovery: { llms: { optional: true } }` to add an `## Optional` section to `llms.txt` that lists the tag pages, folder listings, and the feed. Agents with little context can skip it. A folder named Optional gets an `## Optional (folder)` section instead, so it is never skipped.

Links in `llms.txt` and the copies are absolute when `site.url` exists, and relative otherwise, so none of them needs a public URL. `llms-full.txt` has no single location for its pages' relative links to resolve from, so every link in it is absolute, or root-relative below the deployment base (`/project/docs/tags/`) without `site.url`. A link to a note that isn't public becomes its label, as in the page's own copy. A manual SvelteKit route at `llms.txt` or `llms-full.txt` wins.

Every theme shows two buttons on a note: Copy page puts the copy on the clipboard, and View as Markdown opens it. Each page also links its copy with `<link rel="alternate" type="text/markdown">`, so an agent that reads the page finds the copy.

Standalone Node, Cloudflare Workers, and Cloudflare Pages builds also send GET and HEAD requests for a page URL that prefer `text/markdown` to its copy, with a `303 See Other` to the `.md` URL. Agents follow the redirect, and the copy's relative links resolve from its own URL. Explicit `Accept` quality values take precedence. When HTML and Markdown are explicitly tied, HTML wins. With an absent or wildcard preference, the initial agent set includes GPTBot, ChatGPT-User, OAI-SearchBot, ClaudeBot, Claude-User, Claude-SearchBot, anthropic-ai, PerplexityBot, Perplexity-User, Amazonbot, and cohere-ai.

Page responses, the redirect and the HTML alike, carry `Vary: Accept, User-Agent` and `Cache-Control: private, no-cache`, since Cloudflare's shared cache does not key on those request headers. The `.md` copy itself is an ordinary static file. The platform wrapper runs the same `createServerHandle` router as `svartzHandle` before the adapter serves prerendered files. Workers use `assets.run_worker_first`, so the Workers wrapper serves Svartz's own files, the copies and attachments, from the `ASSETS` binding. Pages sends negotiated page routes through its worker, with or without a trailing slash. Browser pages stay prerendered. Static builds expose the `.md` URLs and alternate links through their static host.

In an existing SvelteKit host, `svartzHandle` negotiates requests that reach the app's hooks. To negotiate prerendered pages too, wrap its Node adapter with `withMarkdownNegotiation(adapter, 'node', 'build')` from `@svartz/vite/host`, matching the adapter's output directory. Cloudflare hosts can wrap their adapter with target `'cloudflare-workers'` or `'cloudflare-pages'` and must route page requests through the worker. The Workers wrapper reads static files from the adapter's default `ASSETS` binding. The wrapper uses the adapter's default Cloudflare output directory.

Turn all of it off with `discovery: { llms: { enabled: false } }`.
