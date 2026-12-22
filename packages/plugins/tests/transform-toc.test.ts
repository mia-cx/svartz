import { runStages, STAGE_NAMES, type PluginContext, type ProcessedFile, type ResolvedConfig } from "@svartz/core";
import type { Element, ElementContent } from "hast";
import { visit } from "unist-util-visit";
import { expect, it } from "vitest";
import { createCorePlugins } from "../src/index";
import { renderMarkdownTree } from "../src/internal/render-markdown";

const toText = (node: ElementContent): string => (node.type === "text" ? node.value : "children" in node ? node.children.map(toText).join("") : "");
const note = (path: string, content: string): ProcessedFile => ({ path, slug: path.replace(/\.md$/, "").toLowerCase(), extension: ".md", content });

async function build(files: ProcessedFile[]) {
  const ctx = {
    config: {
      id: "notes", mountPath: "", include: [], exclude: [], publicationMode: "exclusion", linkResolution: "closest",
      theme: { base: "minimal" }, frontmatter: { titleField: "title", aliasesField: "aliases", tagsField: "tags" },
    } as unknown as ResolvedConfig,
    files, artifacts: new Map(), meta: new Map(),
  } as unknown as PluginContext;
  await runStages(createCorePlugins(), ctx, STAGE_NAMES.slice(STAGE_NAMES.indexOf("parseFrontmatter"), STAGE_NAMES.indexOf("transformEmbeds") + 1));
  /** The elements on the built page of `path`, in order. */
  const elements = async (path: string) => {
    const found: Element[] = [];
    visit(await renderMarkdownTree(ctx, ctx.files.find((file) => file.path === path)!.content), "element", (element: Element) => void found.push(element));
    return found;
  };
  return { ctx, elements };
}

const asset = (path: string): ProcessedFile => ({ path, slug: path, extension: `.${path.split(".").at(-1)}`, content: "", sourcePath: `/vault/${path}` });

// Proves the contents list names each heading as the page shows it, though links and highlights are already HTML when
// the list is made, and that each entry leads to the heading's own id.
it("lists headings by their plain text, under the ids the page gives them", async () => {
  const { ctx, elements } = await build([
    note("Dawn.md", "The operation."),
    note("Hub.md", [
        "### [[Dawn]]",
        "## Before *[[Dawn|the raid]]* and [[Nowhere]]",
        "## A [link](https://example.com/a \"Title\") to `code` and **bold**",
        "## ==Marked== #tagged",
        "### [[Dawn]]",
        "## ![A crest](https://example.com/crest.svg) House Quill",
        "## ![[crest.svg]] House Vessa",
        "## ![A crest](https://example.com/crest.svg)",
        "## ![[crest.svg]]",
        "## Use `![[note]]`",
        "## Use `[[note|label]]`, not \\[[note]]",
        "## <b>Salt</b> &amp; `<rope>`",
        "## [[Dawn|the *raid*]]",
        "![[crest.svg]] Underlined\n===",
        "![[crest.svg]] House Quill\n---",
        // An embedded note is a block, so the page has no heading here.
        "![[Dawn]] Campaign\n===",
        "![A crest](https://example.com/crest.svg) Underlined\n---",
        "## Dawn",
        // A file the page can only link to shows its label or its path; sound has no words, as a picture has none.
        "## ![[brief.zip|Brief]]",
        "## ![[brief.zip]] and [[Dawn|the `raid`]]",
        "## ![[horn.mp3|Horn]]",
        "## ![[lost.zip|Lost]]",
      ].join("\n\n")),
      asset("crest.svg"), asset("files/brief.zip"), asset("horn.mp3"),
  ]);

  const hub = ctx.files.find(({ path }) => path === "Hub.md")!;
  expect(hub.toc!.map(({ text }) => text)).toEqual([
    "Dawn", "Before the raid and Nowhere", "A link to code and bold", "Marked #tagged", "Dawn", "House Quill", "House Vessa",
    "Use ![[note]]", "Use [[note|label]], not [[note]]", "Salt & <rope>", "the raid", "Underlined", "House Quill", "Underlined", "Dawn",
    "Brief", "files/brief.zip and the raid", "Lost",
  ]);

  const ids: unknown[] = [];
  let links = 0;
  for (const element of await elements("Hub.md")) {
    // The list leaves out a heading that shows only a picture.
    if (/^h\d$/.test(element.tagName) && toText(element).trim()) ids.push(element.properties.id);
    if (element.properties.href === "../dawn/") links += 1;
  }
  expect(hub.toc!.map(({ slug }) => slug)).toEqual(ids);
  // The five headings that link to Dawn, and the embedded note's link to its page.
  expect(links).toBe(6);
});

// Proves a reader who follows an embedded section to its source lands on the heading the embed shows.
it.each([
  ["Costs", "Costs ![Chart](chart.svg)"], ["Costs", "Costs ![[chart.svg]]"], ["Costs", "![[chart.svg]] Costs"], ["Costs", "==Costs== %%check these%%"],
  ["Costs of the raid", "Costs of [[Dawn|the *raid*]]"], ["Brief", "![[brief.zip|Brief]]"], ["Brief", "![[lost.zip|Brief]]"],
])("links an embed of #%s to the id of the heading it shows, %s", async (section, heading) => {
  const { elements } = await build([
    note("Home.md", `![[Report#${section}]]`),
    note("Report.md", `## Gains\n\n%%\n## A draft\n%%\n\n## ![[chart.svg]]\n\n## ${heading}\n\nThe section.\n\n## Losses\n\nLater.`),
    note("Dawn.md", "Won."), asset("chart.svg"), asset("brief.zip"),
  ]);
  const home = await elements("Home.md");
  expect(home.map(toText).join("\n")).toContain("The section.");
  const [, id] = String(home.find(({ tagName }) => tagName === "a")!.properties.href).split("#");
  const headings = (await elements("Report.md")).filter(({ tagName }) => tagName === "h2");
  expect(headings.map(({ properties }) => properties.id)).toContain(id);
  expect(headings.findIndex(({ properties }) => properties.id === id)).toBe(2);
});
