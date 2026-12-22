/** Files that come over with the articles, into a storage that keeps them in memory. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { importWiki, type FileStorage, type ImportOffer, type ImportOptions } from "../src/index";
import { fetchPublic } from "../src/public-fetch";
import { redirectTo, smallWiki, uploadPath, type Edit, type SmallWiki, type Upload } from "./wiki";

const exec = promisify(execFile);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const bytes = (text: string) => new TextEncoder().encode(text);
const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}T10:00:00Z`;
const edit = (id: number, title: string, n: number, html: string, more: Partial<Edit> = {}): Edit => ({ id, title, at: day(n), html, ...more });
const upload = (n: number, content: string, more: Partial<Upload> = {}): Upload => ({ at: day(n), bytes: bytes(content), ...more });
/** What a note writes for a file with these contents. Every image in the storage is 800 by 600. */
const media = (content: string, extension = "png") => `media:${sha256(bytes(content))}.${extension}${extension === "png" ? "#800x600" : ""}`;

/** A file as Parsoid renders it, `width` pixels wide in place of its own 800. */
const shown = (name: string, width = 250) => {
  const title = name.replaceAll(" ", "_");
  return `<img resource="./File:${title}" src="//small.example/images/thumb/${uploadPath(name)}/${width}px-${title}" width="${width}" data-file-width="800">`;
};
const figure = (name: string) => `<figure typeof="mw:File/Thumb"><a href="./File:${name.replaceAll(" ", "_")}" class="mw-file-description">${shown(name)}</a><figcaption>Shown</figcaption></figure>`;

/** The site's storage. `fails` says at which upload it stops answering. */
function storage({ limits = { image: 10, video: 50, file: 20 }, fails = Infinity, has = new Map<string, Uint8Array>(), removed = "" } = {}) {
  const sent: string[] = [];
  const site: FileStorage = {
    limits,
    settled: async (names) => new Set(names.filter((name) => has.has(name))),
    store: async ({ hash, bytes: content }) => {
      if (sent.length >= fails) throw new Error("no connection");
      const text = new TextDecoder().decode(content);
      if (text === removed) return { reference: media(text), removed: true };
      sent.push(text);
      if (text.startsWith("bad")) return { refused: "Upload a PNG." };
      const extension = text.startsWith("%PDF") ? "pdf" : "png";
      has.set(`${hash}.${extension}`, content);
      return { reference: `media:${hash}.${extension}${extension === "png" ? "#800x600" : ""}` };
    },
  };
  return { site, sent, has };
}

async function setUp(wiki: SmallWiki, mapping?: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "svartz-files-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = async (...args: string[]) =>
    (await exec("git", ["-C", root, "-c", "user.name=Local", "-c", "user.email=local@example.com", ...args], { maxBuffer: 1e8 })).stdout.trimEnd();
  await git("init", "-q", "-b", "main");
  const running = await smallWiki(wiki);
  const vault = path.join(root, "vault");
  const outside = `${root}.yaml`;
  if (mapping !== undefined) {
    await writeFile(outside, mapping);
    onTestFinished(() => rm(outside, { force: true }));
  }
  return {
    git, vault, address: running.address,
    /** Changes the mapping file for the next import. */
    remap: (text: string) => writeFile(outside, text),
    /** The files asked of the wiki, by name. */
    downloads: () => running.requests.filter(({ path: asked }) => asked.startsWith("/images/")).map(({ path: asked }) => asked.split("/").at(-1)!.replaceAll("_", " ")),
    note: (name: string) => readFile(path.join(vault, `${name}.md`), "utf8"),
    /** A note as each commit left it, oldest first. */
    versions: async (name: string) => {
      const commits = (await git("log", "--reverse", "--format=%H", "--", `vault/${name}.md`)).split("\n");
      return Promise.all(commits.map((commit) => git("show", `${commit}:vault/${name}.md`)));
    },
    /** Everything git holds, in commits no branch leads to as well. */
    everything: () => git("log", "--all", "--format=%an %ae %B", "-p"),
    run: (options: Partial<ImportOptions>) => importWiki({
      address: running.address, vault, history: true, accept: async () => true, ...(mapping !== undefined && { mapping: outside }), ...options,
    }),
  };
}

it("brings every file an article ever showed or linked to, once and in full, and leaves no address of one on the wiki", async () => {
  const names = ["Old.png", "Figure.png", "Icon.png", "Gallery.png", "Table.png", "Linked.png", "Paged.png", "Report.pdf", "Plain.png"];
  const site = storage();
  const last = edit(2, "Lyon", 4, figure("Figure.png"));
  const { run, note, versions, everything, downloads, address } = await setUp({
    uploads: Object.fromEntries(names.map((name) => [name, [upload(1, `${name.endsWith("pdf") ? "%PDF" : ""}${name}`, name.endsWith("pdf") ? { type: "application/pdf" } : {})]])),
    edits: [
      edit(1, "Paris", 2, figure("Old.png")),
      edit(1, "Paris", 3, [
        figure("Figure.png"), `<p>An ${shown("Icon.png", 20)} icon, <a rel="mw:MediaLink" resource="./Media:Linked.png" href="//small.example/images/${uploadPath("Linked.png")}">full size</a>, <a rel="mw:WikiLink" href="./File:Paged.png">its page</a></p>`,
        `<ul class="gallery"><li class="gallerybox">${shown("Gallery.png", 120)}<div class="gallerytext">One</div></li></ul>`,
        `<table><tbody><tr><td colspan="2">${shown("Table.png", 60)} <a href="./File:Figure.png">again</a></td></tr></tbody></table>`,
        `<p>${shown("Report.pdf", 120)}</p>`,
      ].join("")),
      last, edit(3, "Home", 5, figure("Figure.png")),
    ],
  });
  last.html += `<p><a rel="mw:ExtLink" href="${address}/images/${uploadPath("Plain.png")}">by address</a>, <a rel="mw:ExtLink" href="https://other.example/images/${uploadPath("Plain.png")}">another wiki's</a></p>`;
  const result = await run({ files: site.site });

  expect((await versions("Paris"))[0]).toContain(`![](${media("Old.png")})`);
  const paris = await note("Paris");
  expect(paris).toContain(`![](${media("Figure.png")})`);
  // The size in a reference is the one it's shown at.
  expect(paris).toContain(`An ![](${media("Icon.png").replace("800x600", "20x15")}) icon, [full size](${media("Linked.png")}), [its page](${media("Paged.png")})`);
  expect(paris).toContain(`> ![One](${media("Gallery.png")})`);
  expect(paris).toContain(`<img src="${media("Table.png")}" width="60"> <a href="${media("Figure.png")}">again</a>`);
  expect(paris).toContain(`![Report.pdf](${media("%PDFReport.pdf", "pdf")})`);
  expect(await note("Lyon")).toContain(media("Figure.png"));
  expect(await note("Lyon")).toContain(`[by address](${media("Plain.png")}), [another wiki's](https://other.example/images/${uploadPath("Plain.png")})`);
  expect(await note("File credits")).toMatch(/\[Figure\.png\].* Shown in \[\[Lyon\]\], \[\[Paris\]\], \[\[index\|Home\]\]\.\n/);
  expect(await everything()).not.toMatch(/(?:small\.example|127\.0\.0\.1:\d+)\/images/);
  expect([downloads().sort(), result!.files]).toEqual([[...names].sort(), { brought: names.length, bytes: expect.any(Number), staying: 0, missing: 0 }]);
});

