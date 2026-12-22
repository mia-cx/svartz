import type { ProcessedFile } from "@svartz/core";
import type { Element } from "hast";
import { visit } from "unist-util-visit";
import { expect, it } from "vitest";
import { createCorePlugins } from "../src/index";
import { targetFinder } from "../src/internal/embeds";
import { compileProtectedNoteSource } from "../src/emit-artifacts";
import { renderMarkdown } from "../src/internal/render-markdown";
import { compileNoteVersion } from "../src/note-version";
import { asset, build, note, toText } from "./built-page";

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

/** Where the links on the built page of `path` lead, as `<words>: <page it is on> <the heading's words>`. */
async function destinations(files: ProcessedFile[], path: string) {
  const { ctx, elements } = await build(files);
  const pages = new Map<string, Element[]>();
  for (const file of ctx.files) if (file.extension === ".md") pages.set(`/${file.slug}/`, await elements(file.path));
  const own = `/${ctx.files.find((file) => file.path === path)!.slug}/`;
  return pages.get(own)!.flatMap((element) => {
    const { href, className } = element.properties;
    if (element.tagName !== "a" || String(className).includes("heading-anchor")) return [];
    const { pathname, hash } = new URL(String(href), `https://svartz.invalid${own}`);
    const target = pages.get(pathname)?.find(({ properties }) => hash && properties.id === decodeURIComponent(hash.slice(1)));
    return [`${toText(element)}: ${pathname} ${hash ? (target ? toText(target).trim() : "nowhere") : ""}`.trim()];
  });
}

const REPORT = [
  "## Gains", "## Costs ![[chart.svg]]", "## ![A plan](plan.svg) Crew", "## ==Marked== `x_y` & [[Dawn|the *raid*]] %%later%%", "%%\n## Hidden\n%%",
  "## Gains", "Told below.",
].join("\n\n");
const REPORT_FILES = () => [note("Report.md", REPORT), note("Dawn.md", "Won."), asset("chart.svg"), asset("plan.svg")];

// Proves every way to name a heading finds it as an embedded section does: by its source's words, its id or its own words.
it("leads a link to the heading it names, from another page and from an embedded note", async () => {
  const links = [
    "[[Report#Costs]]", "[[Report#Costs|what it *cost*]]", "[[Report#Crew]]", "[[Report#A plan Crew]]", "[[Report#Marked x_y & the raid]]", "[[Report#Gains-1|later gains]]",
    "[the costs](Report.md#Costs)", '<a href="Report.md#Costs">in HTML</a>',
  ].join("\n\n");
  const expected = [
    "Report: /report/ Costs", "what it cost: /report/ Costs", "Report: /report/ Crew", "Report: /report/ Crew", "Report: /report/ Marked x_y & the raid", "later gains: /report/ Gains",
    "the costs: /report/ Costs", "in HTML: /report/ Costs",
  ];
  expect(await destinations([...REPORT_FILES(), note("Home.md", links)], "Home.md")).toEqual(expected);
  expect(await destinations([...REPORT_FILES(), note("Home.md", "![[Links]]"), note("Links.md", links)], "Home.md")).toEqual(["Links: /links/", ...expected]);
  // A page can name itself.
  expect(await destinations([note("Report.md", `${REPORT}\n\n[[Report#Costs]]`), ...REPORT_FILES().slice(1)], "Report.md")).toContain("Report: /report/ Costs");
});

it("links a heading on the same page, by the heading's words unless it has a label", async () => {
  const files = [note("Report.md", `[[#Costs]] [[#costs-|the *costs*]] [[#Marked x_y & the raid]] [[#Nope]] [[#Nope|gone]]\n\n${REPORT}`), ...REPORT_FILES().slice(1), note("Home.md", "![[Report]]")];
  expect(await destinations(files, "Report.md")).toEqual([
    "Costs: /report/ Costs", "the costs: /report/ Costs", "Marked x_y & the raid: /report/ Marked x_y & the raid", "the raid: /dawn/",
  ]);
});

it("shows the words of a link to a heading the page doesn't have, and counts no page's link to itself", async () => {
  const { ctx, elements } = await build([note("Report.md", "[[#Nope]] [[#Nope|gone]] [[#Gains]]\n\n## Gains")]);
  const report = await elements("Report.md");
  expect(report.filter(({ properties }) => String(properties.className).includes("svartz-unresolved-link")).map(toText)).toEqual(["Nope", "gone"]);
  expect([ctx.files[0]!.links, Object.values(ctx.files[0]!.linkTargets!)]).toEqual([[], ["/report/"]]);
});

it("finds a heading beside one whose place an embedded note takes", async () => {
  const { elements } = await build([
    note("Report.md", "![[Other]] Campaign\n===\n\nOpening.\n\n## Costs ![[chart.svg]]\n\nFour ships.\n\n## Gains"), note("Other.md", "Other."),
    note("Home.md", "![[Report#Costs]]"), asset("chart.svg"),
  ]);
  const home = await elements("Home.md");
  expect(home.find(({ tagName }) => tagName === "a")!.properties.href).toBe("../report/#costs-");
  expect((await elements("Report.md")).filter(({ tagName }) => /^h\d$/.test(tagName)).map(({ properties }) => properties.id)).toEqual(["costs-", "gains"]);
  expect([toText(home[0]!).includes("Four ships."), toText(home[0]!).includes("Opening.")]).toEqual([true, false]);
});

