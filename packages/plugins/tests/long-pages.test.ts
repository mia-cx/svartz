import { expect, it, vi } from "vitest";
import { agentMarkdown } from "../src/internal/agent-markdown";
import { renderPreview } from "../src/preview";
import { extractFrontmatter } from "../src/internal/parse";
import { build, note } from "./built-page";

/** How often a page was parsed. */
const parser = vi.hoisted(() => ({ runs: 0 }));

// The Markdown library takes most of the time and grows in ways of its own. This stand-in gives our steps the whole
// page as text and as HTML instead, which is all that their patterns read.
vi.mock("remark-parse", () => ({
  default(this: { parser: (text: string) => unknown }) {
    this.parser = (text) => {
      parser.runs++;
      const position = { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: text.length + 1, offset: text.length } };
      return { type: "root", position, children: [{ type: "paragraph", position, children: [{ type: "text", value: text, position }] }, { type: "html", value: text, position }] };
    };
  },
}));

const NO_LINKS = { note: () => undefined, label: () => "", asset: () => undefined } as never;
const PREVIEW = { notes: [], linkResolution: "shallowest", path: "Long.md", base: "", mountPath: "", attachments: [] } as const;

/** Builds a page with `text`, embeds it, copies it for agents and previews it. */
async function publish(text: string): Promise<void> {
  const { ctx, elements } = await build([note("Long.md", text), note("Host.md", "![[Long]]")]);
  await elements("Host.md");
  agentMarkdown(ctx.files[0]!, text, { title: "Long", properties: {} } as never, NO_LINKS);
  await renderPreview(text, PREVIEW);
}

/** How many times as long `run` takes for a page of 128 KB as for one of 64. */
async function growth(page: (length: number) => string, run: (text: string) => unknown): Promise<number> {
  const time = async (text: string) => {
    const start = performance.now();
    await run(text);
    return performance.now() - start;
  };
  await run(page(1024));
  const short = await time(page(64 * 1024));
  return (await time(page(128 * 1024))) / short;
}

// A machine that is busy with something else can double one time, so a page gets another chance.
const RETRY = { retry: 2 };

// Proves a page twice as long takes about twice the time to publish, not four times, whatever it leaves open.
it.each(["[[", "![[", "](", "[](", "`", "<a href=", '<a href="', "<a ", "[^", "%%", "==", "$", "<!--", "{{", "<%", "&lt;"])("publishes a long page of %s in time with its length", RETRY, async (mark) => {
  expect(await growth((length) => mark.repeat(length / mark.length), publish)).toBeLessThan(3);
});

it("reads blank lines under a fence that nothing closes in time with their number", RETRY, async () => {
  expect(await growth((length) => `---${"\n".repeat(length)}`, (text) => expect(() => extractFrontmatter(text)).toThrow("Unterminated"))).toBeLessThan(3);
});

// Proves an article with many links isn't parsed again for each of them.
it("parses a page as often with many links as with a few", async () => {
  const runs = async (links: number) => {
    parser.runs = 0;
    await publish(Array.from({ length: links }, (_, index) => `[[Page ${index}]]`).join(" "));
    return parser.runs;
  };
  expect(await runs(100)).toBe(await runs(10));
});
