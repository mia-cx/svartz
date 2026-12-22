import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { readFrontmatter } from "../src/frontmatter";
import { importWiki, MappingInvalid, type ImportOptions } from "../src/index";
import { redirectTo, smallWiki, type Edit, type SmallWiki } from "./wiki";

const DEFINITION = '<title source="name"><default>{{PAGENAME}}</default></title><image source="logo"/><header>About</header>' +
  '<data source="begun"><label>Begun</label></data><data source="size"><label>Size</label></data><data source="friends"><label>Friends</label></data>' +
  '<data source="state"><label>State</label></data><data source="motto"><label>Motto</label></data><data source="site"><label>Site</label></data>';
const TEMPLATE = `<p typeof="mw:Extension/infobox" data-mw='${JSON.stringify({ name: "infobox", body: { extsrc: DEFINITION } })}'></p>`;

let boxes = 0;
/** An infobox as Parsoid leaves it. The small wiki renders wikitext as it is, so a value is given as HTML. */
const box = (parameters: Record<string, string>, template = "Team") => {
  const about = `#mwt${++boxes}`;
  const data = { parts: [{ template: { target: { wt: template, href: `./Template:${template}` }, params: Object.fromEntries(Object.entries(parameters).map(([name, wt]) => [name, { wt }])) } }] };
  return `<p typeof="mw:Extension/infobox mw:Transclusion" about="${about}" data-mw='${JSON.stringify(data).replaceAll("'", "&#39;")}'></p><aside class="portable-infobox" about="${about}"><h2 class="pi-title">T</h2></aside>`;
};
const link = (title: string, label = title) => `<a rel="mw:WikiLink" href="./${title.replaceAll(" ", "_")}">${label}</a>`;

const MAPPING = `
infoboxes:
  - template: Team
    type: team
    fields:
      logo: { field: avatar, kind: media }
      begun: { field: founded, kind: date }
      size:
        - { field: member count, kind: number }
        - { field: counted on, kind: date }
      friends: { field: allies, kind: links }
      state: { field: status, kind: choice, options: [active, on hold] }
      motto: { field: motto, kind: text }
      site: { field: url, kind: url }
`;

async function imported(options: SmallWiki, mapping = MAPPING, more: Partial<ImportOptions> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "svartz-fields-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const vault = path.join(root, "vault");
  await mkdir(vault);
  const git = (...args: string[]) => execFileSync("git", ["-C", vault, "-c", "user.name=Local", "-c", "user.email=local@example.com", ...args], { encoding: "utf8" });
  if (more.history) git("init", "-q");
  await writeFile(path.join(root, "mapping.yaml"), mapping);
  const wiki = await smallWiki({ ...options, pages: { "Template:Team": TEMPLATE, "Template:Other": TEMPLATE, ...options.pages } });
  const run = () => importWiki({ address: wiki.address, vault, mapping: path.join(root, "mapping.yaml"), accept: async () => true, ...more });
  const result = await run();
  const read = (text: string) => {
    const { "imported-from": _, ...properties } = readFrontmatter(text);
    return { properties, body: text.replace(/^---\n[\s\S]*?\n---\n\n?/, "") };
  };
  return {
    git, run,
    note: async (name: string) => read(await readFile(path.join(vault, `${name}.md`), "utf8")),
    versions: (name: string) => git("log", "--reverse", "--format=%H", "--", `${name}.md`).trim().split("\n").map((commit) => read(git("show", `${commit}:${name}.md`))),
    report: await readFile(result!.report, "utf8"),
  };
}
/** What one parameter becomes in an article that has nothing else. */
const convert = async (parameters: Record<string, string>, mapping?: string) => {
  const { note, report } = await imported({ articles: { Paris: "<p>P</p>", "La Commune": "<p>L</p>", Rance: box(parameters) }, redirects: { Lutetia: "Paris" } }, mapping);
  return { ...await note("Rance"), report };
};

