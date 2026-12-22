import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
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
    [/nonredirects/, { query: { pages: [{ title: "Home", lastrevid: 1, length: 9, contentmodel: "wikitext" }] } }],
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

it("shows the wiki's licence and imports only once it's accepted", async () => {
  const address = await wiki();
  const vault = await mkdtemp(path.join(os.tmpdir(), "svartz-cli-import-"));
  onTestFinished(() => rm(vault, { recursive: true, force: true }));
  // The importer is found from the project the command runs in, which here is the CLI's own folder.
  const svartzImport = (...flags: string[]) =>
    run(process.execPath, ["dist/index.js", "import", address, "--vault", vault, ...flags], { cwd: CLI_ROOT });

  const refused = await svartzImport().catch((error: { stdout: string; stderr: string; code: number }) => error);
  expect(refused).toMatchObject({ code: 1, stdout: expect.stringContaining("CC BY-SA 4.0"), stderr: expect.stringContaining("--yes") });
  expect(await readdir(vault)).toEqual([]);

  const accepted = await svartzImport("--yes");
  expect(accepted.stdout).toContain("Imported 1 article");
  expect(await readFile(path.join(vault, "index.md"), "utf8")).toContain("Welcome");
});
