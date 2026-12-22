import { describe, expect, it } from "vitest";
import { toString } from "mdast-util-to-string";
import { parseFragment } from "parse5";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type { IndexEntry, PluginContext, ProcessedFile, ResolvedConfig } from "@svartz/core";
import { parseFrontmatter } from "../src/parse-frontmatter";
import { filterUnpublished } from "../src/filter-unpublished";
import { allocateRoutesPlugin } from "../src/allocate-routes";
import { resolveLinks } from "../src/resolve-links";
import { transformDescription } from "../src/transform-description";
import { indexContent } from "../src/index-content";
import { rebaseLinks } from "../src/internal/agent-markdown";
import { emitDiscovery } from "../src/emit-discovery";
import { fileToSlug } from "../src/internal/slug";

const file = (path: string, content = ""): ProcessedFile => ({
  path,
  extension: path.slice(path.lastIndexOf(".")),
  slug: fileToSlug(path),
  content,
});

const setup = [
  "---",
  "title: Setup",
  "description: Install the CLI.",
  "---",
  "Read [[reference/api#Auth Flow|the API]] and [the next step](next.md).",
  "%%draft: ask legal first%%",
  "<!-- reviewer: rewrite this -->",
  "![[diagram.png|300]] ![[api]] ![Flow](../diagram.png)",
  "See [[missing]].",
  "",
  "```md",
  "%%keep%% [[keep]]",
  "```",
].join("\n");

function build(vault: ProcessedFile[], config: {
  url?: string;
  enabled?: boolean;
  optional?: boolean;
  frontmatter?: Partial<ResolvedConfig["frontmatter"]>;
} = {}) {
  const ctx: PluginContext = {
    config: {
      version: "1.0.0",
      id: "docs",
      path: "/vault",
      outDir: "/out/dist",
      include: [],
      exclude: [],
      publicationMode: "exclusion",
      linkResolution: "closest",
      theme: { base: "minimal" },
      frontmatter: {
        titleField: "title",
        descriptionField: "description",
        tagsField: "tags",
        aliasesField: "aliases",
        createdAtField: "created_at",
        updatedAtField: "updated_at",
        publishedField: "published_at",
        ...config.frontmatter,
      },
      site: { title: "Docs", description: "How to use it.", url: config.url },
      mountPath: "/docs",
      target: { type: "host" },
      plugins: [],
      discovery: {
        feed: { enabled: false, limit: 10, content: "summary", sort: "published" },
        sitemap: { enabled: false },
        llms: { enabled: config.enabled ?? true, optional: config.optional ?? false },
      },
    } as unknown as ResolvedConfig,
    files: vault,
    artifacts: new Map(),
    meta: new Map(),
  };
  parseFrontmatter().parseFrontmatter!.run(ctx);
  filterUnpublished().filterUnpublished!.run(ctx);
  allocateRoutesPlugin().allocateRoutes!.run(ctx);
  resolveLinks().resolveLinks!.run(ctx);
  transformDescription().transformDescription!.run(ctx);
  return ctx;
}

async function emit(ctx: PluginContext) {
  indexContent().indexContent!.run(ctx);
  await emitDiscovery().emitArtifacts!.run(ctx);
  return (name: string) => ctx.artifacts.get(`assets/${name}`)?.contents as string | undefined;
}

const vault = () => [
  file("index.md", "---\ntitle: Home\n---\nWelcome."),
  file("guides/setup.md", setup),
  file("guides/next.md", "---\ntitle: Next steps\n---\n# Next steps\n\nDone."),
  file("reference/api.md", "---\ntitle: API\ndescription: Endpoints.\n---\n## Auth Flow\n\nTokens."),
  file("widget.svx", "---\ntitle: Widget\ndescription: A counter.\n---\n<script>const secret = 'token';</script>\n# Widget\n\n<Counter />"),
  file("diagram.png"),
];