describe("an infobox with a page type", () => {
  it("becomes fields and leaves the article, wherever it sat", async () => {
    const all = { logo: "x", begun: "August 18th 2025", size: "1,093 (16 November 2026)", friends: link("Paris"), state: "Active", motto: "Paint on", site: '<a rel="mw:ExtLink" href="https://team.example/">https://team.example/</a>' };
    const image = '<div class="pi-image"><img src="//files.example/thumb/a/ab/Logo.png/270px-Logo.png" width="270"></div>';
    const { note, report } = await imported({
      articles: { Paris: "<p>P</p>", First: `<p>One</p>${box(all)}<p>Two</p>`, Cell: `<table><tbody><tr><td colspan="2">${box({ state: "on HOLD" })}Text</td></tr></tbody></table>` },
      intercept: ({ path: pathname, body }) => (pathname.includes("/transform/") && body.includes("x|frameless")
        ? { body: (JSON.parse(body) as { wikitext: string }).wikitext.replace(/<div class="pi-image"([^>]*)>[\s\S]*?<\/div>/, `<div class="pi-image"$1>${image}</div>`).replaceAll("{{PAGENAME}}", "First") } : undefined),
    });
    expect(await note("First")).toEqual({
      properties: {
        type: "team", avatar: "https://files.example/a/ab/Logo.png", founded: "2025-08-18", "member count": 1093, "counted on": "2026-11-16", allies: ["[[Paris]]"],
        status: "active", motto: "Paint on", url: "https://team.example/",
      },
      body: "One\n\nTwo\n",
    });
    expect(await note("Cell")).toEqual({ properties: { type: "team", status: "on hold" }, body: '<table><tbody>\n<tr><td colspan="2"><p></p>Text</td></tr></tbody>\n</table>\n' });
    // The mapping covers this template.
    expect(report).not.toMatch(/Team|Infobox/);
  });

  it("stays in the article where a value or parameter has no field, and the report says which", async () => {
    const { properties, body, report } = await convert({ begun: "August 2025", size: "24 member teams", state: "active", colour: "red", name: "The Rance" });
    expect(properties).toEqual({ type: "team", status: "active" });
    expect(body).toBe("| The Rance | |\n| - | - |\n| **About** | |\n| Begun | August 2025 |\n| Size | 24 member teams |\n");
    expect(report).toContain("- founded: August 2025, in [[Rance]]");
    expect(report).toContain("- member count: 24 member teams, in [[Rance]]");
    expect(report).toContain("- Team: name, in [[Rance]]");
    expect(report).toContain("- Team: colour, which the wiki didn't show, in [[Rance]]");
  });

  it("is what its page says, when a template stands for two types", async () => {
    const mapping = `${MAPPING}  - template: Team\n    pages: [Lutetia]\n    type: league\n    fields:\n      size: { field: teams, kind: number }\n`;
    const { note } = await imported({ articles: { Paris: box({ size: "3" }), Rance: box({ size: "4" }) }, redirects: { Lutetia: "Paris" } }, mapping);
    expect((await note("Paris")).properties).toMatchObject({ type: "league", teams: 3 });
    expect((await note("Rance")).properties).toMatchObject({ type: "team", "member count": 4 });
  });

  it("gives an article one type, and leaves a second infobox and one without a mapping as they were", async () => {
    const { note, report } = await imported({ articles: { Rance: `${box({ size: "4" })}${box({ size: "5" })}${box({ size: "6" }, "Other")}` } });
    const { properties, body } = await note("Rance");
    expect(properties).toEqual({ type: "team", "member count": 4 });
    expect(body.match(/Size \| \d/g)).toEqual(["Size | 5", "Size | 6"]);
    expect(report).toContain("- Team: a second infobox, in [[Rance]]");
    expect(report).toContain("- Other, in [[Rance]]");
  });
});