it("says how many files there are, how large, and which don't fit, before it uploads or writes any", async () => {
  const site = storage({ limits: { image: 1 } });
  let offer: ImportOffer | undefined;
  const { run, downloads, git } = await setUp({
    uploads: {
      "A.png": [upload(1, "a", { size: 300 })], "B.png": [upload(1, "b", { size: 700 })], "Big.png": [upload(1, "c", { size: 5 * 1024 * 1024 })],
      "Film.webm": [upload(1, "d", { type: "video/webm" })], "Song.ogg": [upload(1, "e", { type: "application/ogg" })],
    },
    edits: [edit(1, "Paris", 2, ["A.png", "Big.png", "Film.webm", "Song.ogg", "Gone.png"].map(figure).join("")), edit(1, "Paris", 3, figure("B.png"))],
  });
  expect(await run({ files: site.site, accept: async (offered) => { offer = offered; return false; } })).toBeUndefined();

  expect(offer).toMatchObject({ edits: 2, files: { count: 2, bytes: 1000 } });
  expect(offer!.files!.staying).toEqual([
    { name: "Big.png", reason: "it's 5.0 MB, and the site takes images of up to 1 MB" },
    { name: "Film.webm", reason: "the site doesn't take videos" },
    { name: "Gone.png", reason: "the wiki doesn't have it" },
    { name: "Song.ogg", reason: "the site doesn't store application/ogg" },
  ]);
  expect([site.sent, downloads(), await git("for-each-ref")]).toEqual([[], [], ""]);
});

