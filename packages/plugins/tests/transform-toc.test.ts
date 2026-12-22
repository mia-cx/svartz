import { runStages, STAGE_NAMES, type PluginContext, type ProcessedFile, type ResolvedConfig } from "@svartz/core";
import type { Element, ElementContent } from "hast";
import { visit } from "unist-util-visit";
import { expect, it } from "vitest";
import { createCorePlugins } from "../src/index";
import { renderMarkdownTree } from "../src/internal/render-markdown";

const toText = (node: ElementContent): string => (node.type === "text" ? node.value : "children" in node ? node.children.map(toText).join("") : "");
const note = (path: string, content: string): ProcessedFile => ({ path, slug: path.replace(/\.md$/, "").toLowerCase(), extension: ".md", content });

// Proves the contents list names each heading as the page shows it, though links and highlights are already HTML when
// the list is made, and that each entry leads to the heading's own id.
it("lists headings by their plain text, under the ids the page gives them", async () => {
  const ctx = {
    config: {
      id: "notes", mountPath: "", include: [], exclude: [], publicationMode: "exclusion", linkResolution: "closest",
      theme: { base: "minimal" }, frontmatter: { titleField: "title", aliasesField: "aliases", tagsField: "tags" },
    } as unknown as ResolvedConfig,
    files: [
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
      ].join("\n\n")),
      { path: "crest.svg", slug: "crest", extension: ".svg", content: "", sourcePath: "/vault/crest.svg" },
    ],
    artifacts: new Map(),
    meta: new Map(),
  } as unknown as PluginContext;
  await runStages(createCorePlugins(), ctx, STAGE_NAMES.slice(STAGE_NAMES.indexOf("parseFrontmatter"), STAGE_NAMES.indexOf("transformEmbeds") + 1));

  const hub = ctx.files.find(({ path }) => path === "Hub.md")!;
  expect(hub.toc!.map(({ text }) => text)).toEqual([
    "Dawn", "Before the raid and Nowhere", "A link to code and bold", "Marked #tagged", "Dawn", "House Quill", "House Vessa",
    "Use ![[note]]", "Use [[note|label]], not [[note]]", "Salt & <rope>", "[[Dawn|the raid]]", "Underlined", "House Quill", "Underlined", "Dawn",
  ]);

  const ids: unknown[] = [];
  let links = 0;
  visit(await renderMarkdownTree(ctx, hub.content), "element", (element: Element) => {
    // The list leaves out a heading that shows only a picture.
    if (/^h\d$/.test(element.tagName) && toText(element).trim()) ids.push(element.properties.id);
    if (element.properties.href === "../dawn/") links += 1;
  });
  expect(hub.toc!.map(({ slug }) => slug)).toEqual(ids);
  // The three headings that link to Dawn, and the embedded note's link to its page.
  expect(links).toBe(4);
});