describe("values", () => {
  it.each([
    ["2025-08-18", "2025-08-18"], ["18 August 2025", "2025-08-18"], ["9 December, 2025", "2025-12-09"], ["October 30th, 2025", "2025-10-30"], ["August 14 2025", "2025-08-14"],
    ["21/8/2025", "2025-08-21"], ["8.21.2025", "2025-08-21"], ["as of the 16th of november 2026", "2026-11-16"], ["Sept. 1st 2026", "2026-09-01"],
  ])("read the date %s", async (written, date) => {
    expect(await convert({ begun: written })).toMatchObject({ properties: { founded: date }, body: "" });
  });

  it.each(["August 2025", "27.198.214", "12/08/2025", "31 February 2025", "June 13th 2026 as a club", "1 May 2025<br>2 May 2025", "Aug 5 2025 or Aug 6 2025"])("leave the date %s in the article", async (written) => {
    const { properties, body, report } = await convert({ begun: written });
    expect(properties).toEqual({ type: "team" });
    expect(body).toContain("| Begun | ");
    expect(report).toContain("- founded: ");
  });

  it.each([["day/month/year", "2025-08-12"], ["month/day/year", "2025-12-08"]])("read 12/08/2025 as %s when the mapping says so", async (written, date) => {
    const mapping = MAPPING.replace("kind: date }\n      size", `kind: date, written: ${written} }\n      size`);
    expect(await convert({ begun: "12/08/2025" }, mapping)).toMatchObject({ properties: { founded: date }, body: "" });
  });

  it.each([["1 093", 1093], ["12,500,000", 12_500_000], ["-3.5", -3.5]])("read the number %s", async (written, number) => {
    expect(await convert({ size: written })).toMatchObject({ properties: { "member count": number }, body: "" });
  });

  it.each(["1.093", "about 20", "500 (Discord), 1000 (game)", "5<sup typeof='mw:Extension/ref' class='mw-ref reference'><a href='#cite_note-1'>[1]</a></sup>"])("leave the number %s in the article", async (written) => {
    const { properties, body } = await convert({ size: written });
    expect(properties).toEqual({ type: "team" });
    expect(body).toContain("| Size | ");
  });

  it("keep what stands beside a value that was read", async () => {
    const { properties, body, report } = await convert({ begun: "21 April 2026 (as Rance Club)", size: "16 (November 2026)" });
    expect(properties).toEqual({ type: "team", founded: "2026-04-21", "member count": 16 });
    expect(body).toContain("| Begun | 21 April 2026 (as Rance Club) |\n| Size | 16 (November 2026) |");
    expect(report).toContain("- founded: 21 April 2026 (as Rance Club)");
    expect(report).toContain("- counted on: 16 (November 2026)");
  });

  it("become links where they name an article, by any of its names", async () => {
    expect(await convert({ friends: `${link("Lutetia", "the city")}, la commune` })).toMatchObject({ properties: { allies: ["[[Paris]]", "[[La Commune]]"] }, body: "" });
    const { properties, body, report } = await convert({ friends: `<ul><li>${link("Paris")}</li><li>${link("Nobody")}</li></ul>${link("La Commune")} etc., Rance` });
    expect(properties).toEqual({ type: "team", allies: ["[[Paris]]", "[[La Commune]]"] });
    expect(body).toContain("| Friends | [[Paris]]");
    // An article isn't its own friend.
    expect(report).toContain("- allies: Nobody, etc., Rance, in [[Rance]]");
  });

  it("keep links in text, and an address that text can't hold stays in the article", async () => {
    expect(await convert({ motto: `<i>For ${link("Paris", "the city")}</i>` })).toMatchObject({ properties: { motto: "For [[Paris|the city]]" }, body: "" });
    const { properties, body } = await convert({ motto: '<a rel="mw:ExtLink" href="https://one.example/">OneShot</a>' });
    expect(properties).toEqual({ type: "team", motto: "OneShot" });
    expect(body).toContain("| Motto | [OneShot](https://one.example/) |");
  });

  it("take the first of two parameters for the same field", async () => {
    const { properties, report } = await convert({ size: "4", crew: "5" }, `${MAPPING}      crew: { field: member count, kind: number }\n`);
    expect(properties).toEqual({ type: "team", "member count": 4 });
    expect(report).toContain("- member count: 5, in [[Rance]]");
  });

  it("aren't mistaken for JavaScript's own names", async () => {
    const { properties, report } = await convert({ constructor: "Ada", size: "4" }, MAPPING.replace("field: member count", "field: valueOf"));
    expect(properties).toEqual({ type: "team", valueOf: 4 });
    expect(report).toContain("- Team: constructor, which the wiki didn't show");
  });

  it("come from a parameter the wiki doesn't show, too", async () => {
    expect(await convert({ crew: "5" }, `${MAPPING}      crew: { field: member count, kind: number }\n`)).toMatchObject({ properties: { "member count": 5 }, body: "" });
  });
});

