import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";

const run = promisify(execFile);
const CLI_ROOT = path.resolve(import.meta.dirname, "..");

/** A wiki with one article, under a licence of its own. */
async function wiki(): Promise<string> {
  const answers: [RegExp, unknown][] = [
    [/meta=siteinfo/, { query: {
      general: { sitename: "Tiny Wiki", server: "https://tiny.example", articlepath: "/wiki/$1", mainpage: "Home" },
      rightsinfo: { text: "CC BY-SA 4.0", url: "" }, namespaces: { 0: { id: 0, name: "", content: true } },
    } }],
    [/nonredirects/, { query: { pages: [{ pageid: 1, title: "Home", lastrevid: 1, length: 9, contentmodel: "wikitext" }] } }],
    [/allrevisions/, { query: { allrevisions: [{ pageid: 1, title: "Home", revisions: [
      { revid: 1, timestamp: "2026-03-01T10:00:00Z", user: "Ada", userid: 7, comment: "Start", sha1: "0" },
    ] }] } }],
    [/api\.php/, { query: {} }],
  ];
  const server = createServer((request, response) => {
    const answer = answers.find(([matches]) => matches.test(request.url!));
    response.end(answer ? JSON.stringify(answer[1]) : "<body><p>Welcome</p></body>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api.php`;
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
