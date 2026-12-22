import type { Element } from "hast";
import { expect, it } from "vitest";
import { createCorePlugins } from "../src/index";
import { renderMarkdown } from "../src/internal/render-markdown";
import { compileNoteVersion } from "../src/note-version";
import { build, note, toText } from "./built-page";

/** Each mark on a page with the footnote it leads to, as `[2] Theirs.`, and the footnotes in the order they're listed. */
function footnotes(page: Element[]) {
  const byId = new Map(page.flatMap((element) => (element.properties.id ? [[`#${element.properties.id}`, element] as const] : [])));
  expect(byId.size).toBe(page.filter(({ properties }) => properties.id).length);
  const text = (element: Element) => toText(element).replace(/\s*↩\d*/g, "").trim();
  const marks = page.filter(({ properties }) => properties.dataFootnoteRef !== undefined);
  const backs = page.filter(({ properties }) => properties.dataFootnoteBackref !== undefined);
  // Every way back leads to a mark, and names the number that the mark shows.
  expect(backs.map(({ properties }) => /\d+/.exec(String(properties.ariaLabel))![0]).sort())
    .toEqual(backs.map(({ properties }) => toText(byId.get(String(properties.href))!)).sort());
  return {
    marks: marks.map((mark) => `[${toText(mark)}] ${text(byId.get(String(mark.properties.href))!)}`),
    listed: page.filter(({ tagName, properties }) => tagName === "li" && String(properties.id).startsWith("user-content-fn-")).map(text),
    own: marks.map(({ properties }) => String(properties.href)).filter((href) => !href.includes("embed-")),
  };
}

const OTHER = "Theirs[^1] and more.[^more]\n\n[^1]: Their source.\n[^more]: Their second.";
const NOTES = [
  note("Other.md", OTHER),
  note("Middle.md", "Between.[^1]\n\n![[Other]]\n\n[^1]: Middle source."),
  note("Parts.md", "# Parts\n\n## Costs\n\nIt cost.[^a] See [the list][list].\n\n## Gains\n\nNone.[^b]\n\n[^a]: As told.[^c]\n[^b]: Unrelated. #unrelated\n[^c]: By hand.\n\n[list]: https://example.com/list"),
  note("Loose.md", "Nobody wrote it down.[^1]"),
];
const page = async (report: string) => {
  const { ctx, elements } = await build([note("Report.md", report), ...NOTES.map((file) => ({ ...file }))]);
  return { file: ctx.files.find(({ path }) => path === "Report.md")!, ...footnotes(await elements("Report.md")) };
};

// Proves a reader who follows a mark gets the footnote its author wrote, on a page that shows several notes.
it.each([
  ["above the page's own", "![[Other]]\n\nOurs.[^1]\n\n[^1]: Our source.", ["[2] Their source.", "[3] Their second.", "[1] Our source."]],
  ["between the page's own", "One.[^1]\n\n![[Other]]\n\nTwo.[^2] One.[^1]\n\n[^1]: Our source.\n[^2]: Our second.",
    ["[1] Our source.", "[3] Their source.", "[4] Their second.", "[2] Our second.", "[1] Our source."]],
  ["twice", "![[Other]]\n\n![[Other]]", ["[1] Their source.", "[2] Their second.", "[3] Their source.", "[4] Their second."]],
  ["inside another", "![[Middle]]\n\nOurs.[^1]\n\n[^1]: Our source.", ["[2] Middle source.", "[3] Their source.", "[4] Their second.", "[1] Our source."]],
  ["that the page's names could be taken for", "Ours.[^embed-1:1]\n\n![[Other]]\n\n[^embed-1:1]: Our source.", ["[1] Our source.", "[2] Their source.", "[3] Their second."]],
  ["by a section, with the footnotes from the note's end", "![[Parts#Costs]]\n\nOurs.[^a]\n\n[^a]: Our source.", ["[2] As told.3", "[1] Our source.", "[3] By hand."]],
  ["without a footnote for its mark", "![[Loose]]\n\nOurs.[^1]\n\n[^1]: Our source.", ["[1] Our source."]],
])("keeps the footnotes apart of a note embedded %s", async (_how, report, marks) => {
  const shown = await page(report);
  expect(shown.marks).toEqual(marks);
  // What it embeds could as well not be there.
  const alone = await page(report.replace(/!\[\[.*?\]\]/g, "Text."));
  expect(shown.listed.slice(0, alone.listed.length)).toEqual(alone.listed);
  expect(shown.own).toEqual(alone.own);
});

it("brings only what an embedded section uses from the rest of its note", async () => {
  const { file } = await page("![[Parts#Costs]]");
  expect(file.content).toContain("https://example.com/list");
  expect(file.content).not.toContain("Unrelated");
  expect(file.inlineTags).toEqual([]);
});