describe("Markdown copies for LLM agents", () => {
  it("leaves what is no address as written, and carries on", () => {
    const from = new URL("https://wiki.example/guide/");
    expect(rebaseLinks('[a](</\\\\>) <a href="/\\">b</a> [c](../d/)', from, (url) => url.pathname)).toBe('[a](</\\\\>) <a href="/\\">b</a> [c](/d/)');
  });

  it.each([
    { name: "missing", fields: "", properties: {}, title: "Note", description: "Body text." },
    { name: "authored", fields: "title: Authored\ndescription: Summary.\n", properties: { title: "Authored", description: "Summary." }, title: "Authored", description: "Summary." },
    { name: "empty", fields: 'title: ""\ndescription: ""\n', properties: { title: "", description: "" }, title: "Note", description: "Body text." },
    { name: "non-string", fields: "title: 42\ndescription: false\n", properties: { title: 42, description: false }, title: "Note", description: "Body text." },
    { name: "null", fields: "title: null\ndescription: null\n", properties: { title: null, description: null }, title: "Note", description: "Body text." },
    { name: "authored title", fields: "title: Authored\n", properties: { title: "Authored" }, title: "Authored", description: "Body text." },
    { name: "authored description", fields: "description: Summary.\n", properties: { description: "Summary." }, title: "Note", description: "Summary." },
  ])("keeps $name properties authored while copies retain display metadata", async ({ fields, properties, title, description }) => {
    const ctx = build([file("Note.md", `---\n${fields}category: guide\n---\nBody text.`)]);
    const asset = await emit(ctx);
    const entry = ctx.index!.entries[0]!;
    expect(entry.properties).toEqual({ ...properties, category: "guide" });
    expect(entry.title).toBe(title);
    expect(entry.description).toBe(description);
    expect(entry.isDescriptionGenerated ?? false).toBe(description === "Body text.");
    expect(asset("note.md")).toContain(`title: ${title}\n`);
    expect(asset("note.md")).toContain(`description: ${description}\n`);
    expect(asset("note.md")).toContain("category: guide\n");
  });

  it("respects configured fields and retains metadata added by later plugins", async () => {
    const ctx = build([file("Note.md", '---\nheading: ""\ntitle: Ordinary property\n---\nBody text.')], {
      frontmatter: { titleField: "heading", descriptionField: "summary" },
    });
    ctx.files[0]!.frontmatter!.plugin = "Added later";
    const asset = await emit(ctx);
    const entry = ctx.index!.entries[0]!;
    expect(entry.properties).toEqual({ heading: "", title: "Ordinary property", plugin: "Added later" });
    expect(entry.title).toBe("Note");
    expect(entry.description).toBe("Body text.");
    expect(asset("note.md")).toContain("heading: Note\n");
    expect(asset("note.md")).toContain("summary: Body text.\n");
    expect(asset("note.md")).toContain("plugin: Added later\n");
  });

  it("publishes a later plugin's title and description overrides", async () => {
    const ctx = build([file("Note.md", "Body text.")]);
    Object.assign(ctx.files[0]!.frontmatter!, { title: "Plugin title", description: "Plugin summary." });
    const asset = await emit(ctx);
    expect(ctx.index!.entries[0]!.properties).toEqual({ title: "Plugin title", description: "Plugin summary." });
    expect(asset("note.md")).toContain("title: Plugin title\ndescription: Plugin summary.\n");
  });

  it("does not apply stale defaults when a rebuild disables the description transform", async () => {
    const ctx = build([file("Note.md", "Body text.")]);
    await emit(ctx);
    ctx.files = [file("Note.md", "---\ntitle: Note\ndescription: Body text.\n---\nNew body.")];
    parseFrontmatter().parseFrontmatter!.run(ctx);
    const asset = await emit(ctx);
    expect(ctx.index!.entries[0]!.properties).toEqual({ title: "Note", description: "Body text." });
    expect(asset("note.md")).toContain("title: Note\ndescription: Body text.\n");
  });

  it("preserves authored properties in protected entries and redacts their public shells", async () => {
    const ctx = build([file("Note.md", '---\ntitle: ""\ncategory: staff\n---\nSecret text.')]);
    ctx.files[0]!.protection = { group: "staff", hidden: false };
    const asset = await emit(ctx);
    const protectedEntries = ctx.meta.get("svartz:protectedEntries") as Map<string, IndexEntry[]>;
    expect(protectedEntries.get("staff")![0]).toMatchObject({
      title: "Note",
      description: "Secret text.",
      properties: { title: "", category: "staff" },
    });
    expect(ctx.index!.entries[0]!.properties).toEqual({});
    expect(asset("note.md")).toBeUndefined();
  });

  it("writes each public page as Markdown with links to the other copies", async () => {
    const asset = await emit(build(vault()));
    expect(asset("guides/setup.md")).toBe([
      "---",
      "title: Setup",
      "description: Install the CLI.",
      "---",
      "",
      "# Setup",
      "",
      "Read [the API](../reference/api.md#auth-flow) and [the next step](next.md).",
      "",
      "![](../diagram.png) [api](../reference/api.md) ![Flow](../diagram.png)",
      "See missing.",
      "",
      "```md",
      "%%keep%% [[keep]]",
      "```",
      "",
    ].join("\n"));
    // An extracted description joins the published properties too.
    expect(asset("guides/next.md")).toBe("---\ntitle: Next steps\ndescription: Done.\n---\n\n# Next steps\n\nDone.\n");
    expect(asset("index.md")).toBe("---\ntitle: Home\ndescription: Welcome.\n---\n\n# Home\n\nWelcome.\n");
    // Svelte script stays out; the authored markup stays in.
    expect(asset("widget.md")).toBe("---\ntitle: Widget\ndescription: A counter.\n---\n\n# Widget\n\n<Counter />\n");
  });

  it("indexes every copy in llms.txt and links absolutely when the site has a URL", async () => {
    const ctx = build(vault(), { url: "https://example.com/site" });
    const asset = await emit(ctx);
    expect(asset("llms.txt")).toBe([
      "# Docs",
      "",
      "> How to use it.",
      "",
      "Each page links to a Markdown copy of its content. [llms-full.txt](https://example.com/site/docs/llms-full.txt) holds every page in one file.",
      "",
      "## Pages",
      "",
      "- [Home](https://example.com/site/docs/index.md): Welcome.",
      "- [Widget](https://example.com/site/docs/widget.md): A counter.",
      "",
      "## Guides",
      "",
      "- [Next steps](https://example.com/site/docs/guides/next.md): Done.",
      "- [Setup](https://example.com/site/docs/guides/setup.md): Install the CLI.",
      "",
      "## Reference",
      "",
      "- [API](https://example.com/site/docs/reference/api.md): Endpoints.",
      "",
    ].join("\n"));
    expect(asset("guides/setup.md")).toContain("[the next step](https://example.com/site/docs/guides/next.md)");
    expect(ctx.index!.entries.find((entry) => entry.slug === "guides/setup")?.markdownHref).toBe("/docs/guides/setup.md");
  });

  const explorerVault = () => [
    file("index.md", "---\ntitle: Home\n---\nWelcome."),
    file("about.md", "---\ntitle: About\n---\nWho we are."),
    file("appendix/api.md", "---\ntitle: API\n---\nEndpoints."),
    file("guides/index.md", "---\ntitle: Guides\norder: 1\n---\nStart here. Then read [[step-2]]."),
    file("guides/step-10.md", "---\ntitle: Step 10\ntags: [advanced]\n---\nLast."),
    file("guides/step-2.md", "---\ntitle: Step 2\n---\nSecond."),
    file("guides/zeta.md", "---\ntitle: Zeta\norder: 1\n---\nFirst."),
    file("guides/deep/dive.md", "---\ntitle: Dive\n---\nDeeper."),
  ];

  it("sections llms.txt by top-level folder in explorer order", async () => {
    const asset = await emit(build(explorerVault()));
    // A folder's `order` comes from its folder note, which leads its section. Folders list before notes, then
    // `order`, then titles in natural order.
    expect(asset("llms.txt")).toBe([
      "# Docs",
      "",
      "> How to use it.",
      "",
      "Each page links to a Markdown copy of its content. [llms-full.txt](llms-full.txt) holds every page in one file.",
      "",
      "## Pages",
      "",
      "- [Home](index.md): Welcome.",
      "- [About](about.md): Who we are.",
      "",
      "## Guides",
      "",
      "- [Guides](guides.md): Start here. Then read step-2.",
      "- [Dive](guides/deep/dive.md): Deeper.",
      "- [Zeta](guides/zeta.md): First.",
      "- [Step 2](guides/step-2.md): Second.",
      "- [Step 10](guides/step-10.md): Last.",
      "",
      "## Appendix",
      "",
      "- [API](appendix/api.md): Endpoints.",
      "",
    ].join("\n"));
  });

  it("writes every page into llms-full.txt in llms.txt order, linking from its own location", async () => {
    const asset = await emit(build(explorerVault(), { url: "https://example.com" }));
    expect(asset("llms-full.txt")).toBe([
      "# Docs",
      "",
      "> How to use it.",
      "",
      ...[
        ["Home", "", "Welcome."],
        ["About", "about/", "Who we are."],
        ["Guides", "guides/", "Start here. Then read [step-2](https://example.com/docs/guides/step-2.md)."],
        ["Dive", "guides/deep/dive/", "Deeper."],
        ["Zeta", "guides/zeta/", "First."],
        ["Step 2", "guides/step-2/", "Second."],
        ["Step 10", "guides/step-10/", "Last."],
        ["API", "appendix/api/", "Endpoints."],
      ].flatMap(([title, path, body]) => [`# ${title}`, "", `Source: https://example.com/docs/${path}`, "", body, ""]),
    ].join("\n"));
  });

  it("links absolutely from llms-full.txt, wherever the page sat", async () => {
    const full = (await emit(build([
      file("guides/setup.md", "---\ntitle: Setup\n---\nSee [all tags](../tags/), [[next]], ![[diagram.png]] and [the API][api].\n\n[api]: ../reference/api.md"),
      file("guides/next.md", "---\ntitle: Next\n---\nDone."),
      file("reference/api.md", "---\ntitle: API\n---\nEndpoints."),
      file("diagram.png"),
    ])))("llms-full.txt")!;
    expect(full).toContain("See [all tags](/docs/tags/), [next](/docs/guides/next.md), ![](/docs/diagram.png) and [the API][");
    expect(full).toContain("]: /docs/reference/api.md");
  });

  it.each([
    { name: "a deployment base and no site.url", url: undefined, deploymentBase: "/project", origin: "https://deployed.invalid/project" },
    { name: "site.url", url: "https://example.com/project", deploymentBase: undefined, origin: "https://example.com/project" },
  ])("sends every llms-full.txt link where the page's own copy sends it, with $name", async ({ url, deploymentBase, origin }) => {
    const setup = [
      "---\ntitle: Setup\n---",
      "[About](../../../about/), [search](../search/?q=a#results), [step](<next.md#Step One>), [top](#top), [site](https://example.org/x).",
      "![Diagram](../diagram.png) [Manual][manual] [Next][next] [CDN][cdn] <img src=\"../diagram.png\" alt=\"Diagram\">",
      // Angle brackets around a space, a backslash escape, protocol-relative URLs, and a `)` with a title.
      "[Two words](<../search/?q=two words>), [escaped](../a\\_b/), ![Logo](//cdn.example.org/logo.png), ![Plot](</docs/charts/run).png> 'Original plot').",
      "",
      // A `|` in a table cell's destination, and a `srcset` whose first URL holds a comma.
      "| Link | Image |",
      "| --- | --- |",
      "| [pipe](../a\\|b/) | <img srcset=\"../a,b.png 1x, ../c.png 2x, https://cdn.example.org/d.png 3x\"> |",
      "",
      "[manual]: ../manual.md",
      "[next]: next.md#step-one",
      "[cdn]: //cdn.example.org/lib.js \"Library\"",
    ].join("\n");
    const ctx = build([file("guides/setup.md", setup), file("guides/next.md", "---\ntitle: Next\n---\nDone."), file("diagram.png")], { url });
    if (deploymentBase) ctx.meta.set("svartz:deploymentBase", deploymentBase);
    const asset = await emit(ctx);
    // Each destination in reading order with its title, as a reader fetching the file from `from` reaches it.
    const destinations = (markdown: string, from: string) => {
      const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
      const definitions = new Map<string, { url: string; title?: string | null }>();
      visit(tree, "definition", (node) => void definitions.set(node.identifier, node));
      const links: { url: string; title?: string | null }[] = [];
      visit(tree, (node) => {
        if (node.type === "link" || node.type === "image") links.push(node);
        if (node.type === "linkReference" || node.type === "imageReference") links.push(definitions.get(node.identifier)!);
        if (node.type === "html") {
          for (const element of parseFragment(node.value).childNodes) {
            if (!("attrs" in element)) continue;
            for (const { name, value } of element.attrs) {
              if (name === "src") links.push({ url: value });
              // Each candidate's URL is a run of non-whitespace, minus trailing commas, as the HTML spec reads it.
              if (name === "srcset") {
                const tokens = value.trim().split(/\s+/);
                links.push(...tokens.filter((_, index) => index === 0 || tokens[index - 1]!.endsWith(",")).map((url) => ({ url: url.replace(/,+$/, "") })));
              }
            }
          }
        }
      });
      // `|` and `%7C` name the same URL.
      return links.map(({ url, title }) => [new URL(url, from).href.replaceAll("|", "%7C"), title ?? null]);
    };
    const copy = destinations(asset("guides/setup.md")!, `${origin}/docs/guides/setup.md`);
    expect(copy).toHaveLength(18);
    // GFM autolinks the bare URL on each page's `Source:` line; that line names the page rather than linking from it.
    const full = asset("llms-full.txt")!.replace(/^Source: .*$/gm, "");
    expect(destinations(full, `${origin}/docs/llms-full.txt`)).toEqual(copy);
  });

  it("keeps the deployment base in llms-full.txt links without site.url", async () => {
    const ctx = build([
      file("guides/setup.md", "---\ntitle: Setup\n---\nSee [more](../tags/?sort=new#top) and [[next]]."),
      file("guides/next.md", "---\ntitle: Next\n---\nDone."),
    ]);
    ctx.meta.set("svartz:deploymentBase", "/project");
    const full = (await emit(ctx))("llms-full.txt")!;
    expect(full).toContain("# Setup\n\nSource: /project/docs/guides/setup/\n\nSee [more](/project/docs/tags/?sort=new#top) and [next](/project/docs/guides/next.md).");
  });

  it("turns a link to an unpublished note into its label in llms-full.txt, as in the page's copy", async () => {
    const asset = await emit(build([file("guides/setup.md", "---\ntitle: Setup\n---\nSee [the API](../reference/api.md).")]));
    expect(asset("guides/setup.md")).toContain("See the API.");
    expect(asset("llms-full.txt")).toContain("See the API.");
  });

  it("keeps a wikilink's formatting in the page's copy", async () => {
    const asset = await emit(build([file("setup.md", "---\ntitle: Setup\n---\nSee [[next|the *next* `steps[0]`]] and [[gone|the *old* one]].\n\n[[next|a \\` then `steps[0]`]]\n\n![[next|the *next* one]]\n\n| Step |\n| - |\n| ![[next\\|the next]] |"), file("next.md", "---\ntitle: Next\n---\nMore.")]));
    expect(asset("setup.md")).toMatch(/See \[the \*next\* `steps\[0\]`\]\([^)]*next\.md\) and the \*old\* one\./);
    expect(asset("setup.md")).toMatch(/^\[a \\` then `steps\[0\]`\]\([^)]*next\.md\)$/m);
    expect(asset("setup.md")).toMatch(/^\[the \*next\* one\]\([^)]*next\.md\)$/m);
    expect(asset("setup.md")).toMatch(/^\| \[the next\]\([^)]*next\.md\) \|$/m);
  });

  it("leads a copy's links to the ids headings have", async () => {
    const asset = await emit(build([
      file("setup.md", "---\ntitle: Setup\n---\n[[next#Costs]], [[#Own part]], [[#Nope]] and [the costs](next.md#Costs).\n\n## Own ![](https://e.com/a.png) *part*"),
      file("next.md", "---\ntitle: Next\n---\n## Costs ![](https://e.com/a.png)"),
    ]));
    expect(asset("setup.md")).toMatch(/\[next\]\([^)]*next\.md#costs-\), \[Own part\]\([^)]*setup\.md#own--part\), Nope and \[the costs\]\([^)]*next\.md#costs-\)\./);
  });

  it("keeps each page's references and fences to itself in llms-full.txt", async () => {
    const full = (await emit(build([
      file("a.md", "---\ntitle: A\n---\nRead [doc] and [more][doc].[^1]\n\n[doc]: https://a.example\n[^1]: A's note.\n\n```js\nconst open = true;"),
      // An escaped bracket inside a label is part of the label.
      file("b.md", "---\ntitle: B\n---\nRead [the doc][doc] and [Docs][some\\[key].[^1]\n\n[doc]: https://b.example\n[some\\[key]: https://b.example/key\n[^1]: B's note."),
    ])))("llms-full.txt")!;
    // Read the file as one document, the way an agent's Markdown parser would.
    const tree = unified().use(remarkParse).use(remarkGfm).parse(full);
    const definitions = new Map<string, string>();
    visit(tree, "definition", (node) => void definitions.set(node.identifier, node.url));
    const footnotes = new Map<string, string>();
    visit(tree, "footnoteDefinition", (node) => void footnotes.set(node.identifier, toString(node)));
    const pages: { title: string; links: string[]; notes: string[] }[] = [];
    visit(tree, (node) => {
      if (node.type === "heading" && node.depth === 1) pages.push({ title: toString(node), links: [], notes: [] });
      if (node.type === "linkReference") pages.at(-1)!.links.push(definitions.get(node.identifier)!);
      if (node.type === "footnoteReference") pages.at(-1)!.notes.push(footnotes.get(node.identifier)!);
    });
    expect(pages).toEqual([
      { title: "Docs", links: [], notes: [] },
      { title: "A", links: ["https://a.example", "https://a.example"], notes: ["A's note."] },
      { title: "B", links: ["https://b.example", "https://b.example/key"], notes: ["B's note."] },
    ]);
  });

  it("keeps ## Optional for the opt-in section when a folder has that name", async () => {
    const asset = await emit(build([file("Optional/start-here.md", "---\ntitle: Start here\n---\nRead me first.")]));
    expect(asset("llms.txt")).toContain("## Optional (folder)\n\n- [Start here](optional/start-here.md): Read me first.");
    expect(asset("llms.txt")).not.toMatch(/^## Optional$/m);
  });

  it("lists tag pages, folder listings and the feed under Optional only when asked", async () => {
    expect(await emit(build(explorerVault())).then((asset) => asset("llms.txt"))).not.toContain("## Optional");
    const asset = await emit(build(explorerVault(), { optional: true }));
    expect(asset("llms.txt")!.split("## Optional\n\n")[1]).toBe([
      "- [Tags](tags/): Every tag.",
      "- [#advanced](tags/advanced/): Pages tagged advanced.",
      "- [Folders](folders/): Every folder.",
      "- [Appendix](folders/appendix/): Pages in the Appendix folder.",
      "- [Guides](folders/guides/): Pages in the Guides folder.",
      "- [Deep](folders/guides/deep/): Pages in the Deep folder.",
      "- [Feed](feed/): The latest pages.",
      "",
    ].join("\n"));
  });

  it("leaves llms.txt and llms-full.txt to a host route that owns them", async () => {
    expect(await emit(build(vault())).then((asset) => asset("llms-full.txt"))).toBeDefined();
    const ctx = build(vault());
    ctx.meta.set("reservedRoutes", new Set(["llms.txt", "llms-full.txt"]));
    const asset = await emit(ctx);
    expect(asset("llms.txt")).toBeUndefined();
    expect(asset("llms-full.txt")).toBeUndefined();
    expect(asset("guides/setup.md")).toBeDefined();
  });

  it("gives a protected note no copy and links to its locked page instead", async () => {
    const ctx = build(vault());
    ctx.files.find((note) => note.path === "reference/api.md")!.protection = { group: "staff", hidden: false };
    const asset = await emit(ctx);
    expect(asset("reference/api.md")).toBeUndefined();
    expect(asset("llms.txt")).not.toContain("API");
    expect(asset("llms-full.txt")).not.toContain("Tokens.");
    expect(asset("guides/setup.md")).toContain("[the API](../reference/api/#auth-flow)");
    expect(ctx.index!.entries.find((entry) => entry.slug === "reference/api")?.markdownHref).toBeUndefined();
  });

  it("rewrites every attachment and reference link for the copy's location", async () => {
    const landing = [
      "---",
      "title: Guides",
      "description: Start here.",
      "---",
      "![Flow][diagram] and [the setup][setup].",
      "",
      '<img src="diagram.svg" srcset="diagram.svg 1x, diagram@2x.svg 2x" />',
      "",
      "[Manual](manual.pdf#page=3) ![Logo](sprite.svg#logo?v=2)",
      "",
      "[diagram]: diagram.svg",
      "[setup]: <setup.md#Install Steps>",
    ].join("\n");
    const asset = await emit(build([
      file("guides/index.md", landing),
      file("guides/setup.md", "# Setup"),
      file("guides/diagram.svg"),
      file("guides/diagram@2x.svg"),
      file("guides/manual.pdf"),
      file("guides/sprite.svg"),
    ]));
    expect(asset("guides.md")).toBe([
      "---",
      "title: Guides",
      "description: Start here.",
      "---",
      "",
      "# Guides",
      "",
      "![Flow][diagram] and [the setup][setup].",
      "",
      '<img src="guides/diagram.svg" srcset="guides/diagram.svg 1x, guides/diagram%402x.svg 2x" />',
      "",
      "[Manual](guides/manual.pdf#page=3) ![Logo](guides/sprite.svg#logo?v=2)",
      "",
      "[diagram]: guides/diagram.svg",
      "[setup]: <guides/setup.md#install-steps>",
      "",
    ].join("\n"));
  });

  it("keeps a rewritten link's label markup and title, and external reference URLs as authored", async () => {
    const body = [
      "---",
      "title: Links",
      "description: Both kinds.",
      "---",
      '[Run `setup` *first*](setup.md "Install") and [the site][external].',
      "",
      "",
      "> > [Quoted](",
      "> > setup.md)",
      "",
      "[external]: https://example.com/setup.md#Install",
    ].join("\n");
    const asset = await emit(build([file("links.md", body), file("setup.md", "# Setup")]));
    // A destination on the next quoted line keeps the line's markers.
    expect(asset("links.md")).toContain("> > [Quoted](\n> > setup.md)");
    expect(asset("links.md")).toContain('[Run `setup` *first*](setup.md "Install") and [the site][external].');
    expect(asset("links.md")).toContain("[external]: https://example.com/setup.md#Install");
  });

  it("keeps code whitespace and leaves host-owned Markdown URLs to the host", async () => {
    const code = "```js\nconst text = `a\n\n\n  \nb`;\n```";
    const properties = "---\ntitle: Snippet\ndescription: Code.\n---\n";
    const ctx = build([file("snippet.md", `${properties}# Snippet\n\n%%hidden%%\n\n\n${code}`), file("api.md", "# API")]);
    ctx.meta.set("reservedRoutes", new Set(["api.md"]));
    const asset = await emit(ctx);
    expect(asset("snippet.md")).toBe(`${properties}\n# Snippet\n\n${code}\n`);
    expect(asset("api.md")).toBeUndefined();
    expect(asset("llms.txt")).not.toContain("api.md");
  });

  it("keeps a public page in llms-full.txt when the host owns its copy's URL, and leaves hidden pages out", async () => {
    const ctx = build([
      file("api.md", "---\ntitle: API\n---\nEndpoints."),
      file("draft.md", "---\ntitle: Draft\nhidden: true\n---\nNot yet."),
      file("vault.md", "---\ntitle: Vault\nencrypted: true\n---\nCiphertext."),
    ]);
    ctx.meta.set("reservedRoutes", new Set(["api.md"]));
    const full = (await emit(ctx))("llms-full.txt");
    expect(full).toContain("# API\n\nSource: /docs/api/\n\nEndpoints.");
    expect(full).not.toContain("Not yet.");
    expect(full).not.toContain("Ciphertext.");
  });

  it("writes nothing when the vault disables it", async () => {
    const ctx = build(vault(), { enabled: false });
    await emit(ctx);
    expect([...ctx.artifacts.keys()]).toEqual([]);
    expect(ctx.index!.entries.some((entry) => entry.markdownHref)).toBe(false);
  });
});

