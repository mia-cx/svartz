import { execFile, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { importWiki, type ImportOptions } from "../src/index";
import { redirectTo, smallWiki, type Edit, type SmallWiki } from "./wiki";

const exec = promisify(execFile);

/** A new repository with an identity of its own, and helpers to look into it. */
async function repository() {
  const root = await mkdtemp(path.join(os.tmpdir(), "svartz-history-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = async (...args: string[]) =>
    (await exec("git", ["-C", root, "-c", "user.name=Local", "-c", "user.email=local@example.com", ...args])).stdout.trimEnd();
  await git("init", "-q", "-b", "main");
  return {
    root, git,
    vault: path.join(root, "vault"),
    note: (name: string) => readFile(path.join(root, "vault", `${name}.md`), "utf8"),
    /** One field of each commit, oldest first. */
    log: async (format: string, ...args: string[]) =>
      // Git versions differ in how they write UTC.
      (await git("log", "--reverse", `--format=${format}`, ...args)).replaceAll("+00:00", "Z").split("\n"),
    /** Everything the repository holds: each commit, message, path and file. */
    everything: async () => {
      const listed = await git("cat-file", "--batch-check=%(objectname) %(objecttype)", "--batch-all-objects");
      const shown = await Promise.all(listed.split("\n").filter(Boolean).map((line) => git("cat-file", "-p", line.split(" ")[0]!)));
      return shown.join("\n");
    },
  };
}
type Repository = Awaited<ReturnType<typeof repository>>;

const importInto = (repo: Repository, address: string, options: Partial<ImportOptions> = {}) =>
  importWiki({ address, vault: repo.vault, history: true, accept: async () => true, ...options });

const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}T10:00:00Z`;
const edit = (id: number, title: string, n: number, html: string, more: Partial<Edit> = {}): Edit => ({ id, title, at: day(n), html, ...more });

describe("importing history", () => {
  it("makes one commit per edit, across articles, in order, by its author on its date", async () => {
    const edits = [
      edit(1, "Paris", 1, "<p>One</p>", { user: "Ada Lovelace", summary: "Start" }),
      edit(2, "Lyon", 2, "<p>Lyon</p>", { user: "Grace" }),
      edit(1, "Paris", 3, "<p>Two</p>", { user: "Grace", summary: "/* Sights */ fixes #12, see [[Lyon|the city]] @ada" }),
    ];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    const result = await importInto(repo, wiki.address);
    expect(result).toMatchObject({ written: 2, edits: { imported: 3, authors: 2, anonymous: 0, hidden: 0 } });
    // The last commit is the importer's own, with the note that credits the wiki.
    expect(await repo.log("%an <%ae> %aI")).toEqual([
      "Ada Lovelace <7+AdaLovelace@mediawiki.noreply.small.example> 2026-03-01T10:00:00Z",
      "Grace <7+Grace@mediawiki.noreply.small.example> 2026-03-02T10:00:00Z",
      "Grace <7+Grace@mediawiki.noreply.small.example> 2026-03-03T10:00:00Z",
      expect.stringContaining("Svartz import <import@mediawiki.noreply.small.example>"),
    ]);
    // Dates on the site come from the committer's.
    expect((await repo.log("%cn %cI")).slice(0, 3)).toEqual([1, 2, 3].map((n) => `Svartz import 2026-03-0${n}T10:00:00Z`));
    // A summary can't close an issue or call somebody on GitHub.
    expect((await repo.log("%s")).slice(0, 3)).toEqual(["Start", "Create Lyon", "Sights: fixes #\u206012, see the city @\u2060ada"]);
    expect(await repo.git("log", "-1", "--skip=1", "--format=%(trailers)")).toBe("Imported-from: https://small.example/index.php?curid=1&oldid=3");

    expect(await repo.git("show", "HEAD~3:vault/Paris.md")).toContain("\nOne");
    expect(await repo.note("Paris")).toBe('---\nimported-from: "https://small.example/index.php?curid=1&oldid=3"\n---\n\nTwo\n');
    expect(await repo.note("Source licence")).toContain("history");
    expect(await repo.git("status", "--porcelain")).toBe("");
    // The report names what's held, so it stays out of git.
    expect(await readFile(result!.report, "utf8")).toContain("3 edits by 2 people");
    expect(await repo.git("ls-files")).not.toContain("report");
  });

  it("credits an edit that changes nothing in the note", async () => {
    const wiki = await smallWiki({ edits: [edit(1, "Paris", 1, "<p>Same</p>"), edit(1, "Paris", 2, "<p>Same</p>", { user: "Grace" })] });
    const repo = await repository();
    await importInto(repo, wiki.address);
    expect(await repo.log("%an", "--", "vault/Paris.md")).toEqual(["Ada", "Grace"]);
  });

  it("keeps an article's earlier edits when it's renamed, or becomes a redirect", async () => {
    const edits = [
      edit(1, "New name", 1, "<p>Before the rename</p>"),
      edit(3, "Merged", 1, "<p>Merged text</p>", { user: "Grace" }),
      edit(2, "Old name", 2, redirectTo("New name"), { user: "Mover" }),
      edit(1, "New name", 3, "<p>After</p>"),
      edit(3, "Merged", 4, redirectTo("New name"), { user: "Merger" }),
    ];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    expect(await repo.log("%an %s", "--", "vault/New name.md")).toEqual([
      "Ada Create New name", "Mover Redirect Old name to New name", "Ada Edit New name", "Merger Redirect Merged to New name",
    ]);
    expect(await repo.log("%an", "--", "vault/Merged.md")).toEqual(["Grace", "Merger"]);
    expect((await readdir(repo.vault)).sort()).toEqual(["Import report.md", "New name.md", "Source licence.md"]);
    expect(await repo.note("New name")).toContain('aliases:\n  - "Merged"\n  - "Old name"\n');
    // A name the article gets later isn't there earlier.
    expect(await repo.git("show", "HEAD~5:vault/New name.md")).not.toContain("aliases");
  });

  it("credits an edit the wiki can't show, and waits when that's the newest one", async () => {
    const edits = [1, 2, 3].map((n) => edit(1, "Paris", n, `<p>${n}</p>`)).concat([4, 5].map((n) => edit(2, "Lyon", n, `<p>${n}</p>`)));
    let broken = ["/revision/2/html", "/revision/5/html"];
    const wiki = await smallWiki({ edits, intercept: ({ path: pathname }) =>
      (broken.some((end) => pathname.endsWith(end)) ? { status: 500, body: "" } : undefined) });
    const repo = await repository();
    const result = await importInto(repo, wiki.address);
    expect(result).toMatchObject({ written: 1, failed: 1, edits: { imported: 3, unread: 1 } });
    const second = await repo.git("show", "HEAD~2:vault/Paris.md");
    expect(second).toContain("oldid=2");
    expect(second).toMatch(/\n1$/);
    broken = [];
    expect(await importInto(repo, wiki.address)).toMatchObject({ written: 1, edits: { imported: 2 } });
    expect(await repo.note("Lyon")).toContain("5");
  });

  it("ends on the text the article shows, though a wiki moved from elsewhere numbered an older edit later", async () => {
    // The page shows revision 2, which has the older date.
    const wiki = await smallWiki({ edits: [edit(1, "Paris", 5, "<p>Older text</p>"), edit(1, "Paris", 1, "<p>Shown</p>")] });
    const repo = await repository();
    await importInto(repo, wiki.address);
    expect((await repo.log("%as")).slice(0, 2)).toEqual(["2026-03-05", "2026-03-01"]);
    expect(await repo.note("Paris")).toContain("Shown");
    expect(await importInto(repo, wiki.address)).toMatchObject({ edits: { imported: 0 } });
  });

  it("asks again when the wiki fails for a moment, rather than lose what an edit changed", async () => {
    let failures = 1;
    const wiki = await smallWiki({ edits: [1, 2].map((n) => edit(1, "Paris", n, `<p>${n}</p>`)), intercept: ({ path: pathname }) =>
      (pathname.endsWith("/revision/1/html") && failures-- > 0 ? { status: 502, body: "" } : undefined) });
    const repo = await repository();
    expect(await importInto(repo, wiki.address)).toMatchObject({ edits: { imported: 2, unread: 0 } });
    expect(await repo.git("show", "HEAD~2:vault/Paris.md")).toMatch(/\n1$/);
  });

  it("leaves an edit made while it was reading the list for the next import", async () => {
    const edits = [edit(1, "Paris", 1, "<p>One</p>"), edit(1, "Paris", 2, "<p>Two</p>")];
    const late = edit(1, "Paris", 3, "<p>Three</p>");
    const wiki = await smallWiki({ edits, intercept: ({ query }) => {
      if (query.get("list") === "allrevisions" && !edits.includes(late)) edits.push(late);
      return undefined;
    } });
    const repo = await repository();
    expect(await importInto(repo, wiki.address)).toMatchObject({ edits: { imported: 2 } });
    expect(await repo.note("Paris")).toContain("Two");
    expect(await importInto(repo, wiki.address)).toMatchObject({ edits: { imported: 1 } });
    expect(await repo.note("Paris")).toContain("Three");
  });

  it("brings only the asked article's edits, with those of redirects to it", async () => {
    const wiki = await smallWiki({ edits: [
      edit(1, "Paris", 1, "<p>P</p>"), edit(2, "Lyon", 2, "<p>L</p>"), edit(3, "Paname", 3, redirectTo("Paris"), { user: "Grace" }),
    ] });
    const repo = await repository();
    expect(await importInto(repo, wiki.address, { only: ["Paris"] })).toMatchObject({ written: 1, edits: { imported: 2, authors: 2 } });
    expect(await importInto(repo, wiki.address)).toMatchObject({ written: 1, existing: 1, edits: { imported: 1 } });
  });

  it("makes any name safe for git", async () => {
    const names = ['Ada "the" <Countess>\n Lovelace', "...", "名前"];
    const wiki = await smallWiki({ edits: names.map((user, index) => edit(1, "Paris", index + 1, `<p>${index}</p>`, { user })) });
    const repo = await repository();
    await importInto(repo, wiki.address);
    expect((await repo.log("%an <%ae>")).slice(0, 3)).toEqual([
      'Ada "the" Countess Lovelace <7+AdatheCountessLovelace@mediawiki.noreply.small.example>',
      "User 7 <7@mediawiki.noreply.small.example>",
      "名前 <7@mediawiki.noreply.small.example>",
    ]);
    await repo.git("fsck", "--strict");
  });
});

describe("privacy", () => {
  // Addresses reserved for documentation.
  const V4 = "203.0.113.7", V6 = "2001:DB8:0:0:0:0:0:7", TEMPORARY = "~2026-12345";

  it("leaves no address of an anonymous editor in the repository, the report or the output", async () => {
    const wiki = await smallWiki({ edits: [
      edit(1, "Paris", 1, `<p>Signed ${V4}, <a rel="mw:ExtLink" href="https://small.example/wiki/Special:Contributions/${V6}">them</a>. Version 1.4.4.9.</p>`, { user: V4, anon: true }),
      edit(1, "Paris", 2, "<p>Two</p>", { user: V6, anon: true, summary: "mine" }),
      edit(1, "Paris", 3, "<p>Three</p>", { user: TEMPORARY, temp: true }),
      edit(1, "Paris", 4, "<p>Four</p>", { user: "Ada", summary: `Undid revision 1 by [[Special:Contributions/${V4}|${V4}]]` }),
      edit(1, "Paris", 5, "<p>Five</p>", { user: "Ada", summary: `Undid ${TEMPORARY}` }),
      edit(1, "Paris", 6, `<p>From <a href="./User:${V6}">${V6.toLowerCase()}</a> and 198.51.100.9</p>`, { user: "Ada", summary: "2001:db8::9 was here" }),
    ] });
    const repo = await repository();
    const lines: string[] = [];
    const result = await importInto(repo, wiki.address, { onArticle: (title) => lines.push(title) });
    expect(result!.edits).toMatchObject({ imported: 6, authors: 1, anonymous: 3 });
    expect((await repo.log("%an <%ae> %s")).slice(0, 6)).toEqual([
      "Anonymous <anonymous@mediawiki.noreply.small.example> Create Paris",
      "Anonymous <anonymous@mediawiki.noreply.small.example> mine",
      "Anonymous <anonymous@mediawiki.noreply.small.example> Edit Paris",
      ...Array.from({ length: 3 }, () => "Ada <7+Ada@mediawiki.noreply.small.example> Edit Paris"),
    ]);
    const all = (await repo.everything()) + (await readFile(result!.report, "utf8")) + lines.join("\n") + JSON.stringify(result);
    for (const address of [V4, V6, TEMPORARY, "198.51.100.9", "2001:db8"]) expect(all.toLowerCase()).not.toContain(address.toLowerCase());
    // A version number is no address.
    expect(await repo.git("show", "HEAD~6:vault/Paris.md")).toContain("Version 1.4.4.9");
  });

  it("skips what the wiki hides", async () => {
    const wiki = await smallWiki({ edits: [
      edit(1, "Paris", 1, "<p>One</p>"),
      edit(1, "Paris", 2, "<p>Hidden text</p>", { hides: ["text"] }),
      edit(1, "Paris", 3, "<p>Three</p>", { hides: ["user", "comment"], user: "Hidden name", summary: "Hidden words" }),
    ] });
    const repo = await repository();
    const result = await importInto(repo, wiki.address);
    expect(result!.edits).toMatchObject({ imported: 2, hidden: 1 });
    expect((await repo.log("%an %s")).slice(0, 2)).toEqual(["Ada Create Paris", "Anonymous Edit Paris"]);
    expect(await repo.everything()).not.toMatch(/Hidden (?:text|name|words)/);
    expect(wiki.requests.map((request) => request.path)).not.toContain("/rest.php/v1/revision/2/html");
  });

  it("keeps held articles and files out of every revision, and lists them in the report", async () => {
    const image = '<figure typeof="mw:File/Thumb"><a href="./File:Proof_1.pdf" class="mw-file-description"><img src="//files.example/thumb/a/ab/Proof_1.pdf/page1-250px-Proof_1.pdf.jpg" width="250"></a><figcaption>Shown</figcaption></figure>';
    const table = (cell: string) => `<table><tbody><tr><th colspan="2">T</th></tr><tr><td>${cell}</td></tr></tbody></table>`;
    const links = '<a rel="mw:WikiLink" href="./Secret_case">the case</a>, <a rel="mw:MediaLink" href="//files.example/a/ab/Proof_1.pdf">the proof</a>, <a href="./File:Proof_1.pdf">page</a>';
    const wiki = await smallWiki({ files: ["Proof 1.pdf"], edits: [
      edit(1, "Secret case", 1, "<p>Suspects</p>"),
      edit(3, "Draft of it", 1, "<p>Early suspects</p>"),
      edit(2, "Paris", 2, `<p>${links}</p>${image}${table(links)}`, { summary: "Link [[Secret case]]" }),
      edit(3, "Draft of it", 3, redirectTo("Secret case")),
      edit(2, "Paris", 4, "<p>Clean</p>", { summary: "Drop File:Proof_1.pdf" }),
    ] });
    const repo = await repository();
    const mapping = path.join(await repository().then(({ root }) => root), "mapping.yaml");
    await writeFile(mapping, "hold:\n  - secret case\n  - File:Proof 1.pdf\n");
    const result = await importInto(repo, wiki.address, { mapping });
    expect(result).toMatchObject({ written: 1, held: 2, edits: { imported: 2 } });
    expect(await repo.git("show", "HEAD~2:vault/Paris.md")).toMatch(/\nthe case, the proof, page\n\n\*Shown\*\n\n<table>.*<td>the case, the proof, page<\/td>/s);
    expect(await repo.everything()).not.toMatch(/Secret.case|Proof.1|suspects/i);
    const report = await readFile(result!.report, "utf8");
    expect(report).toMatch(/## Held\n\n.+\n\n- Secret case, linked from \[\[Paris\]\]\n- File:Proof 1.pdf, linked from \[\[Paris\]\]\n/);
  });
});

describe.each([["of one article", ["Paris"]], ["of the whole wiki", []]])("an import %s", (_scope, only: string[]) => {
  it.each([["with history", true], ["of the current text", false]])("%s links to nothing held, by any of its names", async (_kind, history) => {
    const link = (href: string) => `<a rel="mw:WikiLink" href="${href}">label</a>`;
    const links = [
      "./Secret_case", "./secret_CASE", "./Old_case", "./Older_case#Part", "./User:Draft_case", "./Secret_case?action=history", "./Talk:Secret_case",
      "./File:Proof_1.pdf", "./File:Old_proof.pdf",
      "https://small.example/index.php?title=Secret_case&amp;oldid=1", "https://archive.example/2026/https://small.example/wiki/Old%20case",
    ].map(link).join(" ");
    const bare = '<a rel="mw:ExtLink" class="external free" href="https://small.example/wiki/Old_case">https://small.example/wiki/Old_case</a>';
    const wiki = await smallWiki({
      files: ["Proof 1.pdf"],
      edits: [edit(1, "Secret case", 1, "<p>Suspects</p>"), edit(2, "Paris", 2, `<p>${links} ${bare}</p><table><tbody><tr><td colspan="2">${links} ${bare}</td></tr></tbody></table>`)],
      redirects: { "Old case": "Secret case", "Older case": "Old case", "User:Draft case": "Secret case", "File:Old proof.pdf": "File:Proof 1.pdf" },
    });
    const repo = await repository();
    const mapping = path.join((await repository()).root, "mapping.yaml");
    await writeFile(mapping, "hold: [Secret case, File:Proof 1.pdf]\n");
    const result = await importInto(repo, wiki.address, { mapping, only, history });

    const labels = Array.from({ length: 11 }, () => "label").join(" ");
    const note = await repo.note("Paris");
    expect(note).toContain(`\n${labels} held article\n`);
    expect(note).toContain(`<td colspan="2">${labels} held article</td>`);
    expect(note).not.toMatch(/case|proof/i);
    if (history) expect(await repo.everything()).not.toMatch(/(?:Secret|Old|Older|Draft)[ _]case|proof/i);
    // Only what was asked for counts, and what the article linked to is still listed as held.
    expect(result).toMatchObject({ written: 1, held: only.length > 0 ? 0 : 2 });
    const report = await readFile(result!.report, "utf8");
    expect(report).toMatch(/## Held\n\n.+\n\n- Secret case, linked from \[\[Paris\]\]\n- File:Proof 1.pdf, linked from \[\[Paris\]\]\n/);
    expect(report).not.toContain("left out");
  });
});

it("names nothing held in an embedded page, or in an infobox the wiki won't render", async () => {
  const box = { template: { target: { wt: "Box", href: "./Template:Box" }, params: { where: { wt: "[[Secret case|there]], [[Old case]], [[Lyon]]" }, logo: { wt: "[[File:Proof 1.pdf|thumb|Shown]]" } } } };
  const wiki = await smallWiki({
    files: ["Proof 1.pdf"], articles: {
      "Secret case": "<p>Suspects</p>",
      Paris: `<iframe src="https://small.example/wiki/Secret_case"></iframe><p typeof="mw:Transclusion" about="#mwt1" data-mw='${JSON.stringify({ parts: [box] })}'></p><aside class="portable-infobox" about="#mwt1"></aside>`,
    },
    redirects: { "Old case": "Secret case" },
    intercept: ({ path: pathname }) => (pathname.includes("/transform/") ? { status: 500, body: "" } : undefined),
  });
  const repo = await repository();
  const mapping = path.join((await repository()).root, "mapping.yaml");
  await writeFile(mapping, "hold: [Secret case, File:Proof 1.pdf]\n");
  await importInto(repo, wiki.address, { mapping, history: false });
  const note = await repo.note("Paris");
  expect(note).toContain("there, held article, \\[\\[Lyon]]");
  expect(note).not.toMatch(/secret|old case|proof/i);
});

it("warns when something held is in the repository already", async () => {
  const wiki = await smallWiki({ edits: [edit(1, "Secret", 1, "<p>Names</p>"), edit(2, "Paris", 2, "<p>P</p>")] });
  const repo = await repository();
  await importInto(repo, wiki.address);
  const mapping = path.join((await repository()).root, "mapping.yaml");
  await writeFile(mapping, "hold: [Secret]\n");
  const result = await importInto(repo, wiki.address, { mapping });
  expect(result).toMatchObject({ heldHere: 1 });
  expect(await readFile(result!.report, "utf8")).toMatch(/## Held, but here already\n\n.+\n\n- Secret\n/);
});

describe("importing again", () => {
  it("adds only what's new, and nothing when nothing is", async () => {
    const edits = [edit(1, "Paris", 1, "<p>One</p>"), edit(2, "Lyon", 2, "<p>Lyon</p>")];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    const first = await repo.git("rev-parse", "HEAD");

    expect(await importInto(repo, wiki.address)).toMatchObject({ written: 0, existing: 2, edits: { imported: 0 } });
    expect(await repo.git("rev-parse", "HEAD")).toBe(first);

    // The note moved and its article got a new name; both keep the file where it is.
    await mkdir(path.join(repo.vault, "cities"));
    await repo.git("mv", "vault/Paris.md", "vault/cities/Paris.md");
    await repo.git("commit", "-qm", "Sort");
    edits.forEach((made) => { if (made.id === 1) made.title = "City of Paris"; });
    edits.push(edit(1, "City of Paris", 5, "<p>Two</p>"), edit(3, "Nice", 6, "<p>Nice</p>"));
    wiki.requests.length = 0;
    expect(await importInto(repo, wiki.address)).toMatchObject({ written: 1, existing: 1, edits: { imported: 2 } });
    expect((await repo.log("%s")).slice(-3)).toEqual(["Sort", "Edit City of Paris", "Create Nice"]);
    expect(await repo.note("cities/Paris")).toMatch(/title: "City of Paris"\naliases:\n {2}- "City of Paris"\n[\s\S]*\nTwo\n/);
    expect(wiki.requests.filter((request) => request.path.includes("/revision/")).map((request) => request.path))
      .toEqual(["/rest.php/v1/revision/3/html", "/rest.php/v1/revision/4/html"]);
  });

  it.each([
    ["edited", async (repo: Repository) => writeFile(path.join(repo.vault, "Paris.md"), "Ours\n---\n")],
    ["edited in place", async (repo: Repository) => writeFile(path.join(repo.vault, "Paris.md"), (await repo.note("Paris")).replace("One", "Ours"))],
    ["edited and renamed", async (repo: Repository) => {
      await writeFile(path.join(repo.vault, "Paris.md"), (await repo.note("Paris")).replace("One", "Ours"));
      await rename(path.join(repo.vault, "Paris.md"), path.join(repo.vault, "Ours.md"));
    }],
    ["deleted", async (repo: Repository) => rm(path.join(repo.vault, "Paris.md"))],
  ])("leaves a note that was %s here alone, and reports it", async (_change, change) => {
    const edits = [edit(1, "Paris", 1, "<p>One</p>"), edit(2, "Lyon", 1, "<p>Lyon</p>")];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    await change(repo);
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "Ours");
    const before = await repo.git("ls-tree", "-r", "HEAD", "--", "vault");

    edits.push(edit(1, "Paris", 5, "<p>Theirs</p>"));
    const result = await importInto(repo, wiki.address);
    expect(result).toMatchObject({ changedHere: 1, edits: { imported: 0 } });
    expect(await repo.git("ls-tree", "-r", "HEAD", "--", "vault")).toBe(before);
    expect(await readFile(result!.report, "utf8")).toMatch(/## Changed here\n\n.+\n\n- Paris/);
  });

  it("leaves a note alone that was put back to an earlier edit", async () => {
    const edits = [edit(1, "Paris", 1, "<p>One</p>"), edit(1, "Paris", 2, "<p>Two</p>")];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    await repo.git("checkout", "HEAD~2", "--", "vault/Paris.md");
    await repo.git("commit", "-qm", "Revert");
    edits.push(edit(1, "Paris", 3, "<p>Three</p>"));
    expect(await importInto(repo, wiki.address)).toMatchObject({ changedHere: 1, edits: { imported: 0 } });
    expect(await repo.note("Paris")).toContain("One");
  });

  it("picks up where an interrupted import stopped, and shows nothing of it before it's done", async () => {
    const edits = Array.from({ length: 6 }, (_, index) => edit(1, "Paris", index + 1, `<p>${index + 1}</p>`));
    let down = true;
    const options: SmallWiki = { edits, intercept: ({ path: pathname }) => (down && pathname.endsWith("/revision/4/html")
      ? { status: 503, headers: { "retry-after": "999" }, body: "" } : undefined) };
    const wiki = await smallWiki(options);
    const repo = await repository();
    await writeFile(path.join(repo.root, "README.md"), "Site\n");
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "Site");
    const before = await repo.git("rev-parse", "HEAD");
    await expect(importInto(repo, wiki.address)).rejects.toThrow(/busy[\s\S]*again/);
    expect(await repo.git("rev-parse", "HEAD")).toBe(before);
    expect(await repo.git("status", "--porcelain")).toBe("");

    down = false;
    wiki.requests.length = 0;
    expect(await importInto(repo, wiki.address)).toMatchObject({ edits: { imported: 6 } });
    expect((await repo.log("%as")).slice(1, 7)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `2026-03-0${n}`));
    expect(wiki.requests.map((request) => request.path)).not.toContain("/rest.php/v1/revision/2/html");
    expect(await repo.git("for-each-ref", "refs/svartz")).toBe("");
  });

  it("starts over when the mapping holds more than it did before the interruption", async () => {
    const edits = [edit(2, "Secret", 1, "<p>Names</p>"), ...[2, 3, 4].map((n) => edit(1, "Paris", n, `<p>${n}</p>`))];
    let down = true;
    const wiki = await smallWiki({ edits, intercept: ({ path: pathname }) => (down && pathname.endsWith("/revision/3/html")
      ? { status: 503, headers: { "retry-after": "999" }, body: "" } : undefined) });
    const repo = await repository();
    await expect(importInto(repo, wiki.address)).rejects.toThrow("busy");
    down = false;
    const mapping = path.join((await repository()).root, "mapping.yaml");
    await writeFile(mapping, "hold: [Secret]\n");
    await importInto(repo, wiki.address, { mapping });
    expect(await repo.git("log", "--all", "--format=%s", "-p")).not.toContain("Names");
  });
});

describe("the repository", () => {
  const edits = [edit(1, "Paris", 1, "<p>One</p>")];

  it("has to exist and be clean", async () => {
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await writeFile(path.join(repo.root, "draft.txt"), "Mine");
    await expect(importInto(repo, wiki.address)).rejects.toThrow(/uncommitted/);
    await rm(path.join(repo.root, ".git"), { recursive: true });
    await expect(importInto(repo, wiki.address)).rejects.toThrow(/git init/);
    expect(wiki.requests).toHaveLength(0);
  });

  it("keeps every file and commit it had", async () => {
    const wiki = await smallWiki({ edits: [...edits, edit(2, "Guide/Start", 2, "<p>S</p>"), edit(3, "Lyon", 3, "<p>L</p>")] });
    const repo = await repository();
    await mkdir(repo.vault);
    for (const [name, content] of [["Paris.md", "Ours\n"], ["Guide", "A file\n"]] as const) await writeFile(path.join(repo.vault, name), content);
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "Ours");
    const before = await repo.git("rev-parse", "HEAD");
    const result = await importInto(repo, wiki.address);
    expect(result).toMatchObject({ written: 1, nameTaken: 2 });
    expect(await repo.note("Paris")).toBe("Ours\n");
    expect(await readFile(path.join(repo.vault, "Guide"), "utf8")).toBe("A file\n");
    expect(spawnSync("git", ["-C", repo.root, "merge-base", "--is-ancestor", before, "HEAD"]).status).toBe(0);
  });
});
