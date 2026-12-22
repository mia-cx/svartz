import { auth } from "@svartz/auth";
import { getCompilerContributions, type NormalizedSvartzPlugin, type PluginContext, type ResolvedConfig } from "@svartz/core";
import { describe, expect, it } from "vitest";
import { moderation } from "../src/index";

const signIn = auth({ providers: { github: { clientId: "fake-client-id", clientSecret: { env: "PRIVATE_GITHUB_SECRET" } } } });

/** Resolve `plugin` for a vault the way config resolution does, once every vault is known. */
function resolveFor(plugin: NormalizedSvartzPlugin, type: string, others: unknown[] = [signIn]) {
  const vault = { id: "garden", mountPath: "/garden", target: { type }, plugins: [...others, plugin] } as unknown as ResolvedConfig;
  return plugin.forVault!({ vault, vaults: [vault] });
}

/**
 * A build of the garden vault that published `entries`, with `plugins` beside moderation, which runs after the server
 * data `before` them set.
 */
async function build(plugins: unknown[], entries: unknown[] = [], before: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) {
  const plugin = moderation();
  const ctx = { config: { mountPath: "/garden" }, plugins: [plugin, ...plugins], index: { entries }, files: [], meta: new Map(Object.entries(meta)) } as unknown as PluginContext;
  for (const [id, data] of Object.entries(before)) getCompilerContributions(ctx).serverData.set(id, data);
  await plugin.emitArtifacts!.run(ctx);
  return ctx.compiler!;
}