it("keeps the wiki's address for a file that can't come over, and reports each with its articles", async () => {
  const site = storage();
  const uploads = { "Bad.png": [upload(1, "bad")], "Song.ogg": [upload(1, "e", { type: "application/ogg" })], "Lost.png": [upload(1, "x")] };
  const wiki = { uploads, edits: [edit(1, "Paris", 2, Object.keys(uploads).map(figure).join(""))], intercept: ({ path: asked }: { path: string }) => (asked.endsWith("Lost.png") ? { status: 404, body: "" } : undefined) };
  const withFiles = await setUp(wiki), without = await setUp(wiki);
  const result = await withFiles.run({ files: site.site });
  await without.run({});

  expect(await withFiles.note("Paris")).toBe(await without.note("Paris"));
  expect(result!.files).toMatchObject({ brought: 0, staying: 3 });
  const report = await readFile(result!.report, "utf8");
  expect(report).toMatch(/## Files still on the wiki\n\n.+\n\n- Bad\.png: Upload a PNG\., in \[\[Paris\]\]\n- Song\.ogg: the site doesn't store application\/ogg, in \[\[Paris\]\]\n- Lost\.png: the wiki didn't deliver it, in \[\[Paris\]\]\n/);
});

describe("a file with several versions", () => {
  const versions = [upload(3, "first"), upload(6, "second", { user: "Linus", summary: "Sharper" })];

  it("shows in each edit as it was that day, and changes on the day its new version came, by its uploader", async () => {
    const { run, versions: noteVersions, git } = await setUp({
      uploads: { "Map.png": versions },
      // The first edit names the file before it was uploaded, as people often do.
      edits: [edit(1, "Paris", 2, figure("Map.png")), edit(1, "Paris", 4, `<p>More</p>${figure("Map.png")}`), edit(2, "Lyon", 7, figure("Map.png")), edit(1, "Paris", 8, `<p>Last</p>${figure("Map.png")}`)],
    });
    await run({ files: storage().site });

    const shows = (await noteVersions("Paris")).map((text) => (text.includes(media("first")) ? "first" : text.includes(media("second")) ? "second" : "none"));
    expect(shows).toEqual(["first", "first", "second", "second"]);
    expect(await git("log", "--reverse", "--format=%an %ad %s", "--date=short", "--", "vault/Paris.md")).toBe(
      ["Ada 2026-03-02 Create Paris", "Ada 2026-03-04 Edit Paris", "Linus 2026-03-06 Sharper", "Ada 2026-03-08 Edit Paris"].join("\n"));
  });

  it("changes in a later import on its day too when an edit after it took the file out", async () => {
    const uploads = { "Map.png": [versions[0]!] }, edits = [edit(1, "Paris", 4, figure("Map.png"))];
    const { run, versions: noteVersions } = await setUp({ uploads, edits });
    const { site } = storage();
    await run({ files: site });
    uploads["Map.png"].push(versions[1]!);
    edits.push(edit(1, "Paris", 8, "<p>No map</p>"));
    await run({ files: site });
    const all = await noteVersions("Paris");
    expect(all.map((text) => [media("first"), media("second")].findIndex((reference) => text.includes(reference)))).toEqual([0, 1, -1]);
  });

  it("shows no version wider in an infobox than the wiki does, though the one there now is small", async () => {
    const icon = shown("Map.png", 64).replace("800", "64");
    const { run, versions: noteVersions } = await setUp({
      uploads: { "Map.png": versions }, edits: [edit(1, "Paris", 4, `<aside class="portable-infobox"><figure class="pi-image">${icon}</figure></aside><p>${icon}</p>`)],
    });
    await run({ files: storage().site });
    expect((await noteVersions("Paris"))[0]).toContain(`![](${media("first").replace("800x600", "270x203")})\n\n![](${media("first")})`);
  });

  it("changes in a later import when only the file did, and in no note that changed here", async () => {
    const uploads = { "Map.png": [versions[0]!] };
    const site = storage();
    const { run, note, git, downloads } = await setUp({ uploads, edits: [edit(1, "Paris", 4, figure("Map.png")), edit(2, "Lyon", 4, figure("Map.png"))] });
    await run({ files: site.site });
    await writeFile(path.join(await git("rev-parse", "--show-toplevel"), "vault/Lyon.md"), `${await note("Lyon")}Ours\n`);
    await git("commit", "-qam", "Ours");
    const lyon = await note("Lyon");

    uploads["Map.png"].push(versions[1]!);
    expect((await run({ files: site.site }))!.files).toMatchObject({ brought: 1 });
    expect(await note("Paris")).toContain(media("second"));
    expect(await note("Lyon")).toBe(lyon);
    expect(await git("log", "-1", "--format=%an %s", "--", "vault/Paris.md")).toBe("Linus Sharper");
    expect(downloads()).toEqual(["Map.png", "Map.png"]);

    const head = await git("rev-parse", "HEAD");
    expect((await run({ files: site.site }))!.files).toMatchObject({ brought: 0 });
    expect(await git("rev-parse", "HEAD")).toBe(head);
  });
});

describe("importing again", () => {
  it("uploads only what's new, and again what the storage lost", async () => {
    const edits = [edit(1, "Paris", 2, figure("A.png"))];
    const site = storage();
    const { run, git } = await setUp({ uploads: { "A.png": [upload(1, "a")], "B.png": [upload(1, "b")] }, edits });
    await run({ files: site.site });
    edits.push(edit(1, "Paris", 3, `${figure("A.png")}${figure("B.png")}`));
    await run({ files: site.site });
    expect(site.sent).toEqual(["a", "b"]);

    // Such as after trying it out with local storage.
    const other = storage();
    const head = await git("rev-parse", "HEAD");
    let offer: ImportOffer | undefined;
    await run({ files: other.site, accept: async (offered) => { offer = offered; return true; } });
    expect([offer!.files, other.sent.sort(), await git("rev-parse", "HEAD")]).toEqual([{ count: 2, bytes: 2, staying: [], missing: [] }, ["a", "b"], head]);
  });

  it("knows a file again that got another name on the wiki", async () => {
    const uploads: Record<string, Upload[]> = { "Map.png": [upload(1, "a")] }, redirects: Record<string, string> = {};
    const { run, git } = await setUp({ uploads, redirects, edits: [edit(1, "Paris", 2, figure("Map.png"))] });
    const first = storage(), other = storage();
    await run({ files: first.site });
    const head = await git("rev-parse", "HEAD");
    [uploads["Paris map.png"], redirects["File:Map.png"]] = [uploads["Map.png"]!, "File:Paris map.png"];
    delete uploads["Map.png"];
    await run({ files: first.site });
    expect([first.sent, await git("rev-parse", "HEAD")]).toEqual([["a"], head]);
    await run({ files: other.site });
    expect(other.sent).toEqual(["a"]);
  });

  it("goes on where the storage stopped answering, with no commit that names a file it lacks", async () => {
    const names = ["A.png", "B.png", "C.png", "D.png"];
    const { run, everything, note, git } = await setUp({
      uploads: Object.fromEntries(names.map((name) => [name, [upload(1, name)]])), edits: [edit(2, "Lyon", 2, figure("A.png")), ...names.map((name, index) => edit(1, "Paris", index + 2, figure(name)))],
    });
    const has = new Map<string, Uint8Array>();
    const broken = storage({ fails: 2, has }), working = storage({ has });
    await expect(run({ files: broken.site })).rejects.toThrow(/storage didn't take C\.png: no connection/);
    for (const [, name] of (await everything()).matchAll(/media:([0-9a-f]{64}\.png)/g)) expect(has.has(name!)).toBe(true);

    expect(await git("for-each-ref", "refs/heads")).toBe("");
    await run({ files: working.site });
    expect([broken.sent, working.sent]).toEqual([["A.png", "B.png"], ["C.png", "D.png"]]);
    expect(await note("Paris")).toContain(media("D.png"));
    // Those that came over before the interruption are credited too, with the articles that show them by now.
    expect(await note("File credits")).toMatch(/\[D\.png\].* Shown in \[\[Paris\]\]/);
    expect(await note("File credits")).toMatch(/\[A\.png\].* Shown in \[\[Lyon\]\]/);
    for (const name of names) expect(await note("File credits")).toContain(`[${name}]`);
  });
});

it("shows a file that a moderator took down as the site does, never from the wiki, under any name", async () => {
  const uploads = { "Copy.png": [upload(1, "gone")], "Map.png": [upload(1, "fine")] };
  const site = storage({ removed: "gone" });
  const { run, note, everything } = await setUp({ uploads, edits: [edit(1, "Paris", 2, `${figure("Copy.png")}${figure("Map.png")}`)] });
  await run({ files: site.site });
  expect(await note("Paris")).toContain(media("gone"));
  uploads["Map.png"].push(upload(4, "gone"));
  const result = await run({ files: site.site });
  expect((await note("Paris")).split(media("gone"))).toHaveLength(3);
  expect(await everything()).not.toContain("/images/");
  expect(await readFile(result!.report, "utf8")).toMatch(/## Files missing here\n\n.+\n\n- Map\.png: a moderator of the site took it down, in \[\[Paris\]\]\n/);
});

it.each([["with history", true, /^A\.png$/], ["of the current text", false, /^[0-9a-f]{64}\.png$/]])("says which files are nowhere any more, in an import %s", async (_kind, history, named) => {
  const uploads: Record<string, Upload[]> = { "A.png": [upload(1, "a")] };
  const { run, git } = await setUp({ uploads, edits: [edit(1, "Paris", 2, figure("A.png"))] });
  await run({ files: storage().site, history });
  if (!history) {
    await git("add", "-A");
    await git("commit", "-qm", "All");
  }
  delete uploads["A.png"];
  let offer: ImportOffer | undefined;
  const result = await run({ files: storage().site, history, accept: async (offered) => { offer = offered; return true; } });
  expect(offer!.files!.missing).toEqual([{ name: expect.stringMatching(named), reason: expect.stringContaining("storage doesn't have it") }]);
  expect(await readFile(result!.report, "utf8")).toContain("## Files missing here");
});

it("changes only the articles asked for, whatever else got a new file", async () => {
  const uploads = { "A.png": [upload(1, "a")], "B.png": [upload(1, "b")] };
  const { run, note } = await setUp({ uploads, edits: [edit(1, "Paris", 2, figure("A.png")), edit(2, "Lyon", 2, figure("B.png"))] });
  await run({ files: storage().site });
  uploads["A.png"].push(upload(5, "a2"));
  uploads["B.png"].push(upload(5, "b2"));
  const other = storage(), paris = await note("Paris");
  await run({ files: other.site, only: ["Lyon"] });
  expect([await note("Paris"), other.sent.sort()]).toEqual([paris, ["b", "b2"]]);
  expect(await note("Lyon")).toContain(media("b2"));
});

it("brings a shared file's new version to every note in the end, though only one was asked for first", async () => {
  const uploads = { "Map.png": [upload(1, "first")] };
  const { run, note } = await setUp({ uploads, edits: [edit(1, "Paris", 2, figure("Map.png")), edit(2, "Lyon", 2, figure("Map.png"))] });
  const { site } = storage();
  await run({ files: site });
  uploads["Map.png"].push(upload(5, "second"));
  await run({ files: site, only: ["Lyon"] });
  expect(await note("Paris")).toContain(media("first"));
  await run({ files: site });
  expect([await note("Paris"), await note("Lyon")]).toEqual([expect.stringContaining(media("second")), expect.stringContaining(media("second"))]);
});

it("stores again what only older texts of the article asked for show, and nothing of others", async () => {
  const names = ["Shared.png", "Old.png", "New.png", "Other.png"];
  const { run } = await setUp({
    uploads: Object.fromEntries(names.map((name) => [name, [upload(1, name)]])),
    // Another article was the first to show the shared one.
    edits: [edit(2, "Lyon", 2, `${figure("Shared.png")}${figure("Other.png")}`), edit(1, "Paris", 3, `${figure("Shared.png")}${figure("Old.png")}`), edit(1, "Paris", 4, figure("New.png"))],
  });
  await run({ files: storage().site });
  const empty = storage();
  await run({ files: empty.site, only: ["Paris"] });
  expect(empty.sent.sort()).toEqual(["New.png", "Old.png", "Shared.png"]);
});

it("leaves words alone that look like something of the importer's own", async () => {
  const { run, note } = await setUp({ uploads: { "A.png": [upload(1, "a")] }, edits: [edit(1, "Paris", 2, `${figure("A.png")}<p>See <code>svartz-file:0</code></p>`)] });
  await run({ files: storage().site });
  expect(await note("Paris")).toContain("`svartz-file:0`");
});

it("stops a download that's larger than the wiki says", async () => {
  let sent = 0;
  const server = createServer((_request, response) => {
    const more = () => { while (!response.destroyed && response.write(Buffer.alloc(64 * 1024))) sent += 64 * 1024; };
    response.on("drain", more);
    more();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/endless`;
  await expect(fetchPublic(url, { headers: {}, signal: AbortSignal.timeout(5000) }, new URL(url).host, 1000)).rejects.toThrow(/larger/);
  expect(sent).toBeLessThan(20 * 1024 * 1024);
});

it("takes no file larger than the wiki says by a little, and still reads a longer answer that says why there's none", async () => {
  const site = storage();
  let isBusy = true;
  const { run, downloads } = await setUp({
    uploads: { "A.png": [upload(1, "a", { size: 1 })], "B.png": [upload(1, "bb", { size: 1 })] }, edits: [edit(1, "Paris", 2, `${figure("A.png")}${figure("B.png")}`)],
    intercept: ({ path: wanted }) => {
      if (!wanted.endsWith("A.png") || !isBusy) return undefined;
      isBusy = false;
      return { status: 503, headers: { "retry-after": "0" }, body: "Busy. ".repeat(100) };
    },
  });
  await run({ files: site.site });
  expect([site.sent, downloads()]).toEqual([["a"], ["A.png", "A.png", "B.png"]]);
});

it("knows what a held file held in a version past what the wiki lists at once", async () => {
  const site = storage();
  const old = (index: number) => ({ at: new Date(Date.UTC(2020, 0, 1) + index * 3_600_000).toISOString(), bytes: bytes(index === 0 ? "proof" : `v${index}`) });
  const { run, everything } = await setUp({
    uploads: { "Proof.png": Array.from({ length: 502 }, (_, index) => old(index)), "Other.png": [upload(1, "proof")], "Fine.png": [upload(1, "ok")] },
    edits: [edit(1, "Paris", 2, `${figure("Other.png")}${figure("Fine.png")}`)],
  }, "hold: [File:Proof.png, File:Fine.png]\n");
  await run({ files: site.site });
  expect(site.sent).toEqual([]);
  expect(await everything()).not.toContain(sha256(bytes("proof")));
});

it("keeps a held file on the wiki under every name, and its bytes under any other", async () => {
  const proof = "%PDF the proof";
  const pdf = { type: "application/pdf" };
  const site = storage();
  const { run, everything, downloads, note } = await setUp({
    uploads: {
      "Proof.pdf": [upload(1, "%PDF an earlier proof", pdf), upload(2, proof, pdf)], "Harmless.pdf": [upload(1, proof, pdf)], "Secret case map.png": [upload(1, "map")],
      "Was proof.png": [upload(1, "%PDF an earlier proof"), upload(2, "fine")], "Fine.png": [upload(1, "ok")],
    },
    redirects: { "File:Old proof.pdf": "File:Proof.pdf", "File:Other name.pdf": "File:Harmless.pdf" },
    edits: [
      edit(9, "Secret case", 1, figure("Proof.pdf")),
      edit(1, "Paris", 1, ["Proof.pdf", "Old proof.pdf", "Harmless.pdf", "Other name.pdf", "Secret case map.png", "Was proof.png", "Fine.png"].map(figure).join("")),
    ],
  }, "hold: [Secret case, File:Proof.pdf]\n");
  let offer: ImportOffer | undefined;
  const result = await run({ files: site.site, accept: async (offered) => { offer = offered; return true; } });

  expect([site.sent.sort(), downloads().sort()]).toEqual([["fine", "ok"], ["Fine.png", "Was proof.png"]]);
  const all = await everything();
  for (const content of [proof, "%PDF an earlier proof", "map"]) expect(all).not.toContain(sha256(bytes(content)));
  expect(all).not.toMatch(/(?:Old |Old_)?proof\.pdf|Harmless|Other.name/i);
  expect(await note("File credits")).not.toMatch(/Secret|Harmless|\.pdf/);
  expect(JSON.stringify(offer!.files!.staying)).not.toMatch(/\.pdf/);
  expect(await readFile(result!.report, "utf8")).toMatch(/- File:Proof\.pdf, linked from \[\[Paris\]\]/);
});

it("stops before it uploads or writes anything when a file has an editor's address in its name", async () => {
  const site = storage();
  const wiki = { uploads: { "Photo 203.0.113.7.png": [upload(1, "a", { user: "203.0.113.7", anon: true })], "Map.png": [upload(1, "b")] }, edits: [edit(1, "Paris", 2, `${figure("Map.png")}${figure("Photo 203.0.113.7.png")}`)] };
  const { run, git, downloads } = await setUp(wiki);
  await expect(run({ files: site.site })).rejects.toThrow(/Rename Photo Anonymous\.png on the wiki.*hold/);
  expect([site.sent, downloads(), await git("for-each-ref")]).toEqual([[], [], ""]);

  const held = await setUp(wiki, "hold: [File:Photo 203.0.113.7.png]\n");
  await held.run({ files: site.site });
  expect(site.sent).toEqual(["b"]);
});

it("credits each file's uploader with its page and licence, and nobody without an account by address", async () => {
  const licence = { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0" };
  const { run, note, everything } = await setUp({
    uploads: {
      "Map.png": [upload(1, "a", { licence }), upload(5, "b", { user: "Linus" })], "Photo.png": [upload(2, "c", { user: "203.0.113.7", anon: true, summary: "By 203.0.113.7" })],
    },
    edits: [edit(1, "Paris", 2, `${figure("Map.png")}${figure("Photo.png")}<p>Thanks 203.0.113.7</p>`)],
  });
  const result = await run({ files: storage().site });

  const credits = await note("File credits");
  expect(credits).toContain("\n- [Map.png](https://small.example/wiki/File:Map.png) by Grace, 1 March 2026, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0).\n");
  expect(credits).toContain("\n- [Map.png](https://small.example/wiki/File:Map.png) by Linus, 5 March 2026. Shown in [[Paris]].\n");
  expect(credits).toMatch(/\n- \[Photo\.png\]\(\S+\) by Anonymous, 2 March 2026\. Shown in \[\[Paris\]\]\.\n/);
  expect(`${await everything()}${await readFile(result!.report, "utf8")}`).not.toContain("203.0.113.7");
  expect(await note("Paris")).toContain(media("c"));
});

it("keeps credits as people corrected them, and adds only new ones", async () => {
  const edits = [edit(1, "Paris", 2, figure("A.png"))];
  const { run, note, git, vault } = await setUp({ uploads: { "A.png": [upload(1, "a")], "B.png": [upload(1, "b")] }, edits });
  const { site } = storage();
  await run({ files: site });
  await writeFile(path.join(vault, "File credits.md"), (await note("File credits")).replace("by Grace", "by Ada, who drew it"));
  await git("commit", "-qam", "Correct a credit");
  edits.push(edit(1, "Paris", 3, `${figure("A.png")}${figure("B.png")}`));
  await run({ files: site });
  expect(await note("File credits")).toMatch(/\n- \[A\.png\]\(\S+\) by Ada, who drew it, .*\n\n## B\n\n- \[B\.png\]\(\S+\) by Grace, .*\n$/);
});

it("adds an article that shows a credited file later to its credit, as somebody left it", async () => {
  const edits = [edit(1, "Paris", 2, `${figure("A.png")}${figure("B.png")}`)];
  const { run, note, git, vault } = await setUp({ uploads: { "A.png": [upload(1, "a")], "B.png": [upload(1, "b")] }, edits });
  const { site } = storage();
  await run({ files: site });
  await writeFile(path.join(vault, "File credits.md"), (await note("File credits")).replace(/(\[A\.png\]\S+ by) Grace(.*?) Shown in.*/, "$1 Ada$2 Hers."));
  await git("commit", "-qam", "Correct a credit");
  edits.push(edit(2, "Lyon", 3, `${figure("A.png")}${figure("B.png")}`));
  await run({ files: site });
  const credits = await note("File credits");
  expect(credits).toMatch(/\n- \[A\.png\]\S+ by Ada, 1 March 2026\. Hers\. Shown in \[\[Lyon\]\]\.\n/);
  expect(credits).toMatch(/\n- \[B\.png\]\S+ by Grace, 1 March 2026\. Shown in \[\[Paris\]\], \[\[Lyon\]\]\.\n$/);
});

describe("a picture in an infobox field", () => {
  const definition = '<image source="logo"/><data source="motto"><label>Motto</label></data><data source="site"><label>Site</label></data>';
  const template = `<p typeof="mw:Extension/infobox" data-mw='${JSON.stringify({ name: "infobox", body: { extsrc: definition } })}'></p>`;
  const boxOf = (parameters: Record<string, string>) => `<p typeof="mw:Extension/infobox mw:Transclusion" about="#mwt1" data-mw='${JSON.stringify({ parts: [{ template: {
    target: { wt: "Team", href: "./Template:Team" }, params: Object.fromEntries(Object.entries(parameters).map(([name, wt]) => [name, { wt }])),
  } }] })}'></p><aside class="portable-infobox" about="#mwt1"><h2 class="pi-title">T</h2></aside>`;
  const box = (name: string) => boxOf({ logo: shown(name), motto: "Onward" });
  const pages = { "Template:Team": template };
  const mapping = "infoboxes:\n  - template: Team\n    type: team\n    fields:\n      logo: { field: avatar, kind: media }\n      motto: { field: motto, kind: text }\n      site: { field: url, kind: url }\n";

  it.each([["with history", true], ["of the current text", false]])("comes over like any other, in an import %s", async (_kind, history) => {
    const uploads = { "Logo.png": [upload(1, "first")] };
    const { run, note, git } = await setUp({ uploads, pages: { "Template:Team": template }, edits: [edit(1, "Paris", 2, box("Logo.png"))] }, mapping);
    const { site } = storage();
    await run({ files: site, history });
    expect(await note("Paris")).toContain(`\navatar: "${media("first")}"\nmotto: "Onward"\n`);
    expect(await note("File credits")).toContain("Shown in [[Paris]]");
    if (!history) return;

    uploads["Logo.png"].push(upload(5, "second", { user: "Linus" }));
    await run({ files: site });
    expect(await note("Paris")).toContain(`\navatar: "${media("second")}"\n`);
    expect(await git("log", "-1", "--format=%an", "--", "vault/Paris.md")).toBe("Linus");
    const empty = storage();
    await run({ files: empty.site, only: ["Paris"] });
    expect(empty.sent.sort()).toEqual(["first", "second"]);
  });

  it("stays in its row when the field needs a web address, and comes over there", async () => {
    const pdf = [upload(1, "%PDF rules", { type: "application/pdf" })];
    const { run, note } = await setUp({ uploads: { "Rules.pdf": pdf }, pages, edits: [
      edit(1, "Paris", 2, boxOf({ motto: "Onward", site: `<a rel="mw:MediaLink" resource="./Media:Rules.pdf" href="//small.example/images/${uploadPath("Rules.pdf")}">the rules</a>` })),
      edit(2, "Lyon", 2, boxOf({ motto: "Onward", site: '<a rel="mw:WikiLink" href="./File:Rules.pdf">File:Rules.pdf</a>' })),
      edit(3, "Rome", 2, boxOf({ motto: "Onward", site: '<a rel="mw:ExtLink" href="https://team.example/">https://team.example/</a>' })),
    ] }, mapping);
    await run({ files: storage().site });
    for (const [name, label] of [["Paris", "the rules"], ["Lyon", "File:Rules.pdf"]] as const) {
      expect(await note(name)).toContain(`| Site | [${label}](${media("%PDF rules", "pdf")}) |`);
      expect(await note(name)).not.toMatch(/^url:/m);
    }
    expect(await note("Rome")).toContain('\nurl: "https://team.example/"\n');
  });

  it("stays in its row when it's a document, whose first page a field can't show", async () => {
    const { run, note } = await setUp({ uploads: { "Rules.pdf": [upload(1, "%PDF rules", { type: "application/pdf" })] }, pages, edits: [edit(1, "Paris", 2, box("Rules.pdf"))] }, mapping);
    const result = await run({ files: storage().site });
    expect(await note("Paris")).toContain(`![Rules.pdf](${media("%PDF rules", "pdf")})`);
    expect(await note("Paris")).not.toMatch(/^avatar:/m);
    expect(await readFile(result!.report, "utf8")).toContain("- avatar: Rules.pdf, in [[Paris]]");
  });

  it("leaves the words of a text field as the wiki shows them, without the name of a document or player beside them", async () => {
    const player = '<audio resource="./File:Hymn.ogg" controls=""><source src="//small.example/images/Hymn.ogg"></audio>';
    const { run, note } = await setUp({
      uploads: { "Rules.pdf": [upload(1, "%PDF rules", { type: "application/pdf" })], "Hymn.ogg": [upload(1, "la", { type: "application/ogg" })] }, pages,
      edits: [edit(1, "Paris", 2, boxOf({ motto: `Read the rules ${shown("Rules.pdf")}` })), edit(2, "Lyon", 2, boxOf({ motto: `Sing along ${player}` }))],
    }, mapping);
    const result = await run({ files: storage().site });
    expect(await note("Paris")).toContain('\nmotto: "Read the rules"\n');
    expect(await note("Paris")).toContain(`![Rules.pdf](${media("%PDF rules", "pdf")})`);
    expect(await note("Lyon")).toContain('\nmotto: "Sing along"\n');
    // The report still says what the field lacks.
    expect(await readFile(result!.report, "utf8")).toMatch(/- motto: Hymn\.ogg, in \[\[Lyon\]\]\n- motto: Rules\.pdf, in \[\[Paris\]\]/);
  });

  it("gets its new version though the mapping has no such field any more", async () => {
    const uploads = { "Logo.png": [upload(1, "first")] };
    const { run, note, remap } = await setUp({ uploads, pages, edits: [edit(1, "Paris", 2, box("Logo.png"))] }, mapping);
    const { site } = storage();
    await run({ files: site });
    await remap(mapping.replace("field: avatar", "field: portrait"));
    uploads["Logo.png"].push(upload(5, "second"));
    await run({ files: site });
    expect(await note("Paris")).toContain(`\navatar: "${media("second")}"\n`);
  });

  it("gets its new version in the text, and leaves a field that needs a web address as it is", async () => {
    const uploads: Record<string, Upload[]> = { "Map.png": [] };
    const edits: Edit[] = [];
    const { run: start, note, address: numbers } = await setUp({
      uploads, pages, edits, intercept: ({ path: wanted }) => (wanted === "/elsewhere/Map.png" ? { body: uploads["Map.png"]!.at(-1)!.bytes } : undefined),
    }, mapping);
    // Some wikis don't say where they keep their files, so nothing tells that this address is one.
    const address = numbers.replace("127.0.0.1", "localhost"), url = `${address}/elsewhere/Map.png`;
    const run = (options: Partial<ImportOptions>) => start({ address: `${address}/api.php`, ...options });
    uploads["Map.png"]!.push(upload(1, "first", { url }));
    edits.push(edit(1, "Paris", 2, `${boxOf({ site: `<a rel="mw:ExtLink" href="${url}">${url}</a>` })}${figure("Map.png")}`));
    const { site } = storage();
    await run({ files: site });
    expect(await note("Paris")).toContain(`\nurl: "${url}"\n`);
    uploads["Map.png"]!.push(upload(5, "second", { url }));
    await run({ files: site });
    expect(await note("Paris")).toContain(media("second"));
    expect(await note("Paris")).toContain(`\nurl: "${url}"\n`);
  });
});

