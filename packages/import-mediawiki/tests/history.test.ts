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
    expect(await repo.git("log", "-1", "--skip=1", "--format=%(trailers)")).toBe(
      "Imported-from: https://small.example/index.php?curid=1&oldid=3\nImported-into: vault\nImported-note: 1 Paris.md",
    );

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
      "https://small.example/rest.php/v1/page/Secret_case/html", "https://small.example/api/rest_v1/page/html/Old_case/1", "https://small.example/index.php/Secret_case",
      "https://small.example/api.php?action=query&amp;titles=Paris%7CSecret_case", "./Special:WhatLinksHere/Secret_case",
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

    const labels = Array.from({ length: 16 }, () => "label").join(" ");
    const note = await repo.note("Paris");
    expect(note).toContain(`\n${labels} address left out\n`);
    expect(note).toContain(`<td colspan="2">${labels} address left out</td>`);
    expect(note).not.toMatch(/case|proof/i);
    if (history) expect(await repo.everything()).not.toMatch(/(?:Secret|Old|Older|Draft)[ _]case|proof/i);
    // Only what was asked for counts, and what the article linked to is still listed as held.
    expect(result).toMatchObject({ written: 1, held: only.length > 0 ? 0 : 2 });
    const report = await readFile(result!.report, "utf8");
    expect(report).toMatch(/## Held\n\n.+\n\n- Secret case, linked from \[\[Paris\]\]\n- File:Proof 1.pdf, linked from \[\[Paris\]\]\n/);
    expect(report).not.toContain("Links to articles left out");
  });
});

