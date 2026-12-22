import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runStages, STAGE_NAMES, type PluginContext, type ProcessedFile, type ResolvedConfig } from "@svartz/core";
import { createCorePlugins } from "@svartz/plugins";
import createWiki from "@svartz/theme-wiki";
import { createHostIndexSource, createHostRegistrySource, deploymentBasePath, getGeneratedHostIndexPath, getGeneratedHostRegistryPath, getGeneratedHostStylesPath, readHostAdapterName, svelteKitPaths } from "../src/host-registry";

const vault = (id: string, mountPath: string): ResolvedConfig => ({
  version: "1.0.0",
  id,
  path: `/workspace/${id}`,
  outDir: `/workspace/.svartz/vaults/${id}/dist`,
  mountPath,
  include: [],
  exclude: [],
  linkResolution: "closest",
  theme: { base: "@svartz/theme-minimal" },
  site: { title: id, url: "https://example.test" },
  frontmatter: {
    titleField: "title", descriptionField: "description", tagsField: "tags",
    aliasesField: "aliases", createdAtField: "created_at", updatedAtField: "updated_at",
    publishedField: "published_at",
  },
  target: { type: "host" },
  plugins: [],
});

describe("host registry", () => {
  it("imports route metadata eagerly and loads runtime code for only the prepared mount", () => {
    const source = createHostRegistrySource([vault("blog", "/blog"), vault("work", "/work")]);
    expect(source).toContain('import * as index0 from "/workspace/.svartz/vaults/blog/artifacts/index.ts"');
    expect(source).toContain('import * as index1 from "/workspace/.svartz/vaults/work/artifacts/index.ts"');
    expect(source).toContain('import("/workspace/.svartz/vaults/blog/artifacts/runtime-artifacts.ts")');
    expect(source).toContain('import("/workspace/.svartz/vaults/work/artifacts/runtime-theme.ts")');
    expect(source).toContain('import.meta.env.SSR ?');
    expect(source).toContain('return [...styles.shared, ...(key ? styles.notes[key] ?? [] : [])];');
    expect(source).not.toMatch(/import \* as (?:artifacts|theme)/);
    expect(source).toContain('mountPath: "/blog"');
    expect(source).toContain('mountPath: "/work"');
    expect(source).toContain('basePath: ""');
    expect(source).toContain("await theme.ready;");
    expect(source).toContain("await preparing.get(selected.id);");
    expect(source).toContain("const match = selected.theme.resolveRuntimeRoute({ pathname: vaultPathname, slug });");
    expect(source).toContain("await selected.artifacts.prepareNoteArtifact(key);");
    expect(getGeneratedHostRegistryPath("/workspace")).toBe("/workspace/.svartz/host/runtime.ts");
    expect(getGeneratedHostStylesPath("/workspace/.svartz/host/runtime.ts", "../../../package"))
      .toMatch(/^\/workspace\/\.svartz\/host\/styles\/[^/]+\.json$/);
    expect(getGeneratedHostStylesPath("/workspace/.svartz/host/runtime.ts", "aaa").toLowerCase())
      .not.toBe(getGeneratedHostStylesPath("/workspace/.svartz/host/runtime.ts", "aaG").toLowerCase());
    expect(Buffer.byteLength(basename(getGeneratedHostStylesPath("/workspace/.svartz/host/runtime.ts", "x".repeat(126)))))
      .toBeLessThanOrEqual(255);
  });

  // Proves the plugin page route's matchers, which run on the server and in the browser, claim only `<mount>/-/<name>/`
  // where a plugin of that mount's vault claims the name: any other path, a note in a folder named `-` included, and a
  // name only another vault claims, is a note.
  it("matches plugin pages only under a name the mount's own vault claims", async () => {
    const root = await mkdtemp(join(tmpdir(), "svartz-host-registry-"));
    try {
      const vaults = [["docs", "/docs", ["account"]], ["blog", "", []], ["wiki", "/team/wiki", ["history"]]] as const;
      const configs = await Promise.all(vaults.map(async ([id, mountPath, pages]) => {
        const config = { ...vault(id, mountPath), outDir: join(root, id, "dist") };
        await mkdir(join(root, id, "artifacts"), { recursive: true });
        await writeFile(join(root, id, "artifacts/index.ts"), "export const index = { routes: { all: [], redirects: {} } };\n");
        await writeFile(join(root, id, "artifacts/plugin-pages.ts"), `export const pluginPages = ${JSON.stringify(pages)};\n`);
        return config;
      }));
      const registry = join(root, "runtime.ts");
      await writeFile(registry, createHostRegistrySource(configs));
      const { isPluginPageMount, isPluginPageName } = await import(registry) as Record<string, (param: string) => boolean>;
      // As SvelteKit runs `[...mount=svartzMount]/-/[...page=svartzPage]`: the page matcher only after the mount matched.
      const routes = (path: string) => {
        const [, mount = "", page = ""] = /^(?:(.*)\/)?-\/(.*)$/.exec(path)!;
        return isPluginPageMount(mount) && isPluginPageName(page);
      };

      expect(["docs/-/account", "docs/-/account/settings", "team/wiki/-/history/notes/intro"].map(routes)).toEqual([true, true, true]);
      // A name another vault claims is a note here.
      expect(["docs/-/history", "team/wiki/-/account"].map(routes)).toEqual([false, false]);
      // The blog has no plugin pages, so even its root mount routes `/-/…` to notes; nested folders are never mounts.
      expect(["-/account", "guides/-/account", "docs/guides/-/account", "team/-/history"].map(routes)).toEqual([false, false, false, false]);
      expect(["docs/-/guide", "docs/-/accounts", "docs/-/", "docs/-/-/account"].map(routes)).toEqual([false, false, false, false]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Proves a hidden note's address stays its own: a reader who knows it gets the password prompt, never a redirect or a
  // listing, whatever else asks for it. The notes go through the real pipeline, and every claimant asks at once.
  it("lets nothing claim a hidden note's address: aliases, notices, listings, versions or another vault", async () => {
    const root = await mkdtemp(join(tmpdir(), "svartz-host-registry-"));
    vi.stubEnv("WIKI_STAFF", "secret");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const note = (path: string, frontmatter: string): ProcessedFile => ({ path, slug: path, extension: ".md", content: `---\n${frontmatter}\n---\nText.\n` });
      const hidden = ["secret", "tags/docs", "feed", "notices/stub", "notices/caf-", "v2/welcome"];
      const config = { ...vault("wiki", "/wiki"), publicationMode: "exclusion", theme: { base: "@svartz/theme-wiki" }, passwordGroups: { staff: { env: "WIKI_STAFF" } }, outDir: join(root, "wiki", "dist") } as ResolvedConfig;
      const theme = createWiki();
      const ctx = {
        config,
        files: [
          ...hidden.map((slug) => note(`${slug}.md`, "password_group: staff\nhide_locked: true")),
          note("Welcome.md", `tags: [docs]\naliases: [${hidden.join(", ")}, hello]`),
          note("notices/Caf\u00e9.md", "tone: info"),
        ],
        artifacts: new Map(),
        meta: new Map<string, unknown>([["svartz:theme", theme], ["svartz:protectionReady", true]]),
      } as unknown as PluginContext;
      await runStages([...createCorePlugins(), ...theme.pluginPreset!.plugins!], ctx, STAGE_NAMES.slice(STAGE_NAMES.indexOf("parseFrontmatter"), STAGE_NAMES.indexOf("indexContent") + 1));
      const { routes: wiki } = ctx.index!;

      // A vault at the root whose alias reaches into the wiki's mount.
      const blog = { all: ["/", "/wiki/secret/"], notes: ["/"], redirects: { "/wiki/secret/": "/" } };
      for (const [id, routes] of [["blog", blog], ["wiki", wiki]] as const) {
        await mkdir(join(root, id, "artifacts"), { recursive: true });
        await writeFile(join(root, id, "artifacts/index.ts"), `export const index = ${JSON.stringify({ routes })};\n`);
        await writeFile(join(root, id, "artifacts/plugin-pages.ts"), "export const pluginPages = [];\n");
      }
      const registry = join(root, "runtime.ts");
      await writeFile(registry, createHostRegistrySource([{ ...vault("blog", ""), outDir: join(root, "blog", "dist") }, config], undefined, new Map([["wiki", "/wiki/v2"]])));
      const { routes } = await import(registry) as { routes: { all: string[]; redirects: Record<string, string>; temporaryRedirects: Record<string, string> } };

      const addresses = hidden.map((slug) => `/wiki/${slug}/`);
      const claimed = [routes.redirects, routes.temporaryRedirects].flatMap(Object.keys).concat(wiki.tags, wiki.folders, wiki.feed, wiki.theme ?? []);
      expect(addresses.filter((address) => claimed.includes(address))).toEqual([]);
      expect(routes.all).toEqual(expect.arrayContaining(addresses));
      // What is free still redirects.
      expect(routes.redirects["/wiki/hello/"]).toBe("/wiki/welcome/");
      expect(routes.temporaryRedirects["/wiki/v2/hello/"]).toBe("/wiki/welcome/");
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  });

  // Proves only the notes of the vault that serves an address keep redirects off it: a vault mounted inside another
  // keeps its alias where the outer one has a note nobody can reach there, and still guards its own notes.
  it("lets the vault that serves an address decide whether an alias may have it", async () => {
    const root = await mkdtemp(join(tmpdir(), "svartz-host-registry-"));
    try {
      const outer = { all: [], notes: ["/", "/wiki/old-name/"], redirects: { "/wiki/secret/": "/", "/home/": "/" } };
      const nested = { all: [], notes: ["/wiki/secret/", "/wiki/new-name/"], redirects: { "/wiki/old-name/": "/wiki/new-name/" } };
      const configs = await Promise.all([["garden", "", outer], ["wiki", "/wiki", nested]].map(async ([id, mountPath, routes]) => {
        await mkdir(join(root, id as string, "artifacts"), { recursive: true });
        await writeFile(join(root, id as string, "artifacts/index.ts"), `export const index = ${JSON.stringify({ routes })};\n`);
        await writeFile(join(root, id as string, "artifacts/plugin-pages.ts"), "export const pluginPages = [];\n");
        return { ...vault(id as string, mountPath as string), outDir: join(root, id as string, "dist") };
      }));
      const registry = join(root, "runtime.ts");
      await writeFile(registry, createHostRegistrySource(configs));
      const { routes } = await import(registry) as { routes: { redirects: Record<string, string> } };

      expect(routes.redirects).toEqual({ "/home/": "/", "/wiki/old-name/": "/wiki/new-name/" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Proves a page below a vault's version mount renders from that version, though the vault's own mount, listed first,
  // holds the path too.
  it("serves a path from the deepest mount that holds it", async () => {
    const root = await mkdtemp(join(tmpdir(), "svartz-host-registry-"));
    try {
      const configs = await Promise.all([["api", ""], ["api@2026-01", "/2026-01"]].map(async ([id, mountPath]) => {
        const artifacts = join(root, id!, "artifacts");
        await mkdir(artifacts, { recursive: true });
        await writeFile(join(artifacts, "index.ts"), "export const index = { routes: { all: [], redirects: {} } };\n");
        await writeFile(join(artifacts, "plugin-pages.ts"), "export const pluginPages = [];\n");
        await writeFile(join(artifacts, "runtime-artifacts.ts"), "export const hasNoteArtifact = () => false;\nexport const index = { entries: [] };\n");
        await writeFile(join(artifacts, "runtime-theme.ts"), "export const ready = Promise.resolve();\nexport const resolveRuntimeRoute = () => undefined;\n");
        return { ...vault(id!, mountPath!), outDir: join(root, id!, "dist") };
      }));
      const registry = join(root, "runtime.ts");
      await writeFile(registry, createHostRegistrySource(configs));
      const { prepareHostVault } = await import(registry) as { prepareHostVault: (path: string) => Promise<{ id: string }> };

      expect((await prepareHostVault("/2026-01/pets/")).id).toBe("api@2026-01");
      expect((await prepareHostVault("/2026-01/")).id).toBe("api@2026-01");
      expect((await prepareHostVault("/2026-01x/")).id).toBe("api");
      expect((await prepareHostVault("/pets/")).id).toBe("api");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("publishes each vault's index without importing the page runtime or theme", () => {
    const source = createHostIndexSource([vault("blog", "/blog"), vault("work", "/work")], "/site");
    expect(source).toContain('import { index as index0 } from "/workspace/.svartz/vaults/blog/artifacts/index.ts"');
    expect(source).toContain('{ id: "work", mountPath: "/work", basePath: "/site", index: index1, siteConfig: {"title":"work","url":"https://example.test"} }');
    // Vite compiles dynamic imports too, so the entry must not name runtime modules at all.
    expect(source).not.toMatch(/import\(|runtime-|\$app\//);
    expect(getGeneratedHostIndexPath("/workspace")).toBe("/workspace/.svartz/host/index.ts");
  });

  it("uses the target or canonical host URL as the deployment base", () => {
    expect(deploymentBasePath({ ...vault("docs", ""), target: { type: "static", basePath: "/site" } })).toBe("/site");
    expect(deploymentBasePath({ ...vault("docs", ""), target: { type: "static" }, site: { title: "Docs", url: "https://example.test/site" } })).toBe("");
    expect(deploymentBasePath({ ...vault("blog", "/blog"), site: { title: "Blog", url: "https://example.test/site" } })).toBe("/site");
    expect(createHostRegistrySource([{ ...vault("blog", "/blog"), site: { title: "Blog", url: "https://example.test/site" } }]))
      .toContain('basePath: "/site"');
    expect(createHostRegistrySource([{ ...vault("blog", "/blog"), target: { type: "static", basePath: "/site" } }]))
      .toContain('basePath: "/site"');
    expect(deploymentBasePath({ ...vault("blog", "/blog"), site: { title: "Blog" } }, "/site")).toBe("/site");
    const source = createHostRegistrySource([vault("blog", "/site/docs")], { base: "/site", assets: "/site" });
    expect(source).toContain('basePath: "/site"');
    expect(source).toContain("pathname === mountPath || pathname.startsWith(`${mountPath}/`)");
    expect(source).not.toContain("pathname.slice(basePath.length)");
  });

  it("exports SvelteKit's base and assets, which SvelteKit 3's $app/paths dropped", () => {
    const define = { __SVELTEKIT_PATHS_BASE__: '"/site"', __SVELTEKIT_PATHS_ASSETS__: '""' };
    expect(svelteKitPaths(define)).toEqual({ base: "/site", assets: "/site" });
    expect(svelteKitPaths({ ...define, __SVELTEKIT_PATHS_ASSETS__: '"https://cdn.example.test"' }))
      .toEqual({ base: "/site", assets: "https://cdn.example.test" });
    expect(svelteKitPaths({})).toBeUndefined();
    const source = createHostRegistrySource([vault("blog", "/blog")], { base: "/site", assets: "https://cdn.example.test" });
    expect(source).toContain('export const base = "/site";');
    expect(source).toContain('export const assets = "https://cdn.example.test";');
  });

  it("reads the adapter from SvelteKit's plugin options, at the top level or under kit", async () => {
    const setup = (options: unknown) => [{ name: "vite-plugin-sveltekit-setup", api: { options } }];
    // SvelteKit 3's validated options keep an empty `kit` key.
    const plugin = setup({ adapter: { name: "@sveltejs/adapter-cloudflare" }, kit: undefined });
    const configFile = setup({ extensions: [".svelte"], kit: { adapter: { name: "@sveltejs/adapter-node" } } });

    expect(await readHostAdapterName("/nowhere", plugin)).toBe("@sveltejs/adapter-cloudflare");
    expect(await readHostAdapterName("/nowhere", configFile)).toBe("@sveltejs/adapter-node");
  });});