describe("versions that came and went between two imports", () => {
  const setUpMap = async () => {
    const uploads = { "Map.png": [upload(1, "first")] }, edits = [edit(1, "Paris", 2, figure("Map.png"))];
    const site = await setUp({ uploads, edits });
    const { site: files } = storage();
    const run = () => site.run({ files });
    await run();
    return { uploads, edits, run, credit: async (uploader: string) => (await site.note("File credits")).split("\n").find((line) => line.includes(` by ${uploader}, `)) };
  };

  it("are each credited, and only the last one in the article that shows it", async () => {
    const { uploads, run, credit } = await setUpMap();
    uploads["Map.png"].push(upload(5, "second", { user: "Linus" }), upload(6, "third", { user: "Margaret" }));
    await run();
    expect(await credit("Linus")).toMatch(/, 5 March 2026\.$/);
    expect(await credit("Margaret")).toMatch(/, 6 March 2026\. Shown in \[\[Paris\]\]\.$/);
  });

  it("are credited in no article that dropped the file since", async () => {
    const { uploads, edits, run, credit } = await setUpMap();
    uploads["Map.png"].push(upload(5, "second", { user: "Linus" }));
    edits.push(edit(1, "Paris", 8, "<p>No map</p>"));
    await run();
    expect(await credit("Linus")).toMatch(/, 5 March 2026\.$/);
  });
});

