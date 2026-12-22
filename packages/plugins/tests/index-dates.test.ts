import { expect, it, vi } from "vitest";
import type { DateSource, PluginContext, ResolvedConfig } from "@svartz/core";
import { indexContent } from "../src/index-content";
import { transformLatex } from "../src/transform-latex";

function context(dateSources: DateSource[]): PluginContext {
  return {
    config: {
      id: "notes",
      mountPath: "",
      frontmatter: {
        titleField: "title", tagsField: "tags", aliasesField: "aliases",
        descriptionField: "description", createdAtField: "created_at",
        updatedAtField: "updated_at", publishedField: "published_at",
      },
      discovery: { dateSources },
      theme: { base: "minimal" },
    } as ResolvedConfig,
    files: [{
      path: "note.md", slug: "note", extension: ".md", content: "# Note",
      frontmatter: {
        title: "Note", created_at: "2020-01-01T00:00:00Z", updated_at: "2020-02-01T00:00:00Z",
        published_at: "2030-01-01T00:00:00Z",
      },
      gitCreatedAt: new Date("2021-01-01"), gitModifiedAt: new Date("2022-01-01"),
      createdAt: new Date("2023-01-01"), modifiedAt: new Date("2024-01-01"),
    }],
    meta: new Map(),
  } as unknown as PluginContext;
}

it("uses configured date precedence and keeps published_at independent", () => {
  const ctx = context(["git", "frontmatter", "filesystem"]);

  indexContent().indexContent!.run(ctx);
  expect(ctx.index?.entries[0]?.createdAt.toISOString()).toBe("2021-01-01T00:00:00.000Z");
  expect(ctx.index?.entries[0]?.modifiedAt.toISOString()).toBe("2022-01-01T00:00:00.000Z");
  expect(ctx.index?.entries[0]?.publishedAt?.toISOString()).toBe("2030-01-01T00:00:00.000Z");

  const frontmatterFirst = context(["frontmatter", "filesystem"]);
  indexContent().indexContent!.run(frontmatterFirst);
  expect(frontmatterFirst.index?.entries[0]?.createdAt.toISOString()).toBe("2020-01-01T00:00:00.000Z");
  expect(frontmatterFirst.index?.entries[0]?.modifiedAt.toISOString()).toBe("2020-02-01T00:00:00.000Z");
});

it("dates a published note by what `published_at` seems to say, though it would release no draft", () => {
  const ctx = context();
  Object.assign(ctx.files[0]!.frontmatter!, { published_at: "Wed, 01 Apr 2026 10:00:00 GMT" });
  indexContent().indexContent!.run(ctx);
  expect(ctx.index?.entries[0]?.publishedAt?.toISOString()).toBe("2026-04-01T10:00:00.000Z");
});

it("reads a publication date the vault's own way before any other", () => {
  const ctx = context();
  Object.assign(ctx.config.frontmatter, { dateFormat: "YYYY-DD-MM" });
  Object.assign(ctx.files[0]!.frontmatter!, { published_at: "2026-03-04" });
  indexContent().indexContent!.run(ctx);
  expect(ctx.index?.entries[0]?.publishedAt?.toISOString()).toBe("2026-04-03T00:00:00.000Z");
});

it("indexes the custom publication date when published_at is blank", () => {
  const ctx = context(["frontmatter"]);
  Object.assign(ctx.config.frontmatter, { publishedField: "go_live" });
  Object.assign(ctx.files[0]!.frontmatter!, { published_at: "", go_live: "2031-03-04T00:00:00Z" });
  indexContent().indexContent!.run(ctx);
  expect(ctx.index?.entries[0]?.publishedAt?.toISOString()).toBe("2031-03-04T00:00:00.000Z");
});

// Proves an impossible date never dates a note, whichever way YAML allows it to be written, and that the build says
// where it is without quoting it: build logs may be public.
it.each(["2026-02-30", "2026-2-30 10:00:00"])("passes over the impossible date %s, and names the note and the field", (date) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const ctx = context(["frontmatter", "git"]);
  Object.assign(ctx.files[0]!.frontmatter!, { created_at: date, published_at: date, released: date });
  indexContent().indexContent!.run(ctx);
  const warnings = warn.mock.calls.map(([message]) => message);
  warn.mockRestore();

  expect(ctx.index?.entries[0]?.createdAt.toISOString()).toBe("2021-01-01T00:00:00.000Z");
  expect(ctx.index?.entries[0]?.publishedAt).toBeUndefined();
  expect(warnings).toEqual(["created_at", "published_at"].map((field) =>
    `[svartz:index] note.md: field "${field}" names a day the calendar doesn't have, so it gives the note no date`));
});

it("indexes math source without KaTeX markup", () => {
  const ctx = context(["frontmatter"]);
  ctx.files[0]!.content = "Equation $x + y$ and prose.";
  transformLatex().transformLatex!.run(ctx);
  expect(ctx.files[0]!.content).toBe("Equation $x + y$ and prose.");
  indexContent().indexContent!.run(ctx);
  expect(ctx.index?.entries[0]?.content).not.toContain("katex");
  expect(ctx.index?.entries[0]?.content).toContain("x + y");
});
