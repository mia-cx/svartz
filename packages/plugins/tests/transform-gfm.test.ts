import { describe, expect, it } from "vitest";
import { getCompilerContributions, type PluginContext } from "@svartz/core";
import { toHtml } from "hast-util-to-html";
import { markdownProcessor } from "../src/internal/markdown-processor";
import { transformGfm } from "../src/transform-gfm";

function makeCtx(): PluginContext {
  return {
    config: {
      version: "0.0.1",
      id: "test",
      path: "/vault",
      outDir: "/out",
      include: [],
      exclude: [],
      linkResolution: "closest",
      theme: { base: "default" },
      frontmatter: {
        titleField: "title",
        descriptionField: "description",
        tagsField: "tags",
        aliasesField: "aliases",
        createdAtField: "created_at",
        updatedAtField: "updated_at",
        publishedField: "published",
      },
      target: { type: "static" },
      plugins: [],
    },
    files: [],
    artifacts: new Map(),
    meta: new Map(),
  } as PluginContext;
}

/** The paragraph `markdown` compiles to with the plugin's own contributions. */
async function render(markdown: string): Promise<string> {
  const ctx = makeCtx();
  transformGfm().transformGfm!.run(ctx);
  const processor = markdownProcessor(getCompilerContributions(ctx).remarkPlugins);
  return toHtml(await processor.run(processor.parse(markdown)), { characterReferences: { useNamedReferences: true } });
}

const link = (url: string, href = url) => `<a href="${href}">${url}</a>`;

describe("transformGfm", () => {
  // Proves a bare URL in Chinese or Japanese prose links to the URL alone, and the prose after it renders as prose.
  it.each([
    ["the reported note", "（http://localhost:9090），然后", `（${link("http://localhost:9090")}），然后`],
    ["Markdown after the punctuation", "http://a.com/x_y_z，**重要**", `${link("http://a.com/x_y_z")}，<strong>重要</strong>`],
    ["emphasis closing before the punctuation", "**http://a.com**，好", `<strong>${link("http://a.com")}</strong>，好`],
    ["ASCII punctuation before the full-width kind", "(见 http://a.com/b(c))。好", `(见 ${link("http://a.com/b(c)")})。好`],
    ["two URLs with no space between", "http://a.com、https://b.com/c。", `${link("http://a.com")}、${link("https://b.com/c")}。`],
    ["a www address in full-width parentheses", "（www.a.com）好", `（${link("www.a.com", "http://www.a.com")}）好`],
    ["brackets that make no link", "[见 http://a.com:90，好]", `[见 ${link("http://a.com:90")}，好]`],
    ["curly quotes", "“http://localhost:9090”好", `“${link("http://localhost:9090")}”好`],
  ])("ends a bare URL at full-width punctuation: %s", async (_case, markdown, html) => {
    expect(await render(markdown)).toBe(`<p>${html}</p>`);
  });

  // Proves what an author marks as a link, and a non-ASCII URL without that punctuation, keep their whole destination.
  it.each([
    ["a Markdown link", "[见 http://a.com，这里](http://b.com/你，好)", "http://b.com/%E4%BD%A0%EF%BC%8C%E5%A5%BD", "见 http://a.com，这里"],
    ["an angle-bracket link", "<http://b.com/你，好>", "http://b.com/%E4%BD%A0%EF%BC%8C%E5%A5%BD", "http://b.com/你，好"],
    ["a non-ASCII URL", "http://點看.com/维基_条目 好", "http://%E9%BB%9E%E7%9C%8B.com/%E7%BB%B4%E5%9F%BA_%E6%9D%A1%E7%9B%AE", "http://點看.com/维基_条目"],
  ])("keeps the whole destination of %s", async (_case, markdown, href, label) => {
    expect(await render(markdown)).toContain(`<a href="${href}">${label}</a>`);
  });
});
