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
    expect(report).toContain("- Team: colour, which the wiki didn't show: red, in [[Rance]]");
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
    expect(await convert({ friends: `${link("Lutetia", "the city")}, la commune` })).toMatchObject({ properties: { allies: ["[[Paris|the city]]", "[[La Commune]]"] }, body: "" });
    const { properties, body, report } = await convert({ friends: `<ul><li>${link("Paris")}</li></ul>${link("La Commune")}, Rance` });
    expect(properties).toEqual({ type: "team", allies: ["[[Paris]]", "[[La Commune]]"] });
    expect(body).toContain("| Friends | [[Paris]]");
    // An article isn't its own friend.
    expect(report).toContain("- allies: Rance, in [[Rance]]");
  });

  it("become links to articles nobody wrote yet, as the wiki names them", async () => {
    const written = `${link("Red Place", "the reds")} ${link("last line of art")}, Ymir, Dr. Kranz, mikey_rat, Chicago Fire FC, 東京都, Savoie., Paris etc.`;
    expect(await convert({ friends: written })).toMatchObject({
      properties: { allies: ["[[Red Place|the reds]]", "[[Last line of art]]", "[[Ymir]]", "[[Dr. Kranz]]", "[[mikey_rat]]", "[[Chicago Fire FC]]", "[[東京都]]", "[[Savoie]]", "[[Paris]]"] }, body: "",
    });
  });

  it.each([
    "other French cities", "the city of Troyes", "Giant Logo And Many More Defended Places", "Kings (diplomatic only)", "USA and Australia", "Córdoba#17", "Who?", "By 203.0.113.7", "File:Map.png",
  ])("leave %s in the article, which is no name", async (written) => {
    const { properties, body, report } = await convert({ friends: `Ymir, ${written}` });
    expect(properties).toEqual({ type: "team", allies: ["[[Ymir]]"] });
    expect(body).toContain("| Friends | Ymir, ");
    expect(report).toContain("- allies: ");
  });

  it.each([
    [`<a rel="mw:WikiLink" href="./Lyon">Paris</a>`, ["[[Lyon|Paris]]"]], ['<a class="new" href="./User:Paris?action=edit&amp;redlink=1">Paris</a>', undefined], ['<a rel="mw:ExtLink" href="https://chat.example/">Paris</a>', undefined],
  ])("don't link an article that only the label of %s names", async (written, allies) => {
    expect((await convert({ friends: written })).properties).toEqual({ type: "team", ...(allies && { allies }) });
  });

  it("may link to a section of the article itself", async () => {
    const { note } = await imported({ articles: { Rance: `${box({ motto: '<a href="./Rance#Past">Then</a>', size: "4" })}<h2 id="Past">Past</h2><p>P</p>` } });
    expect(await note("Rance")).toMatchObject({ properties: { motto: "Then", "member count": 4 } });
  });

  it("keep the address of a link without a label", async () => {
    const numbered = '<a rel="mw:ExtLink" class="external autonumber" href="https://team.example/"></a>';
    expect(await convert({ site: numbered })).toMatchObject({ properties: { url: "https://team.example/" }, body: "" });
    expect((await convert({ motto: numbered })).body).toContain("https://team.example/");
  });

  it("stay where the infobox shows a parameter a second time, in other words", async () => {
    const twice = DEFINITION.replace('<data source="size">', '<data source="size"><label>Rank</label><format>{{{size}}} (est.)</format></data><data source="size">');
    const { note } = await imported({ articles: { Rance: box({ size: "4" }) }, pages: { "Template:Team": TEMPLATE.replace(JSON.stringify(DEFINITION).slice(1, -1), JSON.stringify(twice).slice(1, -1)) } });
    const { properties, body } = await note("Rance");
    expect(properties).toEqual({ type: "team", "member count": 4 });
    expect(body).toContain("| Rank | 4 (est.) |");
    expect(body).not.toContain("| Size |");
  });

  it.each([["and", " and "], ["&", " &amp; "], ["et", " et "], ["y", ", y "], ["und", " und "]])("take %s between two links for no name", async (_word, between) => {
    expect(await convert({ friends: `${link("Paris")}${between}${link("La Commune")}` })).toMatchObject({ properties: { allies: ["[[Paris]]", "[[La Commune]]"] }, body: "" });
  });

  it("take a name for one between commas, though it's also a word for and", async () => {
    expect(await convert({ friends: `${link("Paris")}, Y, ${link("La Commune")}` })).toMatchObject({ properties: { allies: ["[[Paris]]", "[[Y]]", "[[La Commune]]"] }, body: "" });
    // No name is all small letters, so this one stays for a person to look at.
    expect((await convert({ friends: `${link("Paris")}, and, ${link("La Commune")}` })).body).toContain("| Friends | [[Paris]], and, [[La Commune]] |");
  });

  it("keep both of two links with nothing between them", async () => {
    expect(await convert({ motto: `${link("Paris")}${link("La Commune")} forever` })).toMatchObject({ properties: { motto: "[[Paris]][[La Commune]] forever" }, body: "" });
  });

  it("make no name of words beside a link", async () => {
    const { properties, body } = await convert({ friends: `Greater ${link("Paris")} Area, Ymir` });
    expect(properties).toEqual({ type: "team", allies: ["[[Paris]]", "[[Ymir]]"] });
    expect(body).toContain("| Friends | Greater [[Paris]] Area, Ymir |");
  });

  it("keep a value of nothing but marks", async () => {
    expect(await convert({ motto: "???" })).toMatchObject({ properties: { motto: "???" }, body: "" });
    expect((await convert({ size: "???", friends: "!" })).body).toMatch(/\| Size \| \?\?\? \|\n\| Friends \| ! \|/);
  });

  it("keep a row that says more than its fields show", async () => {
    const out = (url: string, label: string) => `<a rel="mw:ExtLink" href="${url}">${label}</a>`;
    // A word that's only in a link's target isn't shown.
    expect((await convert({ friends: `Former ${link("Former Alliance", "Alliance")}` })).body).toContain("| Friends | Former [[Former Alliance");
    expect((await convert({ site: out("https://one.example/calendar/event", "Event Calendar") })).body).toContain("| Site | [Event Calendar](");
    // A label may leave out the scheme and the last slash. One that gives another scheme says something else.
    expect(await convert({ site: out("https://one.example/", "one.example") })).toMatchObject({ properties: { url: "https://one.example/" }, body: "" });
    expect((await convert({ site: out("http://one.example/", "https://one.example/") })).body).toContain("| Site | [https://one.example/](http://one.example/) |");
    // Only the link's own label is the address it leads to.
    expect((await convert({ site: `${out("https://one.example/api", "https://one.example/api")} http://one.example/api/` })).body).toContain("one.example/api> http\\://one.example/api/ |");
    // Web addresses tell capitals apart.
    expect((await convert({ site: `${out("https://one.example/Map", "https://one.example/Map")} (${out("https://one.example/map", "https://one.example/map")})` })).body).toContain("https://one.example/map");
    // Each word of the row is covered once.
    expect((await convert({ size: "109 (109)" })).body).toContain("| Size | 109 (109) |");
    expect((await convert({ friends: "Ymir, Ymir" })).body).toContain("| Friends | Ymir, Ymir |");
    expect((await convert({ friends: "Ymir, :)" })).body).toContain("| Friends | Ymir, :");
    // Between two links "i" may be a word for "and". After one it's part of a name.
    expect((await convert({ friends: `${link("Paris")} I` })).body).toContain("| Friends | [[Paris]] I |");
    const blank = await convert({ friends: link("Unknown", "Still being negotiated"), motto: ":)", size: ":)" }, `${MAPPING}blank: [Unknown]\n`);
    expect(blank.properties).toEqual({ type: "team", motto: ":)" });
    expect(blank.body).toMatch(/\| Size \| :\\?\) \|\n\| Friends \| \[\[Unknown\\?\|Still being negotiated\]\] \|/);
  });

  it("name a person by their user page, which goes with the old wiki", async () => {
    const profile = (query: string, label: string) => convert({ friends: `<a rel="mw:WikiLink" href="./User:MB36${query}">${label}</a>` });
    expect(await profile("", "MB_36")).toMatchObject({ properties: { allies: ["[[MB36|MB_36]]"] }, body: "" });
    const history = await profile("?action=history", "every edit");
    expect(history.properties).toEqual({ type: "team" });
    expect(history.body).toContain("https://small.example/wiki/User:MB36?action=history");
  });

  it("keep the lines of a text apart", async () => {
    expect(await convert({ motto: `Red<br>Blue<br>${link("Paris")}` })).toMatchObject({ properties: { motto: "Red, Blue, [[Paris]]" }, body: "" });
  });

  it("keep a flag that stands alone", async () => {
    const { properties, body, report } = await convert({ friends: "🇫🇷" });
    expect(properties).toEqual({ type: "team" });
    expect(body).toContain("| Friends | 🇫🇷 |");
    expect(report).toContain("- allies: 🇫🇷, in [[Rance]]");
  });

  it("take a name whole though part of it is bold", async () => {
    expect(await convert({ friends: "<b>New</b> York, Red <i>Place</i>" })).toMatchObject({ properties: { allies: ["[[New York]]", "[[Red Place]]"] }, body: "" });
  });

  it("say nothing by a link's label when the link leads somewhere", async () => {
    const mapping = `${MAPPING}blank: [Unknown]\n`;
    expect((await convert({ friends: link("Missing records", "Unknown") }, mapping)).properties).toEqual({ type: "team", allies: ["[[Missing records|Unknown]]"] });
    expect((await convert({ friends: `${link("Paris")}, ${link("Missing records", "Unknown")}, ${link("Unknown")}` }, mapping)).properties).toEqual({ type: "team", allies: ["[[Paris]]", "[[Missing records|Unknown]]"] });
  });

  it("don't make an article of a link to a section of this one", async () => {
    const { note } = await imported({ articles: { Rance: `${box({ friends: '<a href="./Rance#Past">Then</a>' })}<h2 id="Past">Past</h2><p>P</p>` } });
    const { properties, body } = await note("Rance");
    expect(properties).toEqual({ type: "team" });
    expect(body).toContain("| Friends | [Then](#past) |");
  });

  it("follow a link before the brackets, not its label", async () => {
    const mapping = MAPPING.replace("field: member count, kind: number", "field: league, kind: link");
    expect(await convert({ size: `${link("Lutetia", "Rhone City")} (16 November 2026)` }, mapping)).toMatchObject({ properties: { league: "[[Paris|Rhone City]]", "counted on": "2026-11-16" }, body: "" });
    expect((await convert({ size: `${link("Paris")} and ${link("La Commune")} (16 November 2026)` }, mapping)).body).toContain("| Size | [[Paris]] and [[La Commune]] (16 November 2026) |");
  });

  it("keep the row when a name's address would be lost", async () => {
    const { properties, body } = await convert({ friends: '<a rel="mw:ExtLink" href="https://chat.example/1">Ymir</a>' });
    expect(properties).toEqual({ type: "team", allies: ["[[Ymir]]"] });
    expect(body).toContain("| Friends | [Ymir](https://chat.example/1) |");
  });

  it("say nothing when the mapping lists their words as blank", async () => {
    const mapping = `${MAPPING}blank: [Unknown, None, Entire country, 404]\n`;
    const { properties, body, report } = await convert({ friends: `"unknown", ${link("None")}, Ymir, entire country.`, motto: "NONE", begun: "Unknown", size: "404" }, mapping);
    expect(properties).toEqual({ type: "team", allies: ["[[Ymir]]"] });
    expect(body).toBe("");
    expect(report).not.toContain("by hand");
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
    expect(report).toContain("- Team: crew, which the wiki didn't show: 5, in [[Rance]]");
  });

  it("aren't mistaken for JavaScript's own names", async () => {
    const { properties, report } = await convert({ constructor: "Ada", size: "4" }, `${MAPPING.replace("field: member count", "field: __proto__")}      toString: { field: motto, kind: text }\n`);
    expect(Object.entries(properties)).toEqual([["type", "team"], ["__proto__", 4]]);
    expect(report).toContain("- Team: constructor, which the wiki didn't show");
  });

  it("are what the edit says before what the template says by itself", async () => {
    const pages = { "Template:Team": TEMPLATE.replace("<label>Size</label>", "<label>Size</label><default>0</default>") };
    const mapping = `${MAPPING}      crew: { field: member count, kind: number }\n`;
    const { note } = await imported({ articles: { Rance: box({ crew: "5" }), Paris: box({ state: "active" }) }, pages }, mapping);
    expect(await note("Rance")).toEqual({ properties: { type: "team", "member count": 5 }, body: "" });
    expect((await note("Paris")).properties).toEqual({ type: "team", "member count": 0, status: "active" });
    // What the template says besides isn't lost for it.
    const more = await imported({
      articles: { Rance: box({ since: "2 May 2025" }) }, pages: { "Template:Team": TEMPLATE.replace("<label>Begun</label>", "<label>Begun</label><default>1 May 2020 (estimate)</default>") },
    }, `${MAPPING}      since: { field: founded, kind: date }\n`);
    expect(await more.note("Rance")).toMatchObject({ properties: { founded: "2025-05-02" }, body: expect.stringContaining("| Begun | 1 May 2020 (estimate) |") });
  });

  it.each([
    ["friends", { allies: ["[[Paris]]"] }, link("Paris")], ["site", { url: "https://a.example/" }, '<a rel="mw:ExtLink" href="https://a.example/">https://a.example/</a>'], ["motto", { motto: "Go" }, "Go"],
  ])("leave an image beside a value in the article, for %s", async (parameter, fields, written) => {
    const { properties, body, report } = await convert({ [parameter]: `<img src="https://files.example/flag.png" alt="Flag"> ${written}` });
    expect(properties).toEqual({ type: "team", ...fields });
    expect(body).toContain("https://files.example/flag.png");
    expect(report).toContain("an image");
  });

  it.each(["site", "motto", "friends"])("never hold somebody's mail address, in %s", async (parameter) => {
    for (const written of ['<a rel="mw:ExtLink" href="mailto:ada@mail.example">Ada</a>', "ada@mail.example"]) {
      const { properties } = await convert({ [parameter]: written });
      expect(JSON.stringify(properties)).not.toContain("ada@mail.example");
      expect(properties).not.toHaveProperty("url");
    }
  });

  it.each(["9007199254740993", "12,345,678,901,234,567", "0.12345678901234567"])("leave the number %s in the article, which can't be held exactly", async (written) => {
    const { properties, body } = await convert({ size: written });
    expect(properties).toEqual({ type: "team" });
    expect(body).toContain(`| Size | ${written} |`);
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

  it("reports what an older edit had that neither the wiki nor its field shows", async () => {
    const mapping = `${MAPPING}      since: { field: founded, kind: date }\n`;
    const { report } = await imported({ edits: [edit(1, "Rance", 1, box({ since: "August 2025" })), edit(1, "Rance", 2, box({ begun: "May 2025" })), edit(1, "Rance", 3, "<p>End</p>")] }, mapping, { history: true });
    expect(report).toContain("- Team: since, which the wiki didn't show: August 2025, in [[Rance]]");
    // This one is in its commit.
    expect(report).not.toContain("May 2025");
  });

  it("names an article once for what several of its edits have", async () => {
    const { report } = await imported({ edits: [1, 2, 3].map((n) => edit(1, "Rance", n, `${box({ colour: "red" })}<p>${n}</p>`)) }, MAPPING, { history: true });
    expect(report).toContain("- Team: colour, which the wiki didn't show: red, in [[Rance]]\n");
  });

  it.each([
    "Secret case", "secret_CASE", "Secret-Case", "SecretCase", "Sécret Case", "Secret%20case", "Secret%2DCase", "Secret%252DCase", '<a rel="mw:WikiLink" href="./Bragi_2">Secret Case</a>', "The Secret Case", "Old case", "Proof.png", '<a rel="mw:WikiLink" href="./Secret_case">Ymir</a>',
    '<a rel="mw:WikiLink" class="new" href="./Secret-case?action=edit&amp;redlink=1">Secret-case</a>', '<a rel="mw:ExtLink" href="https://small.example/index.php?curid=1">Ymir</a>',
  ])("never makes a link of the held name %s", async (written) => {
    const { note, report } = await imported({
      files: ["Proof.png"], articles: { "Secret case": "<p>S</p>", Rance: box({ friends: `${written}, Bragi` }) }, redirects: { "Old case": "Secret case" },
    }, `${MAPPING}hold: [Secret case, File:Proof.png]\n`);
    const { properties, body } = await note("Rance");
    expect(properties).toEqual({ type: "team", allies: ["[[Bragi]]"] });
    expect(body).toMatch(/\| Friends \| .+, Bragi \|/);
    expect(report).toMatch(/- allies: .+, in \[\[Rance\]\]/);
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
    ["infoboxes: { Team: team }", "infoboxes"], ["blank: Unknown", "blank"], ["infoboxes: [{ type: team, fields: {} }]", "template"], ["infoboxes: [{ template: Team, fields: { a: { field: b, kind: text } } }]", "type"],
    ["infoboxes: [{ template: Team, type: team, feilds: {} }]", "feilds"], ["infoboxes: [{ template: Nothing, type: team, fields: {} }]", "Nothing"],
    ["infoboxes: [{ template: Team, pages: [Nowhere], type: team, fields: {} }]", "Nowhere"], ["infoboxes: [{ template: Team, type: team, fields: { a: b } }]", "a"],
    ["infoboxes: [{ template: Team, type: team, fields: { a: { field: b, kind: place } } }]", "place"], ["infoboxes: [{ template: Team, type: team, fields: { a: { field: b, kind: choice } } }]", "options"],
    ["infoboxes: [{ template: Team, type: team, fields: { a: { field: b, kind: date, written: backwards } } }]", "backwards"], ["infoboxes: [{ template: Team, type: team, fields: { a: { field: tags, kind: text } } }]", "tags"],
    ["infoboxes: [{ template: Team, type: team, fields: { crew: { field: ' tags ', kind: text } } }]", "crew"], ["infoboxes: [{ template: Team, type: team, fields: { crew: [] } }]", "crew"],
  ])("stops the import before it writes anything at %s", async (mapping, about) => {
    const problem = await imported({ articles: { Rance: "<p>R</p>" } }, mapping).then(() => undefined, (error: unknown) => error);
    expect(problem).toBeInstanceOf(MappingInvalid);
    expect((problem as MappingInvalid).message).toContain(about);
  });
});