describe("the history", () => {
  const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}T10:00:00Z`;
  const edit = (id: number, title: string, n: number, html: string, more: Partial<Edit> = {}): Edit => ({ id, title, at: day(n), html, ...more });

  it("gives each version the fields its infobox had then, under any name its template had", async () => {
    const { versions, run } = await imported({
      redirects: { "Template:Squad": "Template:Team" },
      edits: [
        edit(2, "Paris", 1, "<p>P</p>"), edit(1, "Rance", 1, "<p>Start</p>"), edit(1, "Rance", 2, `${box({ size: "3" }, "Squad")}<p>Start</p>`),
        edit(1, "Rance", 3, `${box({ size: "4", friends: link("Paris") })}<p>Start</p>`), edit(3, "Bray", 5, redirectTo("Rance")), edit(1, "Rance", 6, "<p>End</p>"),
      ],
    }, MAPPING, { history: true });
    expect(versions("Rance").map(({ properties, body }) => [properties, body])).toEqual([
      [{}, "Start\n"], [{ type: "team", "member count": 3 }, "Start\n"], [{ type: "team", "member count": 4, allies: ["[[Paris]]"] }, "Start\n"],
      // Another edit writes to the note, and its fields stay.
      [{ type: "team", "member count": 4, allies: ["[[Paris]]"], aliases: ["Bray"] }, "Start\n"], [{ aliases: ["Bray"] }, "End\n"],
    ]);
    expect(await run()).toMatchObject({ existing: 2, changedHere: 0, edits: { imported: 0 } });
  });

  it("names an article once for what several of its edits have", async () => {
    const { report } = await imported({ edits: [1, 2, 3].map((n) => edit(1, "Rance", n, `${box({ colour: "red" })}<p>${n}</p>`)) }, MAPPING, { history: true });
    expect(report).toContain("- Team: colour, which the wiki didn't show, in [[Rance]]\n");
  });

  it("puts nothing private in a field", async () => {
    const held = `${link("Secret case", "it")}, ${link("Paris")}`;
    const parameters = {
      friends: held, motto: `By 203.0.113.7 at https://small.example/wiki/Secret_case and File:Proof.png`, site: '<a rel="mw:ExtLink" href="https://small.example/index.php?title=Secret_case">https://small.example/index.php?title=Secret_case</a>',
    };
    const { note, git, report } = await imported({
      files: ["Proof.png"], edits: [edit(1, "Secret case", 1, "<p>S</p>"), edit(2, "Paris", 1, "<p>P</p>", { user: "203.0.113.7", anon: true }), edit(3, "Rance", 2, box(parameters))],
    }, `${MAPPING}hold: [Secret case, File:Proof.png]\n`, { history: true });
    expect((await note("Rance")).properties).toEqual({ type: "team", allies: ["[[Paris]]"], motto: expect.stringMatching(/^By Anonymous at address left out and File:held file$/) });
    expect((await note("Rance")).body).toMatch(/\| Friends \| it, \[\[Paris\]\] \|/);
    expect(git("log", "--all", "-p", "--format=%an %s")).not.toMatch(/203\.0|secret|proof/i);
    expect(report).toContain("- Secret case, linked from [[Rance]]");
  });
});

describe("the mapping file", () => {
  it.each([
    ["infoboxes: { Team: team }", "infoboxes"], ["infoboxes: [{ type: team, fields: {} }]", "template"], ["infoboxes: [{ template: Team, fields: { a: { field: b, kind: text } } }]", "type"],
    ["infoboxes: [{ template: Team, type: team, feilds: {} }]", "feilds"], ["infoboxes: [{ template: Nothing, type: team, fields: {} }]", "Nothing"],
    ["infoboxes: [{ template: Team, pages: [Nowhere], type: team, fields: {} }]", "Nowhere"], ["infoboxes: [{ template: Team, type: team, fields: { a: b } }]", "a"],
    ["infoboxes: [{ template: Team, type: team, fields: { a: { field: b, kind: place } } }]", "place"], ["infoboxes: [{ template: Team, type: team, fields: { a: { field: b, kind: choice } } }]", "options"],
    ["infoboxes: [{ template: Team, type: team, fields: { a: { field: b, kind: date, written: backwards } } }]", "backwards"], ["infoboxes: [{ template: Team, type: team, fields: { a: { field: tags, kind: text } } }]", "tags"],
  ])("stops the import before it writes anything at %s", async (mapping, about) => {
    const problem = await imported({ articles: { Rance: "<p>R</p>" } }, mapping).then(() => undefined, (error: unknown) => error);
    expect(problem).toBeInstanceOf(MappingInvalid);
    expect((problem as MappingInvalid).message).toContain(about);
  });
});