describe("two files with the same content", () => {
  const twins = () => ({ "Ada's.png": [upload(1, "same", { user: "Ada" })], "Grace's.png": [upload(1, "same")] });
  const credit = (name: string, note: string) => new RegExp(`\\n- \\[${name}\\.png\\]\\S+ by \\w+, 1 March 2026\\. Shown in \\[\\[${note}\\]\\]\\.\\n`);

  it.each([["with history", true], ["of the current text", false]])("are credited each in the article that shows it, in an import %s", async (_kind, history) => {
    const { run, note } = await setUp({ uploads: twins(), edits: [edit(1, "Paris", 2, figure("Ada's.png")), edit(2, "Lyon", 2, figure("Ada's.png")), edit(2, "Lyon", 3, figure("Grace's.png"))] });
    const site = storage();
    await run({ files: site.site, history });
    expect(site.sent).toEqual(["same"]);
    expect(await note("File credits")).toMatch(credit("Ada's", "Paris"));
    expect(await note("File credits")).toMatch(credit("Grace's", "Lyon"));
  });

  it("are credited so when the second one comes later", async () => {
    const edits = [edit(1, "Paris", 2, figure("Ada's.png"))];
    const { run, note } = await setUp({ uploads: twins(), edits });
    const { site } = storage();
    await run({ files: site });
    edits.push(edit(2, "Lyon", 3, figure("Grace's.png")));
    await run({ files: site });
    expect(await note("File credits")).toMatch(credit("Ada's", "Paris"));
    expect(await note("File credits")).toMatch(credit("Grace's", "Lyon"));
  });

  /** The articles each version is credited in, by its file's name and uploader. */
  const credits = (note: string) => Object.fromEntries([...note.matchAll(/^- \[(.+?)\.png\]\S+ by (\w+), (.+?)\.(?: Shown in (.+)\.)?$/gm)]
    .map(([, name, who, when, shownIn = ""]) => [`${name}, ${who}, ${when}`, shownIn.replace(/[[\]]/g, "")]));

  it("are credited by the version an article shows, when it shows both and one was replaced", async () => {
    const uploads = twins();
    uploads["Ada's.png"].push(upload(5, "newer", { user: "Linus" }));
    const { run, note } = await setUp({ uploads, edits: [edit(1, "Paris", 2, `${figure("Ada's.png")}${figure("Grace's.png")}`)] });
    await run({ files: storage().site });
    expect(credits(await note("File credits"))).toEqual({ "Ada's, Ada, 1 March 2026": "", "Ada's, Linus, 5 March 2026": "Paris", "Grace's, Grace, 1 March 2026": "Paris" });
  });

  it("are credited so too when the replacement and an edit come in a later import", async () => {
    const uploads = twins(), edits = [edit(1, "Paris", 2, `${figure("Ada's.png")}${figure("Grace's.png")}`)];
    const { run, note } = await setUp({ uploads, edits });
    const { site } = storage();
    await run({ files: site });
    uploads["Ada's.png"].push(upload(5, "newer", { user: "Linus" }));
    edits.push(edit(1, "Paris", 6, `<p>More</p>${figure("Ada's.png")}${figure("Grace's.png")}`));
    await run({ files: site });
    expect(credits(await note("File credits"))).toEqual({ "Ada's, Ada, 1 March 2026": "Paris", "Ada's, Linus, 5 March 2026": "Paris", "Grace's, Grace, 1 March 2026": "Paris" });
  });

  it.each([["in one import", false], ["in a later one", true]])("are credited to the one an article shows after it switched, %s", async (_when, later) => {
    const edits = [edit(1, "Paris", 2, figure("Ada's.png")), edit(2, "Lyon", 2, figure("Grace's.png"))], change = edit(1, "Paris", 4, figure("Grace's.png"));
    const { run, note, git } = await setUp({ uploads: twins(), edits: later ? edits : [...edits, change] });
    const { site } = storage();
    await run({ files: site });
    if (later) {
      edits.push(change);
      await run({ files: site });
    }
    // What an earlier import credited was right for the text it brought.
    expect(credits(await note("File credits"))).toEqual({ "Ada's, Ada, 1 March 2026": later ? "Paris" : "", "Grace's, Grace, 1 March 2026": "Lyon, Paris" });
    const head = await git("rev-parse", "HEAD");
    await run({ files: site });
    expect(await git("rev-parse", "HEAD")).toBe(head);
  });

  it.each([["and nothing else changed", true], ["though the other one went", false]])("stay without a link that somebody took out, while the article still shows the file, %s", async (_what, keepsBoth) => {
    const edits = [edit(1, "Paris", 2, `${figure("Ada's.png")}${figure("Grace's.png")}`), edit(2, "Lyon", 2, figure("Grace's.png"))];
    const { run, note, git, vault } = await setUp({ uploads: twins(), edits });
    const { site } = storage();
    await run({ files: site });
    await writeFile(path.join(vault, "File credits.md"), (await note("File credits")).replace("[[Lyon]], [[Paris]]", "[[Lyon]]"));
    await git("commit", "-qam", "Paris only borrowed it");
    edits.push(edit(1, "Paris", 5, `<p>More</p>${keepsBoth ? figure("Ada's.png") : ""}${figure("Grace's.png")}`));
    await run({ files: site });
    expect(credits(await note("File credits"))).toEqual({ "Ada's, Ada, 1 March 2026": "Paris", "Grace's, Grace, 1 March 2026": "Lyon" });
  });

  it.each([["in one import", false], ["in a later one", true]])("are credited apart when a new version of one makes them the same, %s", async (_when, later) => {
    const uploads = { "Ada's.png": [upload(1, "ada", { user: "Ada" })], "Grace's.png": [upload(1, "grace")] };
    const { run, note } = await setUp({ uploads, edits: [edit(1, "Paris", 2, figure("Ada's.png")), edit(2, "Lyon", 2, figure("Grace's.png"))] });
    const { site } = storage();
    if (later) await run({ files: site });
    uploads["Ada's.png"].push(upload(5, "grace", { user: "Linus" }));
    await run({ files: site });
    expect(await note("Paris")).toContain(media("grace"));
    expect(credits(await note("File credits"))).toEqual({ "Ada's, Ada, 1 March 2026": later ? "Paris" : "", "Ada's, Linus, 5 March 2026": "Paris", "Grace's, Grace, 1 March 2026": "Lyon" });
  });

  it("leave a note for a person to look at when one of them got a new version", async () => {
    const uploads = twins(), edits = [edit(1, "Paris", 2, figure("Ada's.png")), edit(2, "Lyon", 2, figure("Grace's.png")), edit(3, "Rome", 2, figure("Ada's.png"))];
    const { run, note } = await setUp({ uploads, edits });
    const { site } = storage();
    await run({ files: site });
    uploads["Ada's.png"].push(upload(5, "newer", { user: "Ada" }));
    // An article with a new edit says itself which one it shows.
    edits.push(edit(3, "Rome", 6, `<p>More</p>${figure("Ada's.png")}`));
    const result = await run({ files: site });
    expect([await note("Rome"), await note("Lyon")]).toEqual([expect.stringContaining(media("newer")), expect.stringContaining(media("same"))]);
    expect(await readFile(result!.report, "utf8")).toMatch(/## Files to compare with the wiki\n\n.+\n\n- Ada's\.png: it has a newer version, and Grace's\.png had the same content, in \[\[Lyon\]\], \[\[Paris\]\]\n/);
  });
});

it("credits somebody who uploaded the same picture again", async () => {
  const uploads = { "Map.png": [upload(1, "same")] };
  const { run, note, git } = await setUp({ uploads, edits: [edit(1, "Paris", 2, figure("Map.png"))] });
  const { site } = storage();
  await run({ files: site });
  uploads["Map.png"].push(upload(5, "same", { user: "Linus" }));
  await run({ files: site });
  expect(await note("File credits")).toMatch(/\n- \[Map\.png\]\S+ by Grace, 1 March 2026\. Shown in \[\[Paris\]\]\.\n- \[Map\.png\]\S+ by Linus, 5 March 2026\. Shown in \[\[Paris\]\]\.\n$/);
  const head = await git("rev-parse", "HEAD");
  await run({ files: site });
  expect(await git("rev-parse", "HEAD")).toBe(head);
});

it("lists credits by letter, and puts later ones where they belong", async () => {
  const names = ["Bread.png", "Éclair.png", "Apple.png"], edits = [edit(1, "Paris", 2, names.map(figure).join(""))];
  const { run, note } = await setUp({ uploads: Object.fromEntries([...names, "2026 map.png", "Butter.png", "Cake.png"].map((name) => [name, [upload(1, name)]])), edits });
  const { site } = storage();
  const outline = async () => (await note("File credits")).split("\n").flatMap((line) => /^## (.+)$|^- \[(.+?)\]/.exec(line)?.slice(1).filter(Boolean) ?? []);
  await run({ files: site });
  expect(await outline()).toEqual(["A", "Apple.png", "B", "Bread.png", "E", "Éclair.png"]);
  edits.push(edit(1, "Paris", 3, ["2026 map.png", "Butter.png", "Cake.png"].map(figure).join("")));
  await run({ files: site });
  expect(await outline()).toEqual(["0–9", "2026 map.png", "A", "Apple.png", "B", "Bread.png", "Butter.png", "C", "Cake.png", "E", "Éclair.png"]);
  expect(await note("File credits")).not.toMatch(/\n\n\n/);
});

it("brings files with the current text alone too, each in its newest version", async () => {
  const site = storage();
  const { run, note } = await setUp({ uploads: { "Map.png": [upload(1, "first"), upload(9, "second")] }, edits: [edit(1, "Paris", 2, figure("Map.png"))] });
  expect(await run({ files: site.site, history: false })).toMatchObject({ files: { brought: 1, staying: 0 } });
  expect(site.sent).toEqual(["second"]);
  expect(await note("File credits")).not.toContain("|");
  expect(await note("Paris")).toContain(media("second"));
  expect(await note("File credits")).toContain("Shown in [[Paris]]");
});

it("asks no machine on this network for a file, whatever the wiki says its address is", async () => {
  const site = storage();
  const { run, note } = await setUp({
    uploads: { "A.png": [upload(1, "a", { url: "http://127.0.0.1:1/a.png" })], "B.png": [upload(1, "b", { url: "https://[::1]/b.png" })] }, edits: [edit(1, "Paris", 2, `${figure("A.png")}${figure("B.png")}`)],
  });
  expect(await run({ files: site.site })).toMatchObject({ files: { brought: 0, staying: 2 } });
  expect(await note("Paris")).not.toContain("media:");
});

it("follows no redirect to a machine on this network", async () => {
  let asked = 0;
  const inside = createServer((_request, response) => { asked++; response.end("a"); });
  await new Promise<void>((resolve) => inside.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => { inside.close(); });
  const { port } = inside.address() as AddressInfo;
  const { run } = await setUp({
    uploads: { "A.png": [upload(1, "a")], "B.png": [upload(1, "b", { url: `http://localhost:${port}/b.png` })] },
    edits: [edit(1, "Paris", 2, `${figure("A.png")}${figure("B.png")}`)],
    intercept: ({ path: wanted }) => (wanted.endsWith("A.png") ? { status: 302, headers: { location: `http://127.0.0.1:${port}/a.png` }, body: "" } : undefined),
  });
  expect(await run({ files: storage().site })).toMatchObject({ files: { brought: 0, staying: 2 } });
  expect(asked).toBe(0);
});

it("follows a redirect on the wiki's own server", async () => {
  const site = storage();
  const { run } = await setUp({
    uploads: { "A.png": [upload(1, "a")] }, edits: [edit(1, "Paris", 2, figure("A.png"))],
    intercept: ({ path: wanted, query }) => (wanted.endsWith("A.png") && !query.has("moved") ? { status: 301, headers: { location: `${wanted}?moved` }, body: "" } : undefined),
  });
  await run({ files: site.site });
  expect(site.sent).toEqual(["a"]);
});

it("leaves a file out of the note that becomes a redirect, and credits it still", async () => {
  const { run, note, git } = await setUp({
    uploads: { "Map.png": [upload(1, "first"), upload(5, "second")] },
    edits: [edit(1, "Paris", 2, figure("Map.png")), edit(1, "Paris", 3, redirectTo("Lyon")), edit(2, "Lyon", 2, "<p>Hi</p>")],
  });
  await run({ files: storage().site });
  expect(await note("File credits")).toMatch(/\[Map\.png\]\(\S+\) by Grace, 1 March 2026\.\n$/);
  expect(await git("log", "--format=%s")).not.toContain("Upload a new version");
});
