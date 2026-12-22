/** A site's own plugin adds a field kind: a real standalone build of `fixtures/field-kinds`, opened in a browser. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runBuild } from "./helpers/build-process";

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");
const BUILD_TIMEOUT = 240_000;

let root: string;

/** A copy of the site with the packages a site installs, `svelte` not among them. */
async function site(name: string) {
  const directory = path.join(root, name);
  await cp(path.join(import.meta.dirname, "fixtures/field-kinds"), directory, { recursive: true });
  await mkdir(path.join(directory, "node_modules/@svartz"), { recursive: true });
  await symlink(path.join(workspaceRoot, "packages/core"), path.join(directory, "node_modules/@svartz/core"), "dir");
  await symlink(path.join(workspaceRoot, "themes/wiki"), path.join(directory, "node_modules/@svartz/theme-wiki"), "dir");
  return directory;
}

/** Moves the plugin's server module into a package of its own, which `exports` it as `atlas-server/api`. */
async function packServer(directory: string, exports: unknown) {
  const plugin = path.join(directory, "plugins/atlas/index.ts");
  await writeFile(plugin, (await readFile(plugin, "utf8")).replace('new URL("./server.ts", import.meta.url).href', '"atlas-server/api"'));
  const server = path.join(directory, "node_modules/atlas-server");
  await mkdir(server);
  await writeFile(path.join(server, "package.json"), JSON.stringify({ name: "atlas-server", type: "module", exports: { "./api": exports } }));
  await cp(path.join(directory, "plugins/atlas/server.ts"), path.join(server, "server.js"));
}

const build = (directory: string) =>
  runBuild([path.join(workspaceRoot, "packages/cli/dist/index.js"), "build", "--config", path.join(directory, "svartz.config.ts")], {
    cwd: directory,
    timeout: BUILD_TIMEOUT - 10_000,
  });

const failure = (directory: string) => build(directory).then(() => "", (error: { stderr?: string }) => error.stderr ?? "");

/** The files below `directory` that hold `text`. */
async function filesWith(directory: string, text: string) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  const found = await Promise.all(files.map(async ({ parentPath, name }) => {
    const file = path.join(parentPath, name);
    return (await readFile(file, "utf8")).includes(text) ? [file] : [];
  }));
  return found.flat();
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, "close");
  return port;
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "svartz-field-kinds-")));
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("a field kind from a site's own plugin", () => {
  it("renders on its pages and works in the browser, with none of the plugin's server or build code there", async () => {
    const directory = await site("works");
    // Only a server resolves `node`, so the browser build can't look this module up, and doesn't need to.
    await packServer(directory, { node: "./server.js" });
    await build(directory);
    const dist = path.join(directory, ".svartz/vaults/wiki/dist");

    const prerendered = await readFile(path.join(dist, "prerendered/rijksmuseum/index.html"), "utf8");
    expect(prerendered).toContain("Show on a map");
    expect(prerendered).toContain("Open since 1885-07-13");

    const client = path.join(dist, "client");
    expect(await filesWith(client, "Show on a map")).not.toEqual([]);
    expect(await filesWith(path.join(dist, "server"), "atlas-server-only-marker")).not.toEqual([]);
    for (const marker of ["atlas-server-only-marker", "atlas-build-hook-marker"]) expect(await filesWith(client, marker)).toEqual([]);

    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const server = spawn(process.execPath, [path.join(dist, "index.js")], { env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), ORIGIN: origin }, stdio: "ignore" });
    const browser = await chromium.launch();
    try {
      for (let attempt = 0; attempt < 100 && !(await fetch(origin).then(() => true, () => false)); attempt++) await sleep(100);
      const page = await browser.newPage();
      const requested: string[] = [];
      page.on("request", (request) => requested.push(path.basename(request.url())));
      await page.route("https://www.openstreetmap.org/**", (route) => route.fulfill({ body: "A map" }));
      await page.goto(`${origin}/rijksmuseum/`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Show on a map" }).click();
      expect(await page.getByTitle("Map of Rijksmuseum").getAttribute("src")).toMatch(/^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=4\.88/);

      // The kind's input waits for an editor, so it is in the site but not on a reader's page.
      const inputs = await filesWith(client, "Find it on the map");
      expect(inputs).not.toEqual([]);
      expect(requested).not.toEqual([]);
      expect(inputs.map((file) => path.basename(file)).filter((file) => requested.includes(file))).toEqual([]);

      await page.goto(`${origin}/lost/`);
      const infobox = page.getByRole("complementary", { name: "Summary of Lost" });
      expect(await infobox.getByRole("definition").innerText()).toBe("Behind the <b>old</b> mill");
      expect(await infobox.getByRole("button").count()).toBe(0);
    } finally {
      await browser.close();
      server.kill("SIGTERM");
      if (server.exitCode === null) await once(server, "exit");
    }
  }, BUILD_TIMEOUT);

  it("fails the build when two plugins register one kind, naming both", async () => {
    const directory = await site("twice");
    const config = path.join(directory, "svartz.config.ts");
    await writeFile(config, (await readFile(config, "utf8")).replace("[atlas()]", '[atlas(), { id: "globe", fieldKinds: atlas().fieldKinds }]'));
    expect(await failure(directory)).toContain('Plugins "atlas" and "globe" both register the field kind "place"');
  }, BUILD_TIMEOUT);

  it.each([
    ["path", "./server.ts"],
    ["package", "atlas-server/api"],
  ])("fails the build when a kind imports its plugin's server module, registered by %s", async (form, specifier) => {
    const directory = await site(`leaks-${form}`);
    if (form === "package") await packServer(directory, "./server.js");
    const kind = path.join(directory, "plugins/atlas/place.ts");
    await writeFile(kind, `import { SECRET } from "${specifier}";\n${(await readFile(kind, "utf8")).replace("An OpenStreetMap link", "${SECRET}").replace('"${SECRET} to a place"', "SECRET")}`);
    expect(await failure(directory)).toMatch(/Browser code imports .*server\.[jt]s, the server module of plugin "atlas"/);
  }, BUILD_TIMEOUT);
});