it("keeps an embedded note's named links apart from the page's", async () => {
  const { elements } = await build([note("Report.md", "[Ours][doc]\n\n![[Other]]\n\n[doc]: https://example.com/ours"), note("Other.md", "[Theirs][doc]\n\n[doc]: https://example.com/theirs")]);
  expect((await elements("Report.md")).filter(({ properties }) => String(properties.href).startsWith("https")).map((link) => [toText(link), link.properties.href]))
    .toEqual([["Ours", "https://example.com/ours"], ["Theirs", "https://example.com/theirs"]]);
});

it("numbers and names footnotes alike in a feed and an older version", async () => {
  const report = "![[Other]]\n\nOurs.[^1]\n\n[^1]: Our source.";
  const { ctx } = await build([note("Report.md", report), note("Other.md", OTHER)]);
  /** Each mark's number, and the id it leads to. */
  const marks = (html: string) => [...html.matchAll(/(?:<a href="|"attributes":\{"href":")[^"#]*#([^"]*)"[^>]*?data-footnote-ref[^>]*>(\d+)</g)].map(([, id, number]) => `${number} ${id}`);
  const built = marks(await renderMarkdown(ctx, ctx.files[0]!.content));
  expect(built.map((mark) => mark[0])).toEqual(["2", "3", "1"]);
  expect(marks(await renderMarkdown(ctx, ctx.files[0]!.content, "https://e.com/report/"))).toEqual(built);
  ctx.plugins = createCorePlugins();
  const version = await compileNoteVersion(ctx, { slug: "report", path: "Report.md", href: "/report/" }, { path: "Report.md", markdown: report }, { attachments: [], prefix: "../../", published: () => true });
  expect(marks(version.markup)).toEqual(built);
});

// Proves an embedded section tells nobody what its note keeps in a comment.
it("never brings a footnote or an address from a comment", async () => {
  const hidden = ["%%\n[^a]: Our secret.\n\n[doc]: https://example.com/secret\n%%", "<!--\n[^a]: Our secret.\n\n[doc]: https://example.com/secret\n-->"];
  for (const comment of hidden) {
    const { ctx, elements } = await build([note("Report.md", "![[Other#Costs]]"), note("Other.md", `## Costs\n\nIt cost.[^a] See [the list][doc].\n\n## Later\n\n${comment}\n\n[doc]: https://example.com/public`)]);
    expect(ctx.files[0]!.content).not.toContain("secret");
    expect((await elements("Report.md")).flatMap(({ properties }) => properties.href ?? [])).toContain("https://example.com/public");
  }
});

// Proves a mark in an HTML table, as the wiki importer writes a table with merged cells, leads to its own note's footnote.
it("leads the marks in an embedded HTML table to that note's footnotes, under their numbers", async () => {
  const table = '<table><tbody>\n<tr><td>9<sup><a href="#user-content-fn-1">[1]</a></sup></td></tr></tbody>\n</table>\n\nNotes: [^1]\n\n[^1]: Why';
  const { elements } = await build([note("Report.md", `![[Middle]]\n\n![[Other]]\n\n${table.replace("Why", "Ours")}`), note("Middle.md", "![[Other]]"), note("Other.md", table)]);
  const page = await elements("Report.md");
  const marks = page.filter(({ tagName, children }) => tagName === "a" && /^\[\d+\]$/.test(toText({ type: "element", tagName, properties: {}, children })));
  const text = (href: unknown) => toText(page.find(({ properties }) => `#${properties.id}` === href)!).trim();
  expect(marks.map((mark) => `${toText(mark)} ${text(mark.properties.href)}`)).toEqual(["[2] Why ↩", "[3] Why ↩", "[1] Ours ↩"]);
});

// Proves a mark that belongs to no footnote on the page, as text copied from GitHub has, stays as it was written.
it("leaves a copied mark alone on a page with embedded footnotes", async () => {
  const copied = 'Copied.<sup><a href="#user-content-fn-9" id="copied" data-footnote-ref>9</a></sup>';
  const { elements } = await build([note("Report.md", `${copied}\n\n![[Other]]`), note("Other.md", OTHER)]);
  expect(toText((await elements("Report.md")).find(({ properties }) => properties.id === "copied")!)).toBe("9");
});

// Proves one odd address in a note doesn't stop the site: only our own step links it, so it has no place in the source.
it("shows a section of a note with a bare address in full-width brackets", async () => {
  const { elements } = await build([note("Report.md", "![[Other#Costs]]"), note("Other.md", "## Costs\n\nIt cost（www.a.com）much.[^1]\n\n## Later\n\n（www.b.com）\n\n[^1]: See（www.c.com）.")]);
  expect(footnotes(await elements("Report.md")).marks).toEqual(["[1] See（www.c.com）."]);
});

it("numbers a mark in an embedded HTML table by a name with an accent", async () => {
  const table = '<table><tbody>\n<tr><td>9<sup><a href="#user-content-fn-café">[1]</a></sup></td></tr></tbody>\n</table>\n\nNotes: [^café]\n\n[^café]: Why';
  const { elements } = await build([note("Report.md", "Ours.[^1]\n\n![[Other]]\n\n[^1]: Our source."), note("Other.md", table)]);
  expect((await elements("Report.md")).filter(({ tagName }) => tagName === "a").map(toText)).toContain("[2]");
});