// Proves a video or PDF that labels a link leaves one link, with the same words, whatever its description holds: read
// back with a Markdown parser, as an agent does.
it("keeps a link whole when an upload labels it", async () => {
  const video = `media:${"b".repeat(64)}.mp4`;
  const asset = await emit(build([file("films.md", [
    `[![Trailer&#92;](${video})](https://film.test/a)`,
    `| Film |\n| - |\n| [![Part 1 &#124; \\*Dawn\\* \\[HD\\]](${video})](https://film.test/b) |`,
  ].join("\n\n"))]));
  const copy = asset("films.md")!.split("\n# ")[1]!;
  const links: [string, string][] = [];
  visit(unified().use(remarkParse).use(remarkGfm).parse(copy), "link", (link) => void links.push([toString(link), link.url]));

  expect(links).toEqual([["Trailer\\", "https://film.test/a"], ["Part 1 | *Dawn* [HD]", "https://film.test/b"]]);
});

// Proves a pipe in an attribute doesn't split the table cell its image is in.
it("keeps an image in its table cell when an address beside an upload holds a pipe", async () => {
  const asset = await emit(build([file("art.md", `| Art |\n| - |\n| <img srcset="media:${"a".repeat(64)}.png 1x, https://cdn.test/a&#124;b.png 2x"> |`)]));
  const cells: string[] = [];
  visit(unified().use(remarkParse).use(remarkGfm).parse(asset("art.md")!), "tableCell", (cell) => void cells.push(cell.children.map((child) => ("value" in child ? child.value : "")).join("")));

  expect(cells).toHaveLength(2);
  expect(cells[1]).toMatch(/^<img srcset="[^"]*\/a{64}\.png\/ 1x, https:\/\/cdn\.test\/a&#124;b\.png 2x">$/);
});

