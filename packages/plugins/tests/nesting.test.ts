import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStages, STAGE_NAMES, type PluginContext } from "@svartz/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCorePlugins, oxHugoFlavoredMarkdown, roamFlavoredMarkdown } from "../src/index";
import { compileNoteVersion, NestingError } from "../src/note-version";

let vault: string;
let warnings: string[];
beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), "svartz-nesting-"));
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((message: string) => void warnings.push(message));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(vault, { recursive: true, force: true });
});

/** Builds the vault with `notes`, by path, as a site does, from reading its files to writing its pages. */
async function publish(notes: Record<string, string>, extra: ReturnType<typeof createCorePlugins> = []) {
  for (const [path, content] of Object.entries(notes)) await writeFile(join(vault, path), content);
  const plugins = [...extra, ...createCorePlugins()];
  const ctx = {
    config: {
      id: "notes", path: vault, outDir: join(vault, ".svartz", "dist"), mountPath: "", include: [], exclude: [], publicationMode: "exclusion", linkResolution: "closest",
      theme: { base: "minimal", routes: {} }, site: { title: "Notes", url: "https://example.com" },
      frontmatter: { titleField: "title", aliasesField: "aliases", tagsField: "tags", descriptionField: "description", createdAtField: "created", updatedAtField: "updated", publishedField: "publish" },
      discovery: {
        dateSources: ["frontmatter"], feed: { enabled: true, content: "full", sort: "published", limit: 20 }, sitemap: { enabled: true }, llms: { enabled: true, optional: false },
        robots: { enabled: true, search: true, aiInput: true, training: true, bots: true, contentSignals: {}, rules: [], raw: "" },
      },
    },
    plugins, files: [], artifacts: new Map(), meta: new Map(),
  } as unknown as PluginContext;
  await runStages(plugins, ctx, STAGE_NAMES.slice(STAGE_NAMES.indexOf("discoverFiles"), STAGE_NAMES.indexOf("emitArtifacts") + 1));
  const everything = JSON.stringify([ctx.index, [...ctx.artifacts].map(([key, { contents }]) => [key, String(contents)])]);
  return { ctx, everything, content: (path: string) => ctx.files.find((file) => file.path === path)?.content };
}

const DEEP = {
  "unclosed tags": "<div>".repeat(3000),
  "more tags than Svelte takes": "<div>".repeat(800),
  "tags after a comment on their line": `%% a comment %%${"<div>".repeat(800)}`,
  "quote marks": "> ".repeat(12_000),
  "nested lists": Array.from({ length: 300 }, (_, level) => `${"  ".repeat(level)}- a`).join("\n"),
  "nested formulas": `$${"\\sqrt{".repeat(300)}x${"}".repeat(300)}$`,
};

// Proves one page can't keep the others from being published, and that nothing of it gets out.
it.each(Object.entries(DEEP))("leaves out a page with %s, and publishes the rest", async (_kind, body) => {
  const { everything, content } = await publish({
    "index.md": "Read [[Deep]] and [[Other]].\n\n![[Deep]]", "Other.md": "Fine.", "Deep.md": `---\ntitle: Marianas\n---\nTrench words.\n\n${body}`,
  });
  expect(content("Deep.md")).toBeUndefined();
  expect(content("index.md")).toContain('<span class="svartz-unresolved-link" role="link" aria-disabled="true">Deep</span>');
  expect(everything).toContain("Fine.");
  expect(everything).not.toMatch(/Marianas|Trench|\/deep\//);
  expect(warnings).toEqual([expect.stringMatching(/^\[svartz:nesting\] Deep\.md .*nested too deeply/)]);
});

it("leaves out a page that Roam's and ox-hugo's own steps would read first", async () => {
  const { ctx } = await publish(
    { "index.md": "Home.", "Deep.md": DEEP["quote marks"] },
    [oxHugoFlavoredMarkdown(), roamFlavoredMarkdown()],
  );
  expect(ctx.files.map(({ path }) => path)).toEqual(["index.md"]);
});

// Proves who may see a page is still decided as for any other.
it("says nothing about a deep page that is private, and still refuses properties it can't read", async () => {
  const { everything } = await publish({ "index.md": "Home.", "Secret.md": `---\nprivate: true\n---\n${DEEP["unclosed tags"]}` });
  expect(everything).not.toContain("Secret");
  expect(warnings).toEqual([]);
  await expect(publish({ "Broken.md": `---\nprivate: [\n---\n${DEEP["unclosed tags"]}` })).rejects.toThrow("Broken.md");
});

it("shows links in place of the embeds that would make a page too deep, and keeps the page", async () => {
  const [open, close] = ["<div>".repeat(60), "</div>".repeat(60)];
  const { content } = await publish({ "index.md": `${open}\n\n![[Half]]\n\n${close}\n\nHome.`, "Half.md": `${open}Half.${close}`, "Whole.md": "![[Half]]" });
  expect(content("index.md")).toContain('<p><a href="half/">half</a></p>');
  expect(content("index.md")).toContain("Home.");
  expect(content("Whole.md")).toContain('data-embed="half"');
  expect(warnings).toEqual([expect.stringMatching(/^\[svartz:nesting\] index\.md .*embeds/)]);
});

// Proves a page isn't lost for what nobody sees nested: components beside each other, and what a comment hides.
it("publishes an .svx page with many components, and a page whose comment hides deep tags", async () => {
  const { ctx } = await publish({
    "Cards.svx": "<Card />\n".repeat(110), "Embeds.svx": `![[Hidden]]\n\n${"<Card />\n".repeat(110)}`,
    "Hidden.md": `Shown.\n\n%%\n${"<div>".repeat(110)}\n%%`,
  });
  expect(ctx.files.map(({ path }) => path)).toEqual(["Cards.svx", "Embeds.svx", "Hidden.md"]);
  expect(ctx.files[1]!.content).toContain('data-embed="hidden"');
  expect(warnings).toEqual([]);
});

// Proves an ordinary page is never taken for one: this formula and list are deeper than any in a real note.
it("publishes a page with a deep formula and list", async () => {
  const fraction = (depth: number): string => (depth ? `\\frac{1}{1+${fraction(depth - 1)}}` : "x");
  const list = Array.from({ length: 12 }, (_, level) => `${"  ".repeat(level)}- a`).join("\n");
  expect((await publish({ "Real.md": `$$${fraction(10)}$$\n\n${list}` })).content("Real.md")).toContain("frac");
  expect(warnings).toEqual([]);
});

describe("an older version", () => {
  const version = async (markdown: string) => {
    const { ctx } = await publish({ "index.md": "Now." });
    return compileNoteVersion(ctx, { slug: "index", path: "index.md", href: "/" }, { path: "index.md", markdown }, { attachments: [], prefix: "../", published: () => true });
  };

  it("that is nested too deeply says so", async () => {
    await expect(version(DEEP["unclosed tags"])).rejects.toThrow(NestingError);
  });

  it("that isn't compiles", async () => {
    expect((await version("Then.")).markup).toContain("Then.");
  });
});
