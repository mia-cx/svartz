import { describe, expect, it } from "vitest";
import { getCompilerContributions, type PluginContext } from "@svartz/core";
import { toHtml } from "hast-util-to-html";
import { compile } from "mdsvex";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { PluggableList } from "unified";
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
    ["an email address starting with www", "联系 www.support@example.org，好", `联系 ${link("www.support@example.org", "mailto:www.support@example.org")}，好`],
    ["a www address with @ in its path", "www.example.org/@support，好", `${link("www.example.org/@support", "http://www.example.org/@support")}，好`],
    ["a footnote after an escaped bracket", "\\[http://a.com:90][^1]，好\n\n[^1]: 注", `[${link("http://a.com:90")}]<sup>`],
    ["curly quotes", "“http://localhost:9090”好", `“${link("http://localhost:9090")}”好`],
  ])("ends a bare URL at full-width punctuation: %s", async (_case, markdown, html) => {
    expect(await render(markdown)).toContain(`<p>${html}`);
  });

  // Proves what an author marks as a link, and a non-ASCII URL without that punctuation, keep their whole destination.
  it.each([
    ["a Markdown link", "[见 http://a.com，这里](http://b.com/你，好)", "http://b.com/%E4%BD%A0%EF%BC%8C%E5%A5%BD", "见 http://a.com，这里"],
    ["an angle-bracket link", "<http://b.com/你，好>", "http://b.com/%E4%BD%A0%EF%BC%8C%E5%A5%BD", "http://b.com/你，好"],
    ["a non-ASCII URL", "http://點看.com/维基_条目 好", "http://%E9%BB%9E%E7%9C%8B.com/%E7%BB%B4%E5%9F%BA_%E6%9D%A1%E7%9B%AE", "http://點看.com/维基_条目"],
  ])("keeps the whole destination of %s", async (_case, markdown, href, label) => {
    expect(await render(markdown)).toContain(`<a href="${href}">${label}</a>`);
  });

  // Proves the same for `.svx` notes, which mdsvex reads with a Markdown parser of its own.
  it.each([
    ["the reported note", "http://example.com:9090，然后", `${link("http://example.com:9090")}，然后`],
    ["Markdown after the punctuation", "http://a.com/x_y_z，**重要**", `${link("http://a.com/x_y_z")}，<strong>重要</strong>`],
    ["two URLs with no space between", "http://a.com、https://b.com/c。", `${link("http://a.com")}、${link("https://b.com/c")}。`],
    ["a www address in full-width parentheses", "（www.a.com）好", `（${link("www.a.com", "http://www.a.com")}）好`],
    ["ASCII punctuation before the full-width kind", "(见 http://a.com/b(c))。好", `(见 ${link("http://a.com/b(c)")})。好`],
    ["punctuation in a later word", "http://a.com/b 好，好", `${link("http://a.com/b")} 好，好`],
    ["a Markdown link", "[这里](http://b.com/你，好)", link("这里", encodeURI("http://b.com/你，好"))],
    ["an angle-bracket link", "<http://b.com/你，好>", link("http://b.com/你，好", encodeURI("http://b.com/你，好"))],
    ["Svelte after the punctuation", "http://a.com，{1 + 1}", `${link("http://a.com")}，{1 + 1}`],
  ])("reads %s in an .svx note as in any other", async (_case, markdown, html) => {
    const ctx = makeCtx();
    transformGfm().transformGfm!.run(ctx);
    const remarkPlugins = getCompilerContributions(ctx).remarkPlugins as NonNullable<Parameters<typeof compile>[1]>["remarkPlugins"];
    const { code } = (await compile(markdown, { extension: ".svx", remarkPlugins }))!;
    // mdsvex breaks long tags over lines and marks links to other sites, which doesn't matter here.
    expect(code.trim().replace(/\s+/g, " ").replace(/ rel="[^"]*" ?/g, "")).toBe(`<p>${html}</p>`);
  });

  // Proves a long paragraph parses in time that grows with its length, as remark-gfm's does: a scan or lookahead that
  // restarts at every word or URL takes many seconds here.
  it.each([
    ["prose without URLs", "here we have what the web wants\n".repeat(3_000)],
    ["many URLs", "看 http://a.com/x，和 www.b.com。\n".repeat(3_000)],
    ["an unbroken run", "http.".repeat(20_000)],
    ["an unbroken run of URLs in an open bracket", `[${"http://a.b/".repeat(3_000)}`],
  ])("parses %s about as fast as remark-gfm", (_case, markdown) => {
    const ctx = makeCtx();
    transformGfm().transformGfm!.run(ctx);
    const time = (plugins: PluggableList) => {
      const started = performance.now();
      unified().use(remarkParse).use({ plugins }).parse(markdown);
      return performance.now() - started;
    };
    const stock = time([remarkGfm]);
    expect(time(getCompilerContributions(ctx).remarkPlugins)).toBeLessThan(stock * 4 + 500);
  }, 60_000);
});