// Proves a tab in a list, which Markdown turns into spaces, costs no line of its HTML block an address.
it("rewrites addresses on every line of an HTML block with a tab in a list", async () => {
  const asset = await emit(build([file("guides/art.md", [
    `- <div><img src="media:${"a".repeat(64)}.png">`,
    '  <a href="../before/">Before</a>',
    '\t<a href="../tabbed/">Tabbed</a>',
    '  <a href="../after/">After</a></div>',
  ].join("\n"))]));

  expect(asset("guides/art.md")).toMatch(/<img src="[^"]*_svartz\/media\/a{64}\.png\/">/);
  const full = asset("llms-full.txt")!;
  expect([...full.matchAll(/(?:src|href)="([^"]*)"/g)].map(([, url]) => url)).toEqual([
    `/docs/_svartz/media/${"a".repeat(64)}.png/`, "/docs/before/", "/docs/tabbed/", "/docs/after/",
  ]);
  expect(full).toContain('\n\t<a href="/docs/tabbed/">');
});

// Proves each address in quoted HTML is rewritten in its own place. The `> ` that Markdown drops from every line puts a
// later address where an identical earlier one sits in the source.
it.each([
  {
    name: "a link repeated further down",
    lines: ["<div>", ...Array.from({ length: 9 }, () => "<p>Item</p>"), '<a href="../">A</a>', '<a href="../">A</a>', "</div>"],
    expected: ['<a href="/docs/">A</a>', '<a href="/docs/">A</a>'],
  },
  {
    name: "an image whose data-src holds the same address",
    lines: ["<div>", "<p>1</p>", "<p>2</p>", "<p>3</p>", "<p>4</p>", "<img data-src=a.png src=a.png>", "</div>"],
    expected: ['<img data-src=a.png src="/docs/guides/a.png">'],
  },
  {
    name: "a table's second line",
    lines: ["<table>", '<tr><td><a href="../paris/">Paris</a></td></tr>', "</table>"],
    expected: ['<tr><td><a href="/docs/paris/">Paris</a></td></tr>'],
  },
])("rebases quoted HTML in llms-full.txt without site.url: $name", async ({ lines, expected }) => {
  const asset = await emit(build([file("guides/quote.md", lines.map((line) => `> ${line}`).join("\n"))]));

  const rebased = asset("llms-full.txt")!.split("\n").filter((line) => /<(?:a|img) /.test(line));
  expect(rebased).toEqual(expected.map((line) => `> ${line}`));
});

