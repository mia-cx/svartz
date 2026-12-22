import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import { describeOffer } from "../src/import";
import { describePlace, openFileStorage, storageConfig } from "../src/import-files";

const run = promisify(execFile);
const CLI_ROOT = path.resolve(import.meta.dirname, "..");

/** The smallest PNG, of one pixel. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** A wiki with one article, which shows one picture, under a licence of its own. */
async function wiki(): Promise<string> {
  const answers: [RegExp, unknown][] = [
    [/meta=siteinfo/, { query: {
      general: { sitename: "Tiny Wiki", server: "https://tiny.example", articlepath: "/wiki/$1", mainpage: "Home" },
      rightsinfo: { text: "CC BY-SA 4.0", url: "" }, namespaces: { 0: { id: 0, name: "", content: true }, 6: { id: 6, name: "File", content: false } },
    } }],
    [/nonredirects/, { query: { pages: [{ pageid: 1, title: "Home", lastrevid: 1, length: 9, contentmodel: "wikitext" }] } }],
    [/allrevisions/, { query: { allrevisions: [{ pageid: 1, title: "Home", revisions: [
      { revid: 1, timestamp: "2026-03-01T10:00:00Z", user: "Ada", userid: 7, comment: "Start", sha1: "0" },
    ] }] } }],
    [/imageinfo/, () => ({ query: { pages: [{ ns: 6, title: "File:Pixel.png", imageinfo: [{
      timestamp: "2026-02-01T10:00:00Z", user: "Ada", userid: 7, size: PIXEL.length, mime: "image/png", sha1: createHash("sha1").update(PIXEL).digest("hex"), url: `${origin()}/images/Pixel.png`,
    }] }] } })],
    [/api\.php/, { query: {} }],
  ];
  const origin = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const server = createServer((request, response) => {
    if (request.url === "/images/Pixel.png") return void response.end(PIXEL);
    const answer = answers.find(([matches]) => matches.test(request.url!));
    response.end(answer ? JSON.stringify(typeof answer[1] === "function" ? answer[1]() : answer[1])
      : '<body><p>Welcome <img resource="./File:Pixel.png" src="//tiny.example/images/Pixel.png" width="1"></p></body>');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => { server.closeAllConnections(); server.close(); });
  return `${origin()}/api.php`;
}

const svartzImport = async (vault: string, ...flags: string[]) =>
  // The importer is found from the project the command runs in, which here is the CLI's own folder.
  run(process.execPath, ["dist/index.js", "import", await wiki(), "--vault", vault, ...flags], { cwd: CLI_ROOT })
    .catch((error: { stdout: string; stderr: string; code: number }) => error);

async function folder(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "svartz-cli-import-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

it("shows the wiki's licence and imports only once it's accepted", async () => {
  const vault = await folder();
  const refused = await svartzImport(vault, "--no-history");
  expect(refused).toMatchObject({ code: 1, stdout: expect.stringContaining("CC BY-SA 4.0"), stderr: expect.stringContaining("--yes") });
  expect(await readdir(vault)).toEqual([]);

  const accepted = await svartzImport(vault, "--no-history", "--yes");
  expect(accepted.stdout).toContain("Imported 1 article");
  expect(await readFile(path.join(vault, "index.md"), "utf8")).toContain("Welcome");
});

it("commits each edit by its author unless told otherwise, and needs a repository for that", async () => {
  const vault = await folder();
  expect(await svartzImport(vault, "--yes")).toMatchObject({ code: 1, stderr: expect.stringMatching(/git init.*--no-history/s) });
  await run("git", ["-C", vault, "init", "-q"]);
  expect((await svartzImport(vault, "--yes")).stdout).toContain("Committed 1 edit");
  expect((await run("git", ["-C", vault, "log", "--format=%an: %s", "--", "index.md"])).stdout).toBe("Ada: Start\n");
});

it("fails when a note from elsewhere keeps an article back", async () => {
  const vault = await folder();
  await writeFile(path.join(vault, "index.md"), "Ours\n");
  expect(await svartzImport(vault, "--no-history", "--yes")).toMatchObject({ code: 1, stderr: expect.stringContaining("didn't come over") });
});

it("uploads files to the storage svartz dev uses, found through the site's config, and says when it leaves them", async () => {
  const root = await folder(), vault = path.join(root, "vault"), config = path.join(root, "svartz.config.mjs");
  const dist = (name: string) => JSON.stringify(path.resolve(CLI_ROOT, `../${name}/dist/index.js`));
  await mkdir(path.join(root, "node_modules"));
  await symlink(path.join(CLI_ROOT, "node_modules/wrangler"), path.join(root, "node_modules/wrangler"), "dir");
  await writeFile(path.join(root, "package.json"), '{ "type": "module" }');
  await writeFile(config, `import { auth } from ${dist("auth")};
import { media } from ${dist("plugin-media")};
export default { version: "1.0.0", vaults: [{
  id: "wiki", path: "vault", theme: "@svartz/theme-minimal",
  target: { type: "cloudflare-workers", d1_databases: [{ binding: "SVARTZ_DB", database_name: "wiki", database_id: "wiki-id" }], r2_buckets: [{ binding: "UPLOADS", bucket_name: "wiki-files" }] },
  plugins: [auth({ providers: { github: { clientId: "a", clientSecret: { env: "PRIVATE_SECRET" } } } }), media({ bucket: { env: "UPLOADS" } })],
}] };`);

  const without = await svartzImport(vault, "--no-history", "--config", config);
  expect(without.stdout).toContain("add --files site");
  const imported = await svartzImport(vault, "--no-history", "--yes", "--files", "local", "--config", config);
  expect(imported.stdout).toMatch(/1 file \(0\.0 MB\) to upload to the storage svartz dev uses.*Uploaded 1 file/s);
  const name = `${createHash("sha256").update(PIXEL).digest("hex")}.png`;
  expect(await readFile(path.join(vault, "index.md"), "utf8")).toContain(`(media:${name}#1x1)`);

  const { storage, close } = await openFileStorage("local", vault, config);
  try {
    expect([storage.limits, await storage.settled([name, `${"0".repeat(64)}.png`])]).toEqual([{ image: 10, video: 50, file: 20 }, new Set([name])]);
  } finally {
    await close();
  }
}, 60_000);

it("opens nothing on Cloudflare but the bucket and database the site deploys with", () => {
  const settings = {
    account_id: "account",
    d1_databases: [{ binding: "OTHER", database_id: "other" }, { binding: "SVARTZ_DB", database_name: "wiki", database_id: "wiki-id", preview_database_id: "preview" }],
    r2_buckets: [{ binding: "UPLOADS", bucket_name: "wiki-files", preview_bucket_name: "preview" }], routes: ["wiki.example/*"],
  };
  expect(storageConfig(settings, "UPLOADS", "site")).toEqual({
    name: "svartz-import", compatibility_date: expect.any(String), account_id: "account",
    d1_databases: [{ binding: "SVARTZ_DB", database_name: "wiki", database_id: "wiki-id", remote: true }],
    r2_buckets: [{ binding: "UPLOADS", bucket_name: "wiki-files", remote: true }],
  });
  expect(() => storageConfig({ ...settings, r2_buckets: [{ binding: "UPLOADS" }] }, "UPLOADS", "site")).toThrow("bucket_name");
  expect(() => storageConfig(settings, "MEDIA", "site")).toThrow("no R2 bucket as MEDIA");
});

it("names the bucket and the database before it asks, whether there's anything to upload or not", () => {
  const bindings = storageConfig({ d1_databases: [{ binding: "SVARTZ_DB", database_name: "wiki", database_id: "wiki-id" }], r2_buckets: [{ binding: "UPLOADS", bucket_name: "wiki-files" }] }, "UPLOADS", "site");
  const offer = { wiki: "Tiny Wiki", licence: { name: "CC BY-SA 4.0", url: "" }, articles: 1, held: 0, skipped: 0 };
  for (const count of [2, 0]) {
    expect(describeOffer({ ...offer, files: { count, bytes: 2_000_000, staying: [], missing: [] } }, "vault", describePlace(bindings, "site")))
      .toMatch(/to upload to the R2 bucket "wiki-files" on Cloudflare, listed in the D1 database "wiki" \(wiki-id\)\./);
  }
});