it("names nothing held in an embedded page, or in an infobox the wiki won't render", async () => {
  const box = { template: { target: { wt: "Box", href: "./Template:Box" }, params: { where: { wt: "[[Secret case#Part|there]], [[Old case]], [[Lyon]]" }, logo: { wt: "[[File:Proof 1.pdf|thumb|Shown]]" } } } };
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
  const result = await importInto(repo, wiki.address, { mapping, history: false });
  const note = await repo.note("Paris");
  expect(await readFile(result!.report, "utf8")).toContain("- Secret case, linked from [[Paris]]\n- File:Proof 1.pdf, linked from [[Paris]]\n");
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

  it.each(["text", "user", "comment"] as const)("starts over when the wiki hid the %s of an edit since the interruption", async (hidden) => {
    const edits = [edit(1, "Paris", 1, "<p>Private text</p>", { user: "Private user", summary: "Private comment" }), ...[2, 3, 4].map((n) => edit(1, "Paris", n, `<p>${n}</p>`))];
    let down = true;
    const wiki = await smallWiki({ edits, intercept: ({ path: pathname }) => (down && pathname.endsWith("/revision/3/html")
      ? { status: 503, headers: { "retry-after": "999" }, body: "" } : undefined) });
    const repo = await repository();
    await expect(importInto(repo, wiki.address)).rejects.toThrow("busy");
    expect(await repo.git("log", "--all", "--format=%an %s", "-p")).toContain(`Private ${hidden}`);
    down = false;
    edits[0]!.hides = [hidden];
    await importInto(repo, wiki.address);
    expect(await repo.git("log", "--all", "--format=%an %s", "-p")).not.toContain(`Private ${hidden}`);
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

describe("nothing private in git", () => {
  const V4 = "203.0.113.7", V6 = "2001:DB8:0:0:0:0:0:7";

  it.each([["with history", true], ["of the current text", false]])("keeps addresses out of names %s", async (_kind, history) => {
    const lines: string[] = [];
    const wiki = await smallWiki({ edits: [
      edit(1, `Talk by ${V4}`, 1, `<p>One</p><link rel="mw:PageProp/Category" href="./Category:Edits_by_${V4}">`, { user: V4, anon: true }),
      edit(2, "Paris", 2, `<p><a rel="mw:WikiLink" href="./Talk_by_${V4}">it</a> <a rel="mw:WikiLink" href="./Category:Edits_by_${V4}">cat</a></p>`),
      edit(3, `Case ${V6}`, 3, redirectTo("Paris")),
      edit(4, `Nowhere ${V4}`, 3, redirectTo("Missing")),
      edit(5, "1.4.4.9", 4, "<p>A version</p>"),
      edit(6, `Broken ${V4}`, 4, "<p>B</p>"),
    ], intercept: ({ path: pathname }) => (pathname.endsWith("/revision/6/html") ? { status: 500, body: "" } : undefined) });
    const repo = await repository();
    const result = await importInto(repo, wiki.address, { history, onArticle: (title) => lines.push(title) });
    if (!history) await repo.git("add", "-A");
    const everything = [await repo.everything(), await repo.git("ls-files"), (await readdir(repo.vault)).join(), await readFile(result!.report, "utf8"), lines.join(), JSON.stringify(result)].join("\n");
    expect(everything).not.toMatch(/203[.-]0[.-]113|2001[:-]DB8/i);
    expect(await repo.note("Talk by Anonymous")).toContain('tags:\n  - "edits-by-anonymous"');
    expect(await repo.note("Paris")).toContain("[[Talk by Anonymous|it]] [cat](../tags/edits-by-anonymous/)");
    expect(await repo.note("Paris")).not.toContain("aliases");
    // A version is a fine name, in commits too.
    if (history) expect(await repo.log("%s", "--", "vault/1.4.4.9.md")).toEqual(["Create 1.4.4.9"]);
  });

  it.each([["with history", true], ["of the current text", false]])("keeps an address out whatever stands next to it %s", async (_kind, history) => {
    const forms = [`or...${V4}`, `v1.${V4}.2`, `x${V4}y`, `%25${V4}`, `203%2E0%2E113%2E7`, `a.${V6}.`, "id-2001-db8-0-0-0-0-0-7-x", "2001:db8::7.5"];
    const wiki = await smallWiki({ edits: [
      edit(1, "Paris", 1, "<p>One</p>", { user: V4, anon: true }), edit(1, "Paris", 2, "<p>Two</p>", { user: V6, anon: true }),
      ...[7, 8].map((end) => edit(end, `Case.203.0.113.${end}`, 3, "<p>C</p>", { user: `203.0.113.${end}`, anon: true })),
      edit(1, "Paris", 4, `<p>${forms.join(" ")}</p><pre>${forms.join("\n")}</pre><p><img src="https://files.example/Case.${V4}.png"></p>`, { user: `Fan.of.${V4}`, summary: `Added File:Case.${V4}.png` }),
    ] });
    const repo = await repository();
    const result = await importInto(repo, wiki.address, { history });
    if (!history) await repo.git("add", "-A");
    const everything = [await repo.everything(), await repo.git("log", "--all", "--format=%an %ae %s").catch(() => ""), await readFile(result!.report, "utf8")].join("\n");
    expect(everything).not.toMatch(/203(?:[.-]|%2E)?0(?:[.-]|%2E)?113|2001[:-]db8/i);
    // Two articles never end up in one note.
    expect((await readdir(repo.vault)).filter((name) => name.startsWith("Case"))).toHaveLength(2);
  });

  it.each([["with history", true], ["of the current text", false]])("keeps addresses of held articles out of text and code %s", async (_kind, history) => {
    const hidden = ["https://small.example/wiki/Secret_case", "https://small.example/rest.php/v1/page/Secret_case", "//small.example/tools/view/Secret%20case.html", "https://small.example/wiki/Secret_case."];
    const wiki = await smallWiki({ articles: { "Secret case": "<p>S</p>", Paris: `<pre>${hidden.join("\n")}</pre><p>${hidden.join(" ")} <a href="${hidden[2]}">tool</a></p>` } });
    const repo = await repository();
    const mapping = path.join((await repository()).root, "mapping.yaml");
    await writeFile(mapping, "hold: [Secret case]\n");
    const result = await importInto(repo, wiki.address, { mapping, history });
    expect(await repo.note("Paris")).not.toMatch(/secret/i);
    expect(await repo.note("Paris")).toContain(" tool\n");
    const report = await readFile(result!.report, "utf8");
    expect(report).toContain("- A link to the source wiki, in [[Paris]]: 1 time\n");
    expect(report).toContain("- [[Paris]], 1 link\n");
  });

  it("stops before it writes anything when a note got its name before the address in it was known", async () => {
    const edits = [edit(1, "2026-12345", 1, "<p>One</p>")];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    const before = await repo.git("rev-parse", "HEAD");
    edits.push(edit(1, "2026-12345", 2, "<p>Two</p>", { user: "~2026-12345", temp: true }));
    const problem = await importInto(repo, wiki.address).then(() => "", (error: Error) => error.message);
    expect(problem).toMatch(/Rename vault\/Anonymous\.md[\s\S]*curid=1/);
    expect(problem).not.toContain("12345");
    expect([await repo.git("rev-parse", "HEAD"), await repo.git("for-each-ref", "refs/svartz")]).toEqual([before, ""]);

    await repo.git("mv", "vault/2026-12345.md", "vault/A date.md");
    await repo.git("commit", "-qm", "Rename");
    expect(await importInto(repo, wiki.address)).toMatchObject({ updated: 1, changedHere: 0 });
    expect(await repo.note("A date")).toContain("Two");
  });

  it("isn't stopped by the name of another wiki's note", async () => {
    const first = await smallWiki({ articles: { "2026-12345": "<p>A date</p>" }, host: "other.example" });
    const second = await smallWiki({ edits: [edit(1, "Paris", 1, "<p>P</p>", { user: "~2026-12345", temp: true })] });
    const repo = await repository();
    await importInto(repo, first.address);
    expect(await importInto(repo, second.address)).toMatchObject({ written: 1 });
  });

  it("stops before it writes anything when the vault's folder has an editor's address in its name", async () => {
    const wiki = await smallWiki({ edits: [edit(1, "Paris", 1, "<p>One</p>", { user: V4, anon: true })] });
    const repo = await repository();
    const vault = path.join(repo.root, `from ${V4}`, "vault");
    const problem = await importInto(repo, wiki.address, { vault }).then(() => "", (error: Error) => error.message);
    expect(problem).toContain("from Anonymous/vault");
    expect(problem).not.toContain(V4);
    expect(await readdir(repo.root)).toEqual([".git"]);
    expect(await repo.git("for-each-ref")).toBe("");
  });

  it.each([
    ["edited", undefined], ["edited and another one's article went", "~2026-11111"],
  ])("starts over when somebody without an account %s since the interruption", async (_what, other) => {
    const edits = [edit(2, "2026-12345", 1, "<p>A date</p>"), edit(3, "Gone", 9, "<p>G</p>", other ? { user: other, temp: true } : {}), ...[1, 2, 3].map((n) => edit(1, "Paris", n, `<p>${n} 2026-12345</p>`))];
    let down = true;
    const wiki = await smallWiki({ edits, intercept: ({ path: pathname }) => (down && pathname.endsWith("/revision/4/html")
      ? { status: 503, headers: { "retry-after": "999" }, body: "" } : undefined) });
    const repo = await repository();
    await expect(importInto(repo, wiki.address)).rejects.toThrow("busy");
    down = false;
    if (other) edits[1]!.title = "User:Gone";
    edits.push(edit(1, "Paris", 5, "<p>5</p>", { user: "~2026-12345", temp: true }));
    await importInto(repo, wiki.address);
    expect(await repo.git("log", "--all", "--format=%s", "--name-only", "-p")).not.toContain("2026-12345");
  });

  it("brings no page from outside the articles, though one redirects to what was asked for", async () => {
    const wiki = await smallWiki({ edits: [edit(1, "Paris", 1, "<p>One</p>")], redirects: { "User:Ada": "Paris" },
      elsewhere: [edit(9, "User:Ada", 1, "<p>About me</p>"), edit(9, "User:Ada", 2, redirectTo("Paris"))] });
    const repo = await repository();
    expect(await importInto(repo, wiki.address, { only: ["Paris"] })).toMatchObject({ edits: { imported: 1 } });
    expect(await repo.everything()).not.toMatch(/About me|User:Ada/);
  });

  it.each([["with history", true], ["of the current text", false]])("keeps the report out of git %s, though an older one is in it", async (_kind, history) => {
    const wiki = await smallWiki({ articles: { Paris: "<p>One</p>", Secret: "<p>S</p>" } });
    const repo = await repository();
    // Outside a repository there was nothing to keep it out of.
    await rm(path.join(repo.root, ".git"), { recursive: true });
    await importInto(repo, wiki.address, { history: false });
    await repo.git("init", "-q", "-b", "main");
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "Everything");
    const old = await repo.note("Import report");

    const mapping = path.join((await repository()).root, "mapping.yaml");
    await writeFile(mapping, "hold: [Secret]\n");
    for (let run = 0; run < 2; run++) {
      const result = await importInto(repo, wiki.address, { history, mapping });
      expect(path.basename(result!.report)).toBe("Import report (2).md");
      expect(await readFile(result!.report, "utf8")).toContain("- Secret");
    }
    expect(await repo.note("Import report")).toBe(old);
    expect(await repo.git("status", "--porcelain")).toBe("");
  });
});

describe("what isn't held", () => {
  const link = (href: string) => `<a rel="mw:WikiLink" href="${href}">x</a>`;
  const imported = async (options: SmallWiki, hold: string, importing: Partial<ImportOptions> = {}) => {
    const wiki = await smallWiki(options);
    const repo = await repository();
    const mapping = path.join((await repository()).root, "mapping.yaml");
    await writeFile(mapping, `hold: ${hold}\n`);
    const result = await importInto(repo, wiki.address, { mapping, ...importing });
    return { repo, report: await readFile(result!.report, "utf8") };
  };

  it("comes over though its title differs from a held one only in case, when the wiki lists it", async () => {
    const options: SmallWiki = { edits: [
      edit(1, "Secret case", 1, "<p>S</p>"), edit(2, "Secret Case", 1, "<p>A film</p>", { user: "Grace" }), edit(3, "SECRET CASE", 1, redirectTo("Secret Case")),
      edit(4, "Paris", 2, `<p>${["./Secret_Case", "./SECRET_CASE", "./secret_case", "./sECRET_cASE"].map(link).join(" ")}</p>`),
    ] };
    const { repo } = await imported(options, "[Secret case]");
    expect(await repo.note("Secret Case")).toContain("A film");
    expect(await repo.note("Paris")).toMatch(/\n\[\[Secret Case\|x\]\] \[\[Secret Case\|x\]\] x x\n/);
    expect(await repo.log("%an", "--", "vault/Secret Case.md")).toEqual(["Grace", "Ada"]);
    // An import of one article doesn't know whether that other title is a page of its own, so it keeps it back and says so.
    const partial = await imported(options, "[Secret case]", { only: ["Paris"] });
    expect(await partial.repo.note("Paris")).toMatch(/\nx x x x\n/);
    expect(partial.report).toContain("- Secret case, linked from [[Paris]]");
  });

  it("keeps its links though an address has a held title in part of it", async () => {
    const addresses = ["https://en.wikipedia.org/wiki/Guide", "https://wiki.example/guide", "https://small.example/images/a/ab/Wiki.png"];
    const { repo } = await imported({ files: ["Guide"], articles: {
      Wiki: "<p>S</p>", Guide: "<p>S</p>", "Guide/Setup": "<p>Setup</p>", Paris: `<p>${link("./Guide/Setup")} ${addresses.map((href) => `<a href="${href}">y</a>`).join(" ")} ${link("./Guide/Setup#Wiki")} ${link("./Guide")}</p>`,
    } }, "[Wiki, Guide]");
    expect(await repo.note("Paris")).toContain(`\n[[Guide/Setup|x]] ${addresses.map((href) => `[y](${href})`).join(" ")} [[Guide/Setup#Wiki|x]] x\n`);
  });

  it("keeps an address on the wiki only when it's known where that leads, and counts the others", async () => {
    const kept = [
      "https://small.example/wiki/User:Ada", "https://small.example/images/a/ab/Map.png?20260101",
      "https://elsewhere.example/wiki/Secret?curid=1",
    ];
    const dropped = [
      "https://small.example/index.php?title=Lyon", "https://small.example/index.php?titles=Lyon&oldid=99", "https://small.example/?curid=1", "HTTPS://Small.Example/w/x/1",
      "https://small.example/wiki/Lyon?next=https://small.example/api.php", "https://small.example/wiki/Nowhere", "https://small.example/wiki/Special:Diff/2",
      "https://small.example/rest.php/v1/page/Lyon", "https://archive.example/2026/https://small.example/wiki/Lyon",
      "https://proxy.example/?to=https%253A%252F%252Fsmall%252Eexample%252Fwiki%252FLyon", "https://small.example/tool/Map.png?curid=1", "https://small.example/files/a/ab/Map.png", "https://small.example/images/..%2Fwiki/Lyon",
      "https://proxy.example/?to=%FF%73mall.example/wiki/Lyon",
    ];
    const links = (addresses: string[]) => addresses.map((address) => `<a rel="mw:ExtLink" href="${address.replaceAll("&", "&amp;")}">x</a>`).join(" ");
    const cell = `${link("./Category:Places")} <a rel="mw:WikiLink" class="new" href="./Nobody?action=edit&amp;redlink=1">x</a> ${links(kept)} ${links(dropped)}`;
    const options: SmallWiki = { articles: {
      Secret: "<p>S</p>", Lyon: "<p>L</p>", Paris: `<p><a href="https://small.example/wiki/Lyon#Part">x</a> ${link("./Special:Recent")} ${cell}</p><table><tbody><tr><td colspan="2">${cell}</td></tr></tbody></table>`,
    } };
    const { repo, report } = await imported(options, "[Secret]");
    const [text, table] = (await repo.note("Paris")).split("<table>");
    expect(text).toContain(`\n[[Lyon#Part|x]] x [x](https://small.example/wiki/Category:Places) [[Nobody|x]] ${kept.map((address) => `[x](${address})`).join(" ")} ${dropped.map(() => "x").join(" ")}\n`);
    expect([...table!.matchAll(/href="([^"]*)"/g)].map((match) => match[1])).toEqual(["https://small.example/wiki/Category:Places", ...kept]);
    expect(report).toMatch(/## Links to the source wiki left out\n\n.+\n\n- \[\[Paris\]\], 15 links\n/);
    // With nothing held, there's nothing to give away.
    const open = await imported(options, "[]");
    expect(await open.repo.note("Paris")).toContain(dropped[0]);
    expect(open.report).not.toContain("left out");
  });

  it.each(["/wiki/$1", "/$1", "/index.php/$1"])("takes no page for a file because of its ending, with articles at %s", async (articlePath) => {
    const at = (title: string) => `https://small.example${articlePath.replace("$1", title)}`;
    const files = ["https://small.example/images/a/ab/Map.png", "https://small.example/images/thumb/a/ab/Map.png/250px-Map.png?20260101"];
    const pages = [
      at("Secret_plan.pdf"), at("Secret_plan.pdf?20260101"), "https://small.example/Secret_plan.pdf", at("x/../Secret_plan.pdf"), at("x/%2E%2E/Secret_plan.pdf"), "https://small.example/index.php/Secret_plan.pdf", "https://small.example/INDEX.php/a/ab/Secret_plan.pdf",
      "https://small.example/rest.php/v1/page/Secret_plan.pdf", "https://small.example/api.php/x.png", "https://small.example/api/rest_v1/page/pdf/Secret_plan.pdf",
    ];
    const { repo } = await imported({ articlePath, articles: {
      "Secret plan.pdf": "<p>S</p>", Paris: `<p>${[...files, ...pages].map((address) => `<a rel="mw:ExtLink" href="${address}">x</a>`).join(" ")}</p>`,
    } }, "[Secret plan.pdf]");
    expect(await repo.note("Paris")).toContain(`\n${files.map((address) => `[x](${address})`).join(" ")} ${pages.map(() => "x").join(" ")}\n`);
  });

  it.each(["/wiki/$1", "/$1"])("keeps the link to an upload that a held article has the name of, with articles at %s", async (articlePath) => {
    const upload = "https://small.example/images/a/ab/Map.png";
    const { repo } = await imported({ articlePath, files: ["Map.png"], articles: { "Map.png": "<p>S</p>", Paris: `<p>${link("./Map.png")} <a href="${upload}">y</a></p>` } }, "[Map.png]");
    expect(await repo.note("Paris")).toContain(`\nx [y](${upload})\n`);
  });

  it.each(["/wiki/$1", "/$1"])("takes no held article for an upload because of its title, with articles at %s", async (articlePath) => {
    const at = (query: string) => `https://small.example${articlePath.replace("$1", "a/ab/Plan.png")}${query}`;
    const { repo } = await imported({ articlePath, articles: { "A/ab/Plan.png": "<p>S</p>", Paris: `<p><a href="${at("")}">x</a> <a href="${at("?20260101")}">x</a></p>` } }, "[A/ab/Plan.png]");
    expect(await repo.note("Paris")).toContain("\nx x\n");
  });

  it("keeps its summary though a word in it holds a held name, and counts the ones that go", async () => {
    const summaries = ["Rewrite the start", "Fix it", "Orbit", "Über-Paris", "About IT", "see: secret_CASE!", "修正IT記事", "東京都の件"];
    const { repo, report } = await imported({
      edits: [edit(1, "Secret case", 1, "<p>S</p>"), edit(2, "東京", 1, "<p>S</p>"), edit(3, "Paris", 1, "<p>P</p>"),
        ...summaries.map((summary, index) => edit(4, "Lyon", index + 2, `<p>${index}</p>`, { summary }))],
      redirects: { IT: "Secret case", "Ber-paris": "Secret case" },
    }, "[Secret case, 東京]");
    expect(await repo.log("%s", "--", "vault/Lyon.md")).toEqual([
      "Rewrite the start", "Fix it", "Orbit", "Über-Paris", "Edit Lyon", "Edit Lyon", "Edit Lyon", "Edit Lyon",
    ]);
    expect(report).toContain("4 edit summaries were left out");
  });
});

describe("a vault that's never wrong without saying so", () => {
  it("gives the licence a name no article has", async () => {
    const wiki = await smallWiki({ articles: { "Source licence": "<p>Theirs</p>" } });
    const repo = await repository();
    await mkdir(repo.vault);
    await writeFile(path.join(repo.vault, "Source licence.md"), "Ours\n");
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "Ours");
    await importInto(repo, wiki.address);
    expect(await repo.note("Source licence")).toBe("Ours\n");
    expect(await repo.note("Source licence (2)")).toContain("Theirs");
    expect(await repo.note("Source licence (3)")).toContain("states no licence");
  });

  /** An import of three edits that stops after the first, with the wiki to go on with. */
  async function interrupted(last: string) {
    const edits = [edit(1, "Paris", 1, "<p>Draft</p>"), edit(2, "Lyon", 2, "<p>Lyon</p>"), edit(1, "Paris", 3, "<p>Two</p>"), edit(1, "Paris", 4, last)];
    let failing: Record<string, number> = { "/revision/3/html": 503 };
    const wiki = await smallWiki({ edits, intercept: ({ path: pathname }) => {
      const status = Object.entries(failing).find(([end]) => pathname.endsWith(end))?.[1];
      return status === undefined ? undefined : { status, headers: { "retry-after": "999" }, body: "" };
    } });
    const repo = await repository();
    await expect(importInto(repo, wiki.address)).rejects.toThrow("busy");
    return { edits, wiki, repo, fail: (next: Record<string, number>) => { failing = next; } };
  }

  it.each([["text", "<p>Three</p>"], ["redirect", redirectTo("Lyon")]])("keeps an article off the branch until its latest %s can be read", async (_kind, last) => {
    const { wiki, repo, fail } = await interrupted(last);
    fail({ "/revision/4/html": 404 });
    const result = await importInto(repo, wiki.address);
    expect(result).toMatchObject({ written: 1, failed: 1 });
    expect(await repo.git("log", "--format=%s", "-p")).not.toMatch(/Draft|Two/);
    fail({});
    expect(await importInto(repo, wiki.address)).toMatchObject({ edits: { imported: 3 } });
    if (last.startsWith("<p>")) expect(await repo.note("Paris")).toContain("Three");
    else expect(await readdir(repo.vault)).not.toContain("Paris.md");
  });

  it("keeps an article off the branch when the wiki deleted it halfway", async () => {
    const { edits, wiki, repo, fail } = await interrupted("<p>Three</p>");
    fail({});
    // Revision numbers follow the list, so Lyon's edit has to keep its place.
    for (const made of edits) if (made.id === 1) Object.assign(made, { title: "User:Gone" });
    await importInto(repo, wiki.address);
    expect(await repo.git("log", "--format=%s", "-p")).not.toContain("Draft");
    expect(await repo.note("Lyon")).toContain("Lyon");
  });

  it("leaves an earlier text alone that was put back after the note moved", async () => {
    const edits = [edit(1, "Paris", 1, "<p>One</p>")];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    await mkdir(path.join(repo.vault, "cities"));
    await repo.git("mv", "vault/Paris.md", "vault/cities/Paris.md");
    await repo.git("commit", "-qm", "Move");
    const one = await repo.note("cities/Paris");
    edits.push(edit(1, "Paris", 2, "<p>Two</p>"));
    await importInto(repo, wiki.address);
    await writeFile(path.join(repo.vault, "cities/Paris.md"), one);
    await repo.git("commit", "-qam", "Put it back");
    edits.push(edit(1, "Paris", 3, "<p>Three</p>"));
    expect(await importInto(repo, wiki.address)).toMatchObject({ changedHere: 1, edits: { imported: 0 } });
    expect(await repo.note("cities/Paris")).toBe(one);
  });

  it("reports what changed or went here, though the wiki has nothing new for it", async () => {
    const edits = [edit(1, "Paris", 1, "<p>One</p>"), edit(2, "Lyon", 1, "<p>L</p>"), edit(3, "Nice", 1, "<p>N</p>")];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    await writeFile(path.join(repo.vault, "Paris.md"), (await repo.note("Paris")).replace("One", "Ours"));
    await rm(path.join(repo.vault, "Lyon.md"));
    await repo.git("commit", "-qam", "Ours");
    edits.push(edit(3, "Nice", 5, "<p>N2</p>"));
    const result = await importInto(repo, wiki.address);
    expect(result).toMatchObject({ changedHere: 2, withheld: 0, existing: 0, updated: 1 });
    expect(await readFile(result!.report, "utf8")).toMatch(/## Changed here\n\n.+\n\n- Paris\n- Lyon, deleted here\n/);
    edits.push(edit(1, "Paris", 6, "<p>Theirs</p>"));
    const next = await importInto(repo, wiki.address);
    expect(next).toMatchObject({ changedHere: 2, withheld: 1 });
    expect(await readFile(next!.report, "utf8")).toContain("- Paris, with 1 newer edit on the wiki\n");
  });

  it("finishes only on the branch it started on", async () => {
    const wiki = await smallWiki({ edits: [edit(1, "Paris", 1, "<p>One</p>")] });
    const repo = await repository();
    await repo.git("commit", "-q", "--allow-empty", "-m", "Start");
    const start = await repo.git("rev-parse", "HEAD");
    await repo.git("switch", "-qc", "migration");
    await expect(importInto(repo, wiki.address, { accept: async () => { await repo.git("switch", "-q", "main"); return true; } })).rejects.toThrow(/migration/);
    expect(await repo.git("rev-parse", "main", "migration")).toBe(`${start}\n${start}`);
    await repo.git("switch", "-q", "migration");
    wiki.requests.length = 0;
    expect(await importInto(repo, wiki.address)).toMatchObject({ edits: { imported: 1 } });
    expect(wiki.requests.map((request) => request.path)).not.toContain("/rest.php/v1/revision/1/html");
    expect(await repo.git("rev-parse", "main")).toBe(start);
  });
});

describe("reruns", () => {
  it("bring everything to a second vault in the same repository", async () => {
    const edits = [edit(1, "Paris", 1, "<p>One</p>"), edit(2, "City", 2, redirectTo("Paris"))];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    const second = path.join(repo.root, "second");
    await importInto(repo, wiki.address);
    expect(await importInto(repo, wiki.address, { vault: second })).toMatchObject({ written: 1, edits: { imported: 2 } });
    expect(await readFile(path.join(second, "Paris.md"), "utf8")).toBe(await repo.note("Paris"));
    for (const vault of [repo.vault, second]) expect(await importInto(repo, wiki.address, { vault })).toMatchObject({ existing: 1, changedHere: 0, edits: { imported: 0 } });
  });

  it.each([["with history", true], ["of the current text", false]])("link no category that only another wiki's article is in %s", async (_kind, history) => {
    const first = await smallWiki({ articles: { Lyon: '<p>L</p><link rel="mw:PageProp/Category" href="./Category:Rare">' } });
    const second = await smallWiki({ articles: { Rome: '<p><a rel="mw:WikiLink" href="./Category:Rare">rare</a></p>' }, host: "other.example" });
    const repo = await repository();
    await importInto(repo, first.address);
    await importInto(repo, second.address, { history });
    expect(await repo.note("Rome")).toContain("[rare](https://other.example/wiki/Category:Rare)");
  });

  it("know the wiki again when it gives its articles shorter addresses", async () => {
    const rare = '<link rel="mw:PageProp/Category" href="./Category:Rare">', link = '<a rel="mw:WikiLink" href="./Category:Rare">rare</a>';
    const edits = [edit(1, "Paris", 1, `<p>${link}</p>`), edit(2, "Lyon", 1, `<p>L</p>${rare}`)];
    const options: SmallWiki = { edits, articlePath: "/index.php?title=$1" };
    const repo = await repository();
    await importInto(repo, (await smallWiki(options)).address);
    edits.push(edit(2, "Lyon", 2, "<p>L</p>"));
    await importInto(repo, (await smallWiki(options)).address);
    edits.push(edit(1, "Paris", 3, "<p>New</p>"));
    expect(await importInto(repo, (await smallWiki({ edits })).address)).toMatchObject({ updated: 1, changedHere: 0 });
    expect((await readdir(repo.vault)).filter((name) => name.startsWith("Source"))).toHaveLength(1);
  });

  it("move a redirect in the edit that moved it, whatever else came in", async () => {
    const edits = [edit(1, "Paris", 1, "<p>P</p>"), edit(2, "Lyon", 1, "<p>L</p>"), edit(3, "City", 2, redirectTo("Paris"), { user: "Maker" })];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    edits.push(edit(4, "Town", 3, redirectTo("Paris"), { user: "Other" }), edit(3, "City", 4, redirectTo("Lyon"), { user: "Grace" }));
    const fresh = await repository();
    for (const each of [repo, fresh]) {
      await importInto(each, wiki.address);
      const last = (name: string) => each.git("log", "-2", "--format=%an %s", "-S\"City\"", "--", `vault/${name}.md`);
      expect(await last("Lyon")).toBe("Grace Redirect City to Lyon");
      expect(await last("Paris")).toBe("Grace Redirect City to Lyon\nMaker Redirect City to Paris");
      expect(await each.note("Paris")).toContain('aliases:\n  - "Town"\n');
    }
  });

  it("keep a redirect with its maker when its article was renamed since", async () => {
    const wiki = await smallWiki({ edits: [
      edit(1, "New", 1, "<p>N</p>"), edit(2, "City", 2, redirectTo("Old"), { user: "Maker" }), edit(3, "Old", 3, redirectTo("New"), { user: "Mover" }),
    ] });
    const repo = await repository();
    await importInto(repo, wiki.address);
    expect(await repo.log("%an %s", "--", "vault/New.md")).toEqual(["Ada Create New", "Maker Redirect City to New", "Mover Redirect Old to New"]);
  });

  it("credit a redirect to an article that became a redirect itself, and the edit that took it along", async () => {
    const edits = [edit(1, "New Town", 1, "<p>N</p>"), edit(2, "Old Town", 1, "<p>O</p>"), edit(3, "Town", 2, redirectTo("Old Town"), { user: "Maker" })];
    const wiki = await smallWiki({ edits });
    const early = await repository(), late = await repository();
    await importInto(early, wiki.address);
    edits.push(edit(4, "Village", 3, redirectTo("Old Town"), { user: "Other" }), edit(2, "Old Town", 4, redirectTo("New Town"), { user: "Mover" }));
    for (const repo of [early, late]) {
      await importInto(repo, wiki.address);
      expect(await repo.log("%an %s", "--", "vault/Old Town.md")).toEqual([
        "Ada Create Old Town", "Maker Redirect Town to Old Town", "Other Redirect Village to Old Town", "Mover Redirect Old Town to New Town",
      ]);
      expect(await repo.log("%an", "--", "vault/New Town.md")).toEqual(["Ada", "Mover"]);
      expect(await repo.note("New Town")).toContain('aliases:\n  - "Old Town"\n  - "Town"\n  - "Village"\n');
    }
  });

  it("give an article the names of the redirects that were there first, though it's a redirect today", async () => {
    const wiki = await smallWiki({ edits: [
      edit(1, "New Town", 1, "<p>N</p>"), edit(2, "Town", 2, redirectTo("Old Town"), { user: "Maker" }),
      edit(3, "Old Town", 3, "<p>O</p>", { user: "Builder" }), edit(3, "Old Town", 4, redirectTo("New Town"), { user: "Mover" }),
    ] });
    const repo = await repository();
    await importInto(repo, wiki.address);
    const at = async (author: string, name: string) => repo.git("show", `${await repo.git("log", "--format=%H", `--author=${author}`)}:vault/${name}.md`);
    expect(await at("Builder", "Old Town")).toContain('aliases:\n  - "Town"\n');
    expect(await at("Builder", "New Town")).not.toContain("aliases");
    expect(await repo.note("New Town")).toContain('aliases:\n  - "Old Town"\n  - "Town"\n');
  });

  it("keep the names of redirects to redirects when only their article is imported again", async () => {
    const edits = [edit(1, "Lyon", 1, "<p>L</p>"), edit(2, "City", 2, redirectTo("Lyon")), edit(3, "Town", 3, redirectTo("City"))];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    edits.push(edit(1, "Lyon", 4, "<p>New</p>"));
    await importInto(repo, wiki.address, { only: ["Lyon"] });
    expect(await repo.note("Lyon")).toMatch(/aliases:\n  - "City"\n  - "Town"\n[\s\S]*New/);
  });

  it("find a name for a redirect below a file", async () => {
    const wiki = await smallWiki({ edits: [edit(1, "Paris", 1, "<p>P</p>"), edit(2, "Guide/Old", 1, "<p>Once</p>"), edit(2, "Guide/Old", 2, redirectTo("Paris"))] });
    const repo = await repository();
    await mkdir(repo.vault);
    await writeFile(path.join(repo.vault, "Guide"), "Mine\n");
    await repo.git("add", ".");
    await repo.git("commit", "-qm", "Mine");
    await importInto(repo, wiki.address);
    expect(await repo.log("%s", "--", "vault/Guide (2)/Old.md")).toEqual(["Create Guide/Old", "Redirect Guide/Old to Paris"]);
    expect(await readFile(path.join(repo.vault, "Guide"), "utf8")).toBe("Mine\n");
  });

  it("tell two wikis in one vault apart, though both number their pages from 1", async () => {
    const rare = '<link rel="mw:PageProp/Category" href="./Category:Rare">', link = '<a rel="mw:WikiLink" href="./Category:Rare">rare</a>';
    const first = [edit(1, "Paris", 1, `<p>${link}</p>`), edit(2, "Lyon", 1, `<p>L</p>${rare}`)];
    const second = [edit(1, "Rome", 2, "<p>R</p>"), edit(2, "Milan", 3, "<p>M</p>")];
    const wikis = [await smallWiki({ edits: first }), await smallWiki({ edits: second, host: "other.example" })];
    const repo = await repository();
    await importInto(repo, wikis[0]!.address);
    // Its last commit is the importer's own, and writes to page 1.
    first.push(edit(2, "Lyon", 4, "<p>L</p>"));
    await importInto(repo, wikis[0]!.address);
    expect(await repo.note("Paris")).toContain("wiki/Category:Rare)");
    expect(await importInto(repo, wikis[1]!.address)).toMatchObject({ written: 2, changedHere: 0, edits: { imported: 2 } });
    for (const { address } of wikis) expect(await importInto(repo, address)).toMatchObject({ existing: 2, changedHere: 0, edits: { imported: 0 } });
    first.push(edit(1, "Paris", 5, "<p>New</p>"));
    expect(await importInto(repo, wikis[0]!.address)).toMatchObject({ updated: 1, changedHere: 0, edits: { imported: 1 } });
  });

  it("move a redirect's name to the note it leads to now, through other redirects too", async () => {
    const edits = [edit(1, "Lyon", 1, "<p>L</p>"), edit(2, "Paris", 1, "<p>P</p>"), edit(3, "Capital", 2, redirectTo("Lyon")), edit(4, "Main city", 2, redirectTo("Capital"))];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    expect(await repo.note("Lyon")).toContain('aliases:\n  - "Capital"\n  - "Main city"\n');
    edits.push(edit(3, "Capital", 5, redirectTo("Paris"), { user: "Grace" }));
    await importInto(repo, wiki.address);
    expect(await repo.note("Lyon")).not.toContain("aliases");
    expect(await repo.note("Paris")).toContain('aliases:\n  - "Capital"\n  - "Main city"\n');
    expect(await repo.git("log", "-1", "--format=%an", "--", "vault/Lyon.md")).toBe("Grace");
  });

  it("link no category that lost its last article, from notes nobody edited either", async () => {
    const rare = '<link rel="mw:PageProp/Category" href="./Category:Rare_things">';
    const link = '<a rel="mw:WikiLink" href="./Category:Rare_things">rare</a>';
    const edits = [edit(1, "Paris", 1, `<p>${link}</p>${rare}`), edit(2, "Lyon", 1, `<p>${link}</p><table><tbody><tr><td colspan="2">${link}</td></tr></tbody></table>`)];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    expect(await repo.note("Lyon")).toContain("](../tags/rare-things/)");
    edits.push(edit(1, "Paris", 5, `<p>${link}</p>`));
    await importInto(repo, wiki.address);
    for (const name of ["Paris", "Lyon"]) {
      expect(await repo.note(name)).not.toContain("tags/rare");
      expect(await repo.note(name)).toContain("[rare](https://small.example/wiki/Category:Rare_things)");
    }
    expect(await repo.note("Lyon")).toContain('<a href="https://small.example/wiki/Category:Rare_things">');
    expect(await importInto(repo, wiki.address)).toMatchObject({ existing: 2, changedHere: 0, edits: { imported: 0 } });
  });

  it("leave text that only looks like a link to a category as it is", async () => {
    const rare = '<link rel="mw:PageProp/Category" href="./Category:Rare">';
    const shown = "[rare](../tags/rare/) [odd](../tags/%zz/)";
    const edits = [edit(1, "Paris", 1, `<p>P</p>${rare}`), edit(2, "Lyon", 1, `<pre>${shown}</pre><p><code>${shown}</code> and ${shown}</p>`)];
    const wiki = await smallWiki({ edits });
    const repo = await repository();
    await importInto(repo, wiki.address);
    const before = await repo.note("Lyon");
    expect(before.split("(../tags/rare/)")).toHaveLength(4);
    edits.push(edit(1, "Paris", 5, "<p>P</p>"));
    await importInto(repo, wiki.address);
    expect(await repo.note("Lyon")).toBe(before);
  });

  it.each([["with history", true], ["of the current text", false]])("link no category that only a note of one's own has as a tag %s, since that may be private", async (_kind, history) => {
    const wiki = await smallWiki({ articles: { Paris: '<p><a rel="mw:WikiLink" href="./Category:Roadmap">plans</a></p>' } });
    const repo = await repository();
    await mkdir(repo.vault);
    await writeFile(path.join(repo.vault, "Plans.md"), "---\nprivate: true\ntags: [roadmap]\n---\n\nSoon\n");
    await repo.git("add", ".");
    await repo.git("commit", "-qm", "Plans");
    await importInto(repo, wiki.address, { history });
    expect(await repo.note("Paris")).toContain("[plans](https://small.example/wiki/Category:Roadmap)");
  });

  it("keep another import's progress when the offer is declined", async () => {
    const edits = [1, 2, 3].map((n) => edit(1, "Paris", n, `<p>${n}</p>`)).concat(edit(2, "Secret", 1, "<p>S</p>"));
    let down = true;
    const wiki = await smallWiki({ edits, intercept: ({ path: pathname }) => (down && pathname.endsWith("/revision/2/html")
      ? { status: 503, headers: { "retry-after": "999" }, body: "" } : undefined) });
    const repo = await repository();
    await expect(importInto(repo, wiki.address)).rejects.toThrow("busy");
    down = false;
    const mapping = path.join((await repository()).root, "mapping.yaml");
    await writeFile(mapping, "hold: [Secret]\n");
    expect(await importInto(repo, wiki.address, { mapping, accept: async () => false })).toBeUndefined();
    wiki.requests.length = 0;
    await importInto(repo, wiki.address);
    expect(wiki.requests.map((request) => request.path)).not.toContain("/rest.php/v1/revision/1/html");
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