// Proves a rewritten attribute stays inside its quote when it was written over several lines, each with its own marker.
it("keeps an image whole when its srcset runs over several quoted lines", async () => {
  const upload = `${"a".repeat(64)}.png`;
  const asset = await emit(build([file("guides/art.md", [
    "> <div>",
    `>\t<img srcset="media:${upload} 640w`,
    '>\t480h, ../b.png 320w" alt="Art">',
    "> </div>",
  ].join("\n"))]));

  const quotedImages = (markdown: string) => {
    const images: string[][] = [];
    visit(unified().use(remarkParse).use(remarkGfm).parse(markdown), "blockquote", (quote) => visit(quote, "html", (node) => {
      const [div] = parseFragment(node.value).childNodes;
      for (const child of div && "childNodes" in div ? div.childNodes : []) {
        if ("attrs" in child) images.push(child.attrs.map(({ value }) => value.replace(/\s+/g, " ")));
      }
    }));
    return images;
  };
  expect(quotedImages(asset("guides/art.md")!)).toEqual([[expect.stringMatching(new RegExp(`/media/${upload}/ 640w 480h, ../b\\.png 320w$`)), "Art"]]);
  expect(quotedImages(asset("llms-full.txt")!)).toEqual([[`/docs/_svartz/media/${upload}/ 640w 480h, /docs/b.png 320w`, "Art"]]);
});