// Proves the ids read from a note's source, which every link relies on, are the ones its page has, however a heading is written.
it.each([1, 2, 3, 4, 5, 6])("reads the ids and words the page gives its headings from the source alone (seed %i)", async (seed) => {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const PARTS = [
    "Costs", "Costs", "Gains", "1", "*raid*", "**bold**", "`a_b`", "==Marked==", "[[Dawn]]", "[[Dawn|the *raid*]]", "[[Nowhere]]", "[a link](https://e.com)", "![A plan](plan.svg)",
    "![[chart.svg]]", "![[chart.svg|Chart]]", "![[brief.zip]]", "![[brief.zip|Brief]]", "![[lost.zip]]", "![[Dawn]]", "%%note%%", "<!-- note -->", "<em>html</em>", "#tag", "&amp;", "Ümlaut", "it's", "a/b", "~~old~~", "$x$ ",
  ];
  const heading = () => {
    const words = Array.from({ length: 1 + Math.floor(random() * 4) }, () => pick(PARTS)).join(pick([" ", " ", ""]));
    return random() < 0.2 ? `${words}\n${pick(["===", "---"])}` : `${pick(["#", "##", "###"])} ${words}${pick(["", "", " ##"])}`;
  };
  const between = ["Text.", "%%\n## Hidden\n%%", "```\n## Code\n```", "> ## Quoted", "- ## Listed", "<div>\n\n## Inside\n\n</div>"];
  const files = Array.from({ length: 8 }, (_, index) => note(`Page ${index}.md`, Array.from({ length: 6 }, () => `${heading()}\n\n${pick(between)}`).join("\n\n")));
  const others = [note("Dawn.md", "Won."), asset("chart.svg"), asset("plan.svg"), asset("files/brief.zip")];
  const written = new Map(files.map(({ path, content }) => [path, content]));
  const { ctx, elements } = await build([...files, ...others]);
  const find = targetFinder(ctx);
  for (const file of ctx.files.filter(({ path }) => written.has(path))) {
    const page = (await elements(file.path)).filter(({ tagName }) => /^h\d$/.test(tagName)).map((element) => ({ id: element.properties.id || undefined, text: toText(element).trim() }));
    // Math is typeset on the page, where its text is there three times.
    const words = (text: string) => text.replace(/\s+/g, " ").replaceAll("$x$", "xxx");
    const context = written.get(file.path);
    expect(find.headings(file.slug).map(({ id, text }) => ({ id, text: words(text) })), context).toEqual(page.map(({ id, text }) => ({ id: text ? id : undefined, text: words(text) })));
    expect(file.toc!.map(({ slug }) => slug || undefined), context).toEqual(page.filter(({ text }) => text).map(({ id }) => id));
  }
});

/** The ids of the headings on the built page of `path`, its own and those of notes it embeds. */
async function headingIds(files: ProcessedFile[], path = "Report.md") {
  const { ctx, elements } = await build(files);
  const page = await elements(path);
  const embedded = new Set(page.filter(({ properties }) => String(properties.className).includes("svartz-embed") && !String(properties.className).includes("source"))
    .flatMap((embed) => { const inside: Element[] = []; visit(embed, "element", (element: Element) => void inside.push(element)); return inside; }));
  const headings = page.filter(({ tagName, properties }) => /^h\d$/.test(tagName) && properties.id !== "footnote-label");
  const ids = (own: boolean) => headings.filter((heading) => embedded.has(heading) !== own).map(({ properties }) => properties.id);
  return { own: ids(true), embedded: ids(false), all: page.flatMap(({ properties }) => (properties.id ? [properties.id] : [])), toc: ctx.files.find((file) => file.path === path)!.toc!.map(({ slug }) => slug) };
}

const OTHER = note("Other.md", "## Costs\n\nTheirs.\n\n## Crew");
// Proves nobody who writes in an embedded note can change where a link to the page's own heading leads.
it.each([
  ["above it", "![[Other]]\n\n## Costs\n\nOurs.", ["costs"], ["costs-1", "crew"]],
  ["below it", "## Costs\n\nOurs.\n\n![[Other]]", ["costs"], ["costs-1", "crew"]],
  ["twice", "![[Other]]\n\n## Costs\n\n![[Other]]\n\n## Costs", ["costs", "costs-1"], ["costs-2", "crew", "costs-3", "crew-1"]],
  ["inside another", "![[Middle]]\n\n## Costs", ["costs"], ["costs-1", "costs-2", "crew"]],
  ["by a section", "![[Other#Costs]]\n\n## Costs", ["costs"], ["costs-1"]],
  ["beside a heading that ends in a number", "![[Other]]\n\n## Costs 1\n\n## Costs", ["costs-1", "costs"], ["costs-2", "crew"]],
  ["beside ids written by hand", '![[Other]]\n\n<h2 id="costs">Costs</h2>\n\n<p id="crew">Us</p>', ["costs"], ["costs-1", "crew-1"]],
  ["that writes ids by hand", "![[Raw]]\n\n## Costs", ["costs"], ["costs-1", "own-id"]],
])("keeps the page's own heading ids whatever it embeds %s", async (_where, report, own, embedded) => {
  const files = [note("Report.md", report), OTHER, note("Middle.md", "## Costs\n\n![[Other]]"), note("Raw.md", '<h2 id="costs">Costs</h2>\n\n<h2 id="own-id">Crew</h2>')];
  const ids = await headingIds(files.map((file) => ({ ...file })));
  expect([ids.own, ids.embedded]).toEqual([own, embedded]);
  expect(ids.toc).toEqual(own.filter(() => !report.includes("<h2")));
  expect(new Set(ids.all).size).toBe(ids.all.length);
  // What it embeds could as well not be there.
  expect((await headingIds([note("Report.md", report.replace(/!\[\[.*?\]\]/g, "Text."))])).own).toEqual(own);
});

