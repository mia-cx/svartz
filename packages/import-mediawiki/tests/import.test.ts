import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { importWiki, MappingInvalid, WikiNotFound, type ImportOffer, type ImportOptions } from "../src/index";
import { recordedWiki, smallWiki } from "./wiki";

async function temporaryFolder() {
  const folder = await mkdtemp(path.join(os.tmpdir(), "svartz-import-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** Imports into a new folder, and reads the notes it wrote. */
async function run(address: string, options: Partial<ImportOptions> & { mappingFile?: string } = {}) {
  const folder = await temporaryFolder();
  const vault = path.join(folder, "vault");
  const mapping = path.join(folder, "mapping.yaml");
  if (options.mappingFile !== undefined) await writeFile(mapping, options.mappingFile);
  const result = await importWiki({
    address, vault, accept: async () => true,
    ...(options.mappingFile !== undefined && { mapping }), ...options,
  });
  return { result, vault, note: (name: string) => readFile(path.join(vault, `${name}.md`), "utf8") };
}

describe("a recorded Miraheze wiki", () => {
  it("becomes a vault with its links, tags, aliases, footnotes, galleries and infoboxes", async () => {
    const wiki = await recordedWiki();
    const { result, note } = await run(wiki.address);
    expect(result).toMatchObject({ written: 6, failed: 0 });

    const commune = await note("La Commune");
    expect(commune).toContain('tags:\n  - "alliances"\n');
    // The infobox sits mid-article, with the values Parsoid leaves out of it.
    expect(commune).toMatch(/internationally\.\n\n!\[\]\(https:\/\/static\.wikitide\.net\/[^)]+\)[\s\S]+\| La Commune \| \|\n[\s\S]+\| \*\*Statistics\*\* \| \|\n\| Members \| 949 \(as of the 16th of november 2026\) \|[\s\S]+\n\nThe alliance was founded/);
    expect(commune).toContain("| Region/s | [[Paris]], *other French cities* |");
    expect(commune).toContain("[Paris Commune of 1871](https://en.wikipedia.org/wiki/Paris_Commune)[^1], seeking");
    expect(commune).toContain("\n[^3]: Wplace all time alliances leaderboard\n");
    // Cloudflare adds a script to every page it serves.
    expect(commune).not.toContain("__CF");

    // One redirect leads here through the other.
    expect(await note("Falkland Islands")).toContain('aliases:\n  - "Islas Malvinas"\n  - "Falkland Islands / Islas Malvinas"\n');
    expect(await note("Nación Polarix")).toContain('aliases:\n  - "Nacion Polarix"\n');
    expect(await note("Frames")).toContain(
      "#### Common\n\n> [!gallery]\n>\n> ![LGBT Pride](https://static.wikitide.net/wplacewiki/e/ed/Lgbt_flag_frame.png.png)\n>\n> ![Lesbian Pride](",
    );
    // Seven paragraphs that each start with a dash.
    expect(await note("Golden Lotus")).toContain("\n- Japan – Hokkaido\n- Belize – Dangriga\n");

    const home = await note("index");
    expect(home).toContain('title: "Main Page"');
    expect(home).toContain("- [Alliances](tags/alliances/)");
    // No imported article is in this category, so it has no page here to link to.
    expect(home).toContain("- [Events](https://wikiplace.live/wiki/Category:Events)");

    const report = await note("Import report");
    expect(report).toContain("private: true");
    expect(report).toContain("- FeaturedArticle, in [[index]]");
    expect(report).toContain("- Alliance, in [[Golden Lotus]], [[La Commune]], [[Nación Polarix]]");
    expect(await note("Source licence")).toContain("Creative Commons Attribution-ShareAlike 4.0 International");
  });
});

describe("the licence", () => {
  const rights = { text: "CC BY-NC-SA 4.0", url: "https://creativecommons.org/licenses/by-nc-sa/4.0" };

  it("is offered before anything is written, and turning it down writes nothing", async () => {
    const wiki = await smallWiki({ articles: { Home: "<p>Hi</p>" }, rights });
    let offer: ImportOffer | undefined;
    const { result, vault } = await run(wiki.address, { accept: async (offered) => { offer = offered; return false; } });
    expect(offer).toEqual({ wiki: "Small Wiki", licence: { name: rights.text, url: rights.url }, articles: 1, held: 0, skipped: 0 });
    expect(result).toBeUndefined();
    await expect(readdir(vault)).rejects.toThrow("ENOENT");
  });

  it("is recorded in the vault, or its absence is", async () => {
    const [licensed, unlicensed] = await Promise.all([rights, undefined].map(async (stated) =>
      (await run((await smallWiki({ articles: { Home: "<p>Hi</p>" }, rights: stated })).address)).note("Source licence")));
    expect(licensed).toContain("available under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0)");
    expect(unlicensed).toContain("states no licence");
  });
});

describe("the mapping file", () => {
  const articles = {
    Home: '<p><a rel="mw:WikiLink" href="./Secret_file">a file</a></p>', "Secret file": "<p>Names</p>", Empty: "", Plain: "<p>Plain</p>",
  };

  it("keeps skipped and held articles out, without reading them, and reports the held ones", async () => {
    const wiki = await smallWiki({ articles, redirects: { "Old secret": "Secret file" } });
    const { result, vault, note } = await run(wiki.address, { mappingFile: "skip:\n  - empty\nhold:\n  - Secret_file\n" });
    expect(result).toMatchObject({ written: 2, held: 1, skipped: 1 });
    expect((await readdir(vault)).sort()).toEqual(["Import report.md", "Plain.md", "Source licence.md", "index.md"]);
    expect(wiki.requests.map((request) => request.path)).not.toContain("/rest.php/v1/revision/2/html");
    expect(await note("index")).toMatch(/\n\na file\n$/);
    expect(await note("Import report")).toMatch(/## Held\n\n.+\n\n- Secret file, linked from \[\[index\]\]\n/);
  });

  it.each([
    ["however the mapping writes the title", "guide:secret_file", {}],
    ["when the mapping names a redirect to it, as it does once the wiki renames the article", "Old name", { "Old name": "Guide:Secret file" }],
  ])("holds an article asked for by name %s", async (_case, hold, redirects) => {
    const wiki = await smallWiki({ articles: { "Guide:Secret file": "<p>Names</p>", Plain: "<p>Plain</p>" }, redirects });
    for (const only of [["Guide:Secret file", "Plain"], []]) {
      const { result, vault } = await run(wiki.address, { mappingFile: `hold:\n  - ${hold}\n`, only });
      expect(result).toMatchObject({ written: 1, held: 1 });
      expect((await readdir(vault)).sort()).toEqual(["Import report.md", "Plain.md", "Source licence.md"]);
    }
  });

  it("may hold articles a partial import doesn't ask for", async () => {
    const wiki = await smallWiki({ articles });
    const { result } = await run(wiki.address, { mappingFile: "hold:\n  - Secret file\n", only: ["Plain"] });
    expect(result).toMatchObject({ written: 1, held: 0 });
  });

  // A mistake here could publish an article somebody meant to hold.
  it.each([
    ["an unknown key", "held:\n  - Secret file\n", 'doesn\'t know "held"'],
    ["an article the wiki doesn't have", "hold:\n  - Secret flie\n", "doesn't have: Secret flie"],
    ["an article the wiki doesn't have, in a partial import", "hold:\n  - Secret flie\n", "doesn't have: Secret flie", ["Secret file"]],
    ["two titles run together", "hold:\n  - Secret file|Plain\n", "doesn't have: Secret file|Plain"],
  ])("stops the import at %s", async (_problem, mappingFile, message, only?: string[]) => {
    const wiki = await smallWiki({ articles });
    const error = await run(wiki.address, { mappingFile, only }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(MappingInvalid);
    expect((error as Error).message).toContain(message);
  });
});

describe("files", () => {
  it("leaves a note that's already in the vault alone", async () => {
    const wiki = await smallWiki({ articles: { Home: "<p>Theirs</p>", Other: "<p>Other</p>" } });
    const vault = await temporaryFolder();
    await writeFile(path.join(vault, "index.md"), "Ours\n");
    const { result } = await run(wiki.address, { vault });
    expect(result).toMatchObject({ written: 1, nameTaken: 1 });
    expect(await readFile(path.join(vault, "index.md"), "utf8")).toBe("Ours\n");
    expect(await readFile(result!.report, "utf8")).toMatch(/## Name taken\n\n.+\n\n- Home: \[\[index\]\]\n/);
  });

  it("replaces its own report, and never a note somebody else wrote", async () => {
    const wiki = await smallWiki({ articles: { Home: "<p>Hi</p>" } });
    const vault = await temporaryFolder();
    for (const name of ["Import report", "Source licence"]) await writeFile(path.join(vault, `${name}.md`), "Ours\n");
    await run(wiki.address, { vault });
    const { result } = await run(wiki.address, { vault });
    for (const name of ["Import report", "Source licence"]) expect(await readFile(path.join(vault, `${name}.md`), "utf8")).toBe("Ours\n");
    expect((await readdir(vault)).sort()).toEqual([
      "Import report (2).md", "Import report.md", "Source licence (2).md", "Source licence.md", "index.md",
    ]);
    expect(result!.report).toBe(path.join(vault, "Import report (2).md"));
    // The second import found the first one's article, and its report says so.
    expect(await readFile(result!.report, "utf8")).toContain("## Already in the vault");
  });

  it("keeps each article's file name when a later import brings more of them", async () => {
    const wiki = await smallWiki({ articles: { "A:B": "<p>Colon</p>", "A-B": "<p>Dash</p>", Links: '<p><a rel="mw:WikiLink" href="./A:B">c</a></p>' } });
    const vault = await temporaryFolder();
    const read = (name: string) => readFile(path.join(vault, `${name}.md`), "utf8");
    await run(wiki.address, { vault, only: ["A:B"] });
    const { result } = await run(wiki.address, { vault });
    expect(result).toMatchObject({ written: 2, existing: 1, nameTaken: 0 });
    expect(await read("A-B")).toContain("Colon");
    expect(await read("A-B (2)")).toContain("Dash");
    expect(await read("Links")).toContain("[[A-B|c]]");
  });

  it("gives a held article its file name already, so lifting the hold moves no other", async () => {
    const wiki = await smallWiki({ articles: { "What-": "<p>Dash</p>", "What?": "<p>Mark</p>" } });
    const vault = await temporaryFolder();
    const read = (name: string) => readFile(path.join(vault, `${name}.md`), "utf8");
    const mapping = path.join(await temporaryFolder(), "mapping.yaml");
    await writeFile(mapping, "hold:\n  - What-\n");
    await run(wiki.address, { vault, mapping });
    const { result } = await run(wiki.address, { vault });
    expect(result).toMatchObject({ written: 1, existing: 1, nameTaken: 0 });
    expect(await read("What-")).toContain("Dash");
    expect(await read("What- (2)")).toContain("Mark");
  });

  it("keeps an article below another whose file has the folder's name", async () => {
    const wiki = await smallWiki({ articles: { Guide: "<p>1</p>", "Guide.md/Start": "<p>2</p>", Later: "<p>3</p>" } });
    const { result, note } = await run(wiki.address);
    expect(result).toMatchObject({ written: 3 });
    expect(await note("Guide-md/Start")).toContain('title: "Guide.md/Start"');
  });

  it("goes on when a file in the vault stands where an article needs a folder", async () => {
    const wiki = await smallWiki({ articles: { "Guide/Start": "<p>1</p>", Later: "<p>2</p>" } });
    const vault = await temporaryFolder();
    await writeFile(path.join(vault, "Guide"), "");
    const { result } = await run(wiki.address, { vault });
    expect(result).toMatchObject({ written: 1, failed: 1 });
    expect(await readFile(result!.report, "utf8")).toMatch(/## Not imported\n\n.+\n\n- Guide\/Start: /);
  });

  it.each([".mdx", ".svx"])("knows an imported note again when it was renamed to %s", async (ending) => {
    const wiki = await smallWiki({ articles: { One: "<p>1</p>" } });
    const vault = await temporaryFolder();
    await run(wiki.address, { vault });
    await rename(path.join(vault, "One.md"), path.join(vault, `One${ending}`));
    expect((await run(wiki.address, { vault })).result).toMatchObject({ written: 0, existing: 1 });
  });

  it("keeps its own notes' numbered names from articles, and finds them again when the first name is free", async () => {
    const wiki = await smallWiki({ articles: { One: "<p>1</p>", "Source licence (2)": "<p>Theirs</p>" } });
    const vault = await temporaryFolder();
    for (const name of ["Import report", "Source licence"]) await writeFile(path.join(vault, `${name}.md`), "Ours\n");
    await run(wiki.address, { vault, only: ["One"] });
    for (const name of ["Import report", "Source licence"]) await rm(path.join(vault, `${name}.md`));
    expect((await run(wiki.address, { vault })).result).toMatchObject({ written: 1, nameTaken: 0 });
    expect((await readdir(vault)).sort()).toEqual([
      "Import report (2).md", "One.md", "Source licence (2) (2).md", "Source licence (2).md",
    ]);
  });

  it("links no tag whose only article couldn't be written", async () => {
    const category = '<a rel="mw:WikiLink" href="./Category:Rare">Rare</a>';
    const wiki = await smallWiki({ articles: {
      "Blocked/Rare one": '<p>1</p><link rel="mw:PageProp/Category" href="./Category:Rare">', Home: `<p>${category}</p>`,
    } });
    const vault = await temporaryFolder();
    await writeFile(path.join(vault, "Blocked"), "");
    expect((await run(wiki.address, { vault })).result).toMatchObject({ written: 1, failed: 1 });
    expect(await readFile(path.join(vault, "index.md"), "utf8")).toContain("[Rare](https://small.example/wiki/Category:Rare)");
  });

  it("gives every article a name of its own that a file can have, and keeps the old name working", async () => {
    const wiki = await smallWiki({
      articles: {
        "What?": "<p>1</p>", ABC: "<p>2</p>", Abc: "<p>3</p>", "../Escape": "<p>4</p>", "Import report": "<p>5</p>", "Tools/Index": "<p>6</p>",
        Links: '<p><a rel="mw:WikiLink" href="./Abc">x</a> <a rel="mw:WikiLink" href="./What%3F">y</a></p>',
      },
    });
    const { vault, note } = await run(wiki.address);
    expect((await readdir(vault, { recursive: true })).sort()).toEqual([
      "ABC.md", "Abc (2).md", "Escape.md", "Import report (2).md", "Import report.md", "Links.md", "Source licence.md",
      "Tools", "Tools/Index (article).md", "What-.md",
    ]);
    expect(await note("What-")).toBe(
      '---\ntitle: "What?"\naliases:\n  - "What?"\nimported-from: "https://small.example/index.php?curid=1&oldid=1"\n---\n\n1\n',
    );
    expect(await note("Links")).toContain("\n[[Abc (2)|x]] [[What-|y]]\n");
  });
});

describe("requests", () => {
  it("go one at a time under a generic name, and wait when the wiki asks", async () => {
    let lagging = true, busy = true;
    const wiki = await smallWiki({
      articles: { One: "<p>1</p>", Two: "<p>2</p>", Three: "<p>3</p>" },
      intercept: ({ path: pathname, query }) => {
        if (query.get("generator") && lagging) {
          lagging = false;
          return { headers: { "mediawiki-api-error": "maxlag", "retry-after": "0" }, body: '{"error":{"code":"maxlag","info":"Waiting"}}' };
        }
        if (pathname.includes("/revision/") && busy) {
          busy = false;
          return { status: 429, headers: { "retry-after": "0" }, body: "" };
        }
        return undefined;
      },
    });
    const { result } = await run(wiki.address);
    expect(result).toMatchObject({ written: 3, failed: 0 });
    expect(wiki.busiest()).toBe(1);
    expect(new Set(wiki.requests.map((request) => request.userAgent))).toEqual(new Set(["SvartzImport (MediaWiki importer)"]));
    expect(wiki.requests.filter((request) => request.path === "/api.php").every((request) => request.query.get("maxlag") === "5")).toBe(true);
  });

  it("that fail for one article leave the rest of the import standing", async () => {
    const wiki = await smallWiki({
      articles: { Broken: "", Fine: "<p>Fine</p>" },
      intercept: ({ path: pathname }) => (pathname.endsWith("/revision/1/html") ? { status: 500, body: "" } : undefined),
    });
    const { result, note } = await run(wiki.address);
    expect(result).toMatchObject({ written: 1, failed: 1 });
    expect(await note("Import report")).toMatch(/## Not imported\n\n.+\n\n- Broken: .+HTTP 500/);
  });

  it("don't try to get past a host that only answers browsers", async () => {
    const wiki = await smallWiki({ articles: {}, intercept: () => ({ status: 403, headers: { "cf-mitigated": "challenge" }, body: "" }) });
    await expect(run(wiki.address)).rejects.toThrow("only answers browsers");
    expect(wiki.requests).toHaveLength(1);
  });

  it("don't follow a wiki to an API on another host, unless given its address", async () => {
    const other = await smallWiki({ articles: { Home: "<p>Hi</p>" } });
    const wiki = await smallWiki({ articles: {}, namesApi: `${other.address}/api.php` });
    await expect(run(wiki.address)).rejects.toThrow(`${other.address}/api.php`);
    expect(other.requests).toHaveLength(0);
    expect((await run(`${other.address}/api.php`)).result).toMatchObject({ written: 1 });
  });

  it("say so when the address isn't a wiki", async () => {
    const wiki = await smallWiki({ articles: {}, intercept: () => ({ body: "<h1>A shop</h1>" }) });
    await expect(run(wiki.address)).rejects.toBeInstanceOf(WikiNotFound);
  });
});

it("keeps a file whose name ends in a held one's", async () => {
  const image = (name: string) => `<p><img src="//files.example/thumb/a/ab/${name}/250px-${name}" width="20"></p>`;
  const wiki = await smallWiki({ files: ["Map.png"], articles: { One: `${image("New_Map.png")}${image("Map.png")}<p>See Map.png, not Map.png.webp.</p>` } });
  const { note } = await run(wiki.address, { mappingFile: "hold: [File:Map.png]\n" });
  expect(await note("One")).toContain("\n![](https://files.example/thumb/a/ab/New_Map.png/250px-New_Map.png)\n\nSee held file, not Map.png.webp.\n");
});

it("reports a link in a gallery's caption, which alt text can't hold", async () => {
  const wiki = await smallWiki({ articles: {
    One: '<ul class="gallery"><li class="gallerybox"><img src="//files.example/a.png" width="120"><div class="gallerytext">By <a rel="mw:WikiLink" href="./One">one</a></div></li></ul>',
  } });
  const { note } = await run(wiki.address);
  expect(await note("One")).toContain("> ![By one](https://files.example/a.png)\n");
  expect(await note("Import report")).toMatch(/## Links in gallery captions\n\n.+\n\n- By one, in \[\[One\]\]/);
});

it("turns categories into tags, except those the wiki hides", async () => {
  const category = (name: string) => `<link rel="mw:PageProp/Category" href="./Category:${name}">`;
  const wiki = await smallWiki({
    articles: { One: `<p>1</p>${category("Official_events#key")}${category("Pages_with_errors")}` }, hiddenCategories: ["Pages with errors"],
  });
  const { note } = await run(wiki.address);
  expect(await note("One")).toMatch(/^---\ntags:\n {2}- "official-events"\nimported-from: /);
});

it("follows links on a wiki without short addresses", async () => {
  const wiki = await smallWiki({
    articlePath: "/index.php?title=$1",
    articles: {
      "R&D": "<p>1</p>",
      One: '<p><a rel="mw:WikiLink" href="./R&amp;D#Lab">lab</a> <a rel="mw:ExtLink" href="https://small.example/index.php?title=R%26D&amp;action=history">past</a></p>',
    },
  });
  const { note } = await run(wiki.address);
  expect(await note("One")).toContain("[[R&D#Lab|lab]] [past](https://small.example/index.php?title=R%26D&action=history)\n");
});

it("imports only the articles asked for, and links to the others as left out", async () => {
  const wiki = await smallWiki({ articles: { One: '<p><a rel="mw:WikiLink" href="./Two">Two</a></p>', Two: "<p>2</p>" } });
  const { result, note } = await run(wiki.address, { only: ["One"] });
  expect(result).toMatchObject({ written: 1 });
  expect(await note("Import report")).toMatch(/## Links to articles left out\n\n.+\n\n- Two, in \[\[One\]\]/);
});
