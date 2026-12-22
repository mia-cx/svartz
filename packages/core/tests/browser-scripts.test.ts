import { describe, expect, it, vi } from "vitest";
import { mountBrowserScripts, type BrowserScriptContext } from "../src/plugin/browser-scripts";

describe("browser script lifecycle", () => {
  it("mounts per route and disposes listeners in reverse order exactly once", async () => {
    const calls: string[] = [];
    const scripts = ["first", "second"].map((id) => ({
      id,
      load: async () => ({ mount: (pathname: string) => {
        calls.push(`${id}:${pathname}`);
        return () => calls.push(`dispose:${id}`);
      } }),
    }));

    const dispose = await mountBrowserScripts(scripts, "/notes/");
    expect(calls).toEqual(["first:/notes/", "second:/notes/"]);
    dispose();
    dispose();
    expect(calls).toEqual(["first:/notes/", "second:/notes/", "dispose:second", "dispose:first"]);
  });

  it("cleans earlier mounts if a later script fails", async () => {
    const cleanup = vi.fn();
    await expect(mountBrowserScripts([
      { id: "first", load: async () => ({ mount: () => cleanup }) },
      { id: "broken", load: async () => ({}) },
    ], "/")).rejects.toThrow(/broken.*mount/);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("continues cleanup after a disposer fails", async () => {
    const calls: string[] = [];
    const scripts = ["first", "broken", "last"].map((id) => ({
      id,
      load: async () => ({ mount: () => () => {
        calls.push(id);
        if (id === "broken") throw new Error("cleanup failed");
      } }),
    }));

    const dispose = await mountBrowserScripts(scripts, "/");
    expect(() => dispose()).toThrow(AggregateError);
    expect(calls).toEqual(["last", "broken", "first"]);
    expect(() => dispose()).not.toThrow();
  });

  it("reports the mount error even when cleanup fails", async () => {
    const cleanup = vi.fn(() => { throw new Error("cleanup failed"); });
    await expect(mountBrowserScripts([
      { id: "first", load: async () => ({ mount: () => cleanup }) },
      { id: "broken", load: async () => ({ mount: () => { throw new Error("mount failed"); } }) },
    ], "/")).rejects.toMatchObject({ errors: [new Error("mount failed"), new Error("cleanup failed")] });
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("passes resource settings and the deployment base without mixing mounts", async () => {
    const calls: unknown[][] = [];
    const scripts = [{
      id: "analytics",
      options: { provider: "google", tagId: "G-123" },
      load: async () => ({ mount: (...args: unknown[]) => { calls.push(args); } }),
    }];
    await mountBrowserScripts(scripts, "/blog/one/");
    await mountBrowserScripts(scripts, "/docs/blog/two/", { base: "/docs" });
    expect(calls).toEqual([
      ["/blog/one/", { provider: "google", tagId: "G-123" }, expect.objectContaining({ base: "" })],
      ["/docs/blog/two/", { provider: "google", tagId: "G-123" }, expect.objectContaining({ base: "/docs" })],
    ]);
  });

  it("gives a script what another plugin's provides, and nothing for a plugin without it or not on the page", async () => {
    let provided: BrowserScriptContext["provided"];
    await mountBrowserScripts([
      { id: "editor", load: async () => ({ mount: (_pathname: string, _options: unknown, context: BrowserScriptContext) => { provided = context.provided; } }) },
      { id: "quiet", load: async () => ({ mount: () => {} }) },
      { id: "files", options: { path: "/files" }, load: async () => ({ mount: () => {}, provides: ({ path }: { path: string }, { base }: BrowserScriptContext) => ({ root: base + path }) }) },
    ], "/docs/one/", { base: "/docs" });

    expect(await provided!("files")).toEqual({ root: "/docs/files" });
    expect(await provided!("quiet")).toBeUndefined();
    expect(await provided!("missing")).toBeUndefined();
  });
});