it("gives the same ids in an .svx page, a feed and an older version", async () => {
  const report = "![[Other]]\n\n## Costs\n\n![[Other]]";
  const { ctx } = await build([note("Report.md", report), { ...note("Live.svx", report), slug: "live", extension: ".svx" }, { ...OTHER }]);
  const ids = (html: string) => [...html.matchAll(/<h2[^>]*?\sid="([^"]*)"|"tag":"h2","attributes":\{"id":"([^"]*)"/g)].map(([, plain, slot]) => plain ?? slot);
  const expected = ["costs-1", "crew", "costs", "costs-2", "crew-1"];
  const [file, live] = ["Report.md", "Live.svx"].map((path) => ctx.files.find((each) => each.path === path)!);
  expect(ids(await renderMarkdown(ctx, file!.content, "https://e.com/report/"))).toEqual(expected);
  expect(ids(await compileProtectedNoteSource(ctx, { ...live!, protection: { group: "g", hidden: false } }))).toEqual(expected);
  ctx.plugins = createCorePlugins();
  const version = await compileNoteVersion(ctx, { slug: "report", path: "Report.md", href: "/report/" }, { path: "Report.md", markdown: report }, { attachments: [], prefix: "../../", published: () => true });
  expect(ids(version.markup)).toEqual(expected);
});

// Proves a link that names an id, as one copied from the page does, keeps leading there when another heading has those words.
it("leads a Markdown or HTML link that names an id to that id, and a wikilink to the words", async () => {
  const report = "## Costs ![Chart](chart.svg)\n\n## Costs Chart";
  const links = '[id](Report.md#costs-chart) <a href="Report.md#costs-chart">html</a> [[Report#Costs Chart|words]]';
  const files = () => [note("Report.md", report), note("Links.md", links), note("Home.md", "![[Links]]"), asset("chart.svg")];
  for (const path of ["Links.md", "Home.md"]) {
    const { elements } = await build(files());
    const ids = (await elements(path)).flatMap(({ properties }) => String(properties.href ?? "").split("report/#")[1] ?? []);
    expect(ids).toEqual(["costs-chart", "costs-chart", "costs-"]);
  }
});

// Proves a link leads where its own note says, however many notes embed that note, when another folder has a like path.
it("leads a link in a nested embed to the file beside its own note", async () => {
  const { elements } = await build([
    note("index.md", "![[guides/Middle]]"), note("guides/Middle.md", "[Middle](deep/map.pdf)\n\n![[deep/Inner]]"), note("deep/Inner.md", "![[Leaf]]\n\n[Inner](map.pdf)"), note("Leaf.md", "A leaf."),
    asset("deep/map.pdf"), asset("guides/deep/map.pdf"),
  ]);
  const files = (await elements("index.md")).flatMap(({ properties }) => (String(properties.href).endsWith(".pdf") ? [properties.href] : []));
  expect(files).toEqual(["guides/deep/map.pdf", "deep/map.pdf"]);
});

// Proves the address goes into the page whole: a quote doesn't end it, and `&copy` isn't read as a sign.
it("keeps quotes and ampersands in the address of a file that an embedded note links", async () => {
  const { elements } = await build([note("Home.md", "![[Inner]]"), note("Inner.md", '[[manual.pdf#search="budget"&copy|Find budget]]'), asset("manual.pdf")]);
  const link = (await elements("Home.md")).find((element) => element.tagName === "a" && toText(element) === "Find budget")!;
  expect(link.properties).toEqual({ href: '../manual.pdf#search="budget"&copy' });
});

it("links the inner one of two wikilinks when only that one is closed", async () => {
  const { elements } = await build([note("Home.md", "See [[Report [[Dawn]] and ![[Report ![[Dawn]]"), note("Report.md", "R"), note("Dawn.md", "Won.")]);
  const home = await elements("Home.md");
  expect(home.filter(({ tagName }) => tagName === "a").map(({ properties }) => properties.href)).toEqual(["../dawn/", "../dawn/"]);
  expect(toText(home[0]!)).toContain("[[Report Dawn");
});
