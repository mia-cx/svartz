import { describe, it, expect } from "vitest";
import {
  createCorePlugins,
  CORE_PLUGIN_IDS,
} from "../src/index";

describe("createCorePlugins", () => {
  it("returns correct number of plugins", () => {
    const plugins = createCorePlugins();
    expect(plugins).toHaveLength(CORE_PLUGIN_IDS.length);
    expect(plugins).toHaveLength(17);
  });

  it("returns plugins in canonical order matching CORE_PLUGIN_IDS", () => {
    const plugins = createCorePlugins();
    const ids = plugins.map((p) => p.id);
    expect(ids).toEqual([...CORE_PLUGIN_IDS]);
  });

  it("all core plugins have fatal hooks", () => {
    const plugins = createCorePlugins();

    for (const plugin of plugins) {
      const hookName = CORE_PLUGIN_IDS.find((id) => {
        const p = plugins.find((pp) => pp.id === id);
        return p === plugin;
      });

      const hookKeys = Object.keys(plugin).filter(
        (k) =>
          k !== "id" &&
          k !== "disabled" &&
          plugin[k as keyof typeof plugin] != null,
      );

      for (const key of hookKeys) {
        const hook = plugin[key as keyof typeof plugin] as {
          options?: { fatal?: boolean };
        };
        if (hook?.options) {
          expect(
            hook.options.fatal,
            `${plugin.id}.${key} should be fatal`,
          ).toBe(true);
        }
      }
    }
  });

  it("all core plugins are enabled by default", () => {
    const plugins = createCorePlugins();
    for (const plugin of plugins) {
      expect(plugin.disabled).toBeUndefined();
    }
  });

  it("core:filter-unpublished enforces post", () => {
    const plugins = createCorePlugins();
    const filter = plugins.find((p) => p.id === "core:filter-unpublished");
    expect(filter?.filterUnpublished?.options?.enforce).toBe("post");
  });

  it("core:emit-artifacts runs post to flush final artifacts last", () => {
    const plugins = createCorePlugins();
    const emit = plugins.find((p) => p.id === "core:emit-artifacts");
    expect(emit?.emitArtifacts?.options?.enforce).toBe("post");
    expect(emit?.emitArtifacts?.options?.parallel).toBeUndefined();
  });

  it("attaches handleChange hooks to every core plugin", () => {
    const plugins = createCorePlugins();
    for (const plugin of plugins) {
      expect(plugin.handleChange, `${plugin.id} should define handleChange`).toBeDefined();
    }
  });

  it("builds a note whose frontmatter holds only a comment", async () => {
    const parseFrontmatter = createCorePlugins().find((plugin) => plugin.id === "core:parse-frontmatter");
    const file = { path: "daily.md", slug: "daily", extension: ".md", content: "---\n# Add a title later\n---\nBody." };

    await parseFrontmatter?.parseFrontmatter?.run({ files: [file], meta: new Map() } as never);

    expect(file).toMatchObject({ frontmatter: {}, content: "Body." });
  });

  it.each([
    ["a stray line of dashes in YAML", "---\ntitle: Plans\n----\nprivate: true\n---\nBody.", ", near line 4"],
    ["a bare word in TOML", "+++\ntitle = Plans\nprivate = true\n+++\nBody.", ", near line 2"],
    ["a mistake below blank lines", "---\n\n\ntitle: Plans\n----\n---\nBody.", ", near line 6"],
    ["a mistake below blank lines in TOML", "+++\n\ntitle = Plans\n+++\nBody.", ", near line 3"],
    ["a mistake below a Templater tag of several lines", "---\ntitle: <%\n  tp.file.title\n%>\nother: <% 1 %>\n----\n---\nBody.", ", near line 7"],
    ["a mistake above a Templater tag", "---\ntitle: Plans\n----\nother: <%\n 1\n%>\n---\nBody.", ", near line 4"],
    ["a mistake right after a Templater tag of several lines", "---\ntitle: <%\n  tp.file.title\n%>: extra\n---\nBody.", ", near line 4"],
    ["a mistake right before a Templater tag of several lines", "---\ntitle: a: <%\n  tp.file.title\n%>\n---\nBody.", ", near line 2"],
    ["a block that never ends","---\nprivate: true\nBody.", ""],
  ])("stops the build at %s, naming the note and quoting nothing of it", async (_case, content, where) => {
    const parseFrontmatter = createCorePlugins().find((plugin) => plugin.id === "core:parse-frontmatter");
    const file = { path: "secret.md", slug: "secret", extension: ".md", content };

    const error = await Promise.resolve().then(() => parseFrontmatter?.parseFrontmatter?.run({ files: [file], meta: new Map() } as never)).catch((thrown: unknown) => thrown);
    // Build logs print an error's causes too.
    expect(error).toEqual(new Error(`Invalid frontmatter in secret.md${where}`));
    expect(error).not.toHaveProperty("cause");
  });

  it("clears parse caches when markdown changes are handled", () => {
    const plugins = createCorePlugins();
    const parseFrontmatter = plugins.find((plugin) => plugin.id === "core:parse-frontmatter");
    const ctx = {
      config: { path: "/vaults/docs" },
      files: [],
      artifacts: new Map(),
      meta: new Map([["sourceBodies", new Map()]]),
    };

    parseFrontmatter?.handleChange?.run(
      {
        type: "change",
        file: "/vaults/docs/daily.md",
        relativeFile: "daily.md",
      },
      ctx as never,
    );

    expect(ctx.meta.has("sourceBodies")).toBe(false);
    expect(ctx.meta.get("svartz:changedPlugins")).toEqual(new Set(["core:parse-frontmatter"]));
  });

  it("CORE_PLUGIN_IDS is readonly (as const)", () => {
    expect(CORE_PLUGIN_IDS.length).toBe(17);
    // TypeScript `as const` prevents mutation at compile-time
  });
});

describe("CORE_PLUGIN_IDS", () => {
  it("contains all expected IDs", () => {
    expect(CORE_PLUGIN_IDS).toContain("core:discover-files");
    expect(CORE_PLUGIN_IDS).toContain("core:parse-frontmatter");
    expect(CORE_PLUGIN_IDS).toContain("core:filter-unpublished");
    expect(CORE_PLUGIN_IDS).toContain("core:allocate-routes");
    expect(CORE_PLUGIN_IDS).toContain("core:resolve-links");
    expect(CORE_PLUGIN_IDS).toContain("core:transform-ofm");
    expect(CORE_PLUGIN_IDS).toContain("core:transform-gfm");
    expect(CORE_PLUGIN_IDS).toContain("core:transform-toc");
    expect(CORE_PLUGIN_IDS).toContain("core:transform-description");
    expect(CORE_PLUGIN_IDS).toContain("core:transform-syntax");
    expect(CORE_PLUGIN_IDS).toContain("core:transform-latex");
    expect(CORE_PLUGIN_IDS).toContain("core:transform-embeds");
    expect(CORE_PLUGIN_IDS).toContain("core:index");
    expect(CORE_PLUGIN_IDS).toContain("core:emit-images");
    expect(CORE_PLUGIN_IDS).toContain("core:emit-artifacts");
    expect(CORE_PLUGIN_IDS).toContain("core:emit-discovery");
  });
});