describe("the moderation plugin", () => {
  it("serves its routes with every default filled in", () => {
    const plugin = moderation();

    expect(resolveFor(plugin, "cloudflare-workers")).toBe(plugin);
    expect(plugin.server).toEqual({ module: expect.stringMatching(/server\.js$/), options: { limits: { reportsPerHour: 10 } } });
  });

  it("declares reporting, and administrative handling reports, suspending and reading the log, which auth collects at build time", () => {
    const vault = { id: "garden", mountPath: "/garden", target: { type: "cloudflare-workers" }, plugins: [signIn, moderation()] } as unknown as ResolvedConfig;

    const resolved = signIn.forVault!({ vault, vaults: [vault] });

    const collected = (resolved.server?.options as { permissions: Array<{ slug: string; defaults?: unknown; administrative?: boolean }> }).permissions;
    expect(collected.map(({ slug, defaults, administrative }) => [slug, defaults, administrative])).toEqual([
      ["moderation:reports:write", { "signed-in": "allow" }, undefined],
      ["moderation:reports:read", undefined, true],
      ["moderation:accounts:write", undefined, true],
      ["moderation:audit:read", undefined, true],
    ]);
  });

  it("tells the server the published pages and which owning plugins the vault has", async () => {
    const annotations = { id: "annotations", server: { module: "/a.js", options: { database: { env: "DB" } } } };
    const submissions = { id: "submissions", server: { module: "/s.js", options: { repo: "wikiplace/wikiplace.live" } } };

    const compiler = await build([annotations, submissions], [
      { slug: "roses", title: "Roses", href: "/garden/roses/" },
      { slug: "locked", title: "Locked", href: "/garden/locked/", locked: true },
    ]);

    expect(compiler.serverData.get("moderation")).toEqual({
      pages: { roses: { title: "Roses", href: "/garden/roses/" } },
      annotations: { database: "DB" },
      submissions: { repo: "wikiplace/wikiplace.live" },
    });
    expect(compiler.browserResources.get("moderation")).toEqual({
      id: "moderation", kind: "script", importId: expect.stringMatching(/browser\.js$/), options: { mountPath: "/garden", userPages: "users" },
    });
    expect(compiler.browserResources.get("moderation-css")).toEqual({ id: "moderation-css", kind: "css", importId: expect.stringMatching(/browser\.css$/) });
  });

  // Proves the panel can tell this vault's submissions from another's: it gets where sync records the vault's saves.
  it("tells the server where a syncing submissions plugin records the vault's saves", async () => {
    const submissions = {
      id: "submissions", server: { module: "/s.js", options: { repo: "wikiplace/wikiplace.live", branch: "content", sync: { database: { env: "SVARTZ_DB" } } } },
    };

    const compiler = await build([submissions], [], { submissions: { vaultRoot: "content" } });

    expect(compiler.serverData.get("moderation")).toMatchObject({
      submissions: { repo: "wikiplace/wikiplace.live", records: { database: "SVARTZ_DB", root: "content", branch: "content" } },
    });
  });

  // Proves the Reports panel offers Revert only where history can revert: submissions committing through an App. With
  // a token, history shows no Revert form, so the panel gets no pages to link to it.
  it.each([
    ["an App", { app: { id: 1, privateKey: { env: "KEY" } } }, { history: { paths: { "roses.md": "roses" } } }],
    ["a token", { token: { env: "TOKEN" } }, {}],
  ])("tells the server history's pages only when submissions commits through %s", async (_case, credentials, data) => {
    const history = { id: "history", server: { module: "/h.js", options: {} } };
    const submissions = { id: "submissions", server: { module: "/s.js", options: { repo: "wikiplace/wikiplace.live", ...credentials } } };

    const compiler = await build([history, submissions], [
      { slug: "roses", title: "Roses", href: "/garden/roses/", path: "roses.md" },
      { slug: "tags", title: "Tags", href: "/garden/tags/", path: "tags.canvas" },
    ]);

    expect(compiler.serverData.get("moderation")).toEqual({
      pages: { roses: { title: "Roses", href: "/garden/roses/" }, tags: { title: "Tags", href: "/garden/tags/" } },
      submissions: { repo: "wikiplace/wikiplace.live" },
      ...data,
    });
  });

  it("tells the server whether another vault of the site has uploads, which a removal reaches too", async () => {
    const media = { id: "media", server: { module: "/m.js", options: {} } };
    const vault = (id: string, plugins: unknown[]) => ({ id, mountPath: `/${id}`, target: { type: "host" }, plugins: [signIn, ...plugins] }) as unknown as ResolvedConfig;
    const told = async (...others: ResolvedConfig[]) => {
      const garden = vault("garden", [media, moderation()]);
      const plugin = moderation().forVault!({ vault: garden, vaults: [garden, ...others] }) as NormalizedSvartzPlugin;
      const ctx = { config: { mountPath: "/garden" }, plugins: [plugin, media], index: { entries: [] }, files: [], meta: new Map() } as unknown as PluginContext;
      await plugin.emitArtifacts!.run(ctx);
      return ctx.compiler!.serverData.get("moderation");
    };

    expect(await told()).toEqual({ pages: {}, media: true });
    expect(await told(vault("docs", []), vault("old", [{ ...media, disabled: true }]))).toEqual({ pages: {}, media: true });
    expect(await told(vault("blog", [media]))).toEqual({ pages: {}, media: true, sharesMedia: true });
  });

  it("tells the server the lists of the theme's notices", async () => {
    const notices = [{ title: "Stub", href: "/garden/notices/stub/", count: 2 }];

    expect((await build([], [], {}, { "svartz:noticeLists": notices })).serverData.get("moderation")).toEqual({ pages: {}, notices });
  });

  it("names no owning plugin the vault lacks", async () => {
    expect((await build([])).serverData.get("moderation")).toEqual({ pages: {} });
  });

  it("offers to report the account on user pages in the folder auth keeps them in", async () => {
    const signedIn = { id: "auth", server: { module: "/auth.js", options: { userPages: "people/members" } } };

    expect((await build([signedIn])).browserResources.get("moderation")?.options).toEqual({ mountPath: "/garden", userPages: "people/members" });
  });

  it.each([
    ["on a node target", () => resolveFor(moderation(), "node"), /\[svartz:moderation\] vault "garden" deploys to node/],
    ["without auth on the same vault", () => resolveFor(moderation(), "cloudflare-workers", []), /\[svartz:moderation\] vault "garden" enables moderation without auth/],
    ["with a report limit of zero", () => moderation({ limits: { reportsPerHour: 0 } }), /limits\.reportsPerHour must be a whole number above 0/],
  ])("fails the build %s, naming the plugin", (_case, make, error) => {
    expect(make).toThrow(error);
  });
});
