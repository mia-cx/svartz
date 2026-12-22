/** The plugin in the build pipeline: core's plugins, `auth` and this one on a real vault, read from the pages it hands SvelteKit. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auth } from "@svartz/auth";
import { resolveConfig } from "@svartz/config";
import { runStages, type PluginContext } from "@svartz/core";
import { createCorePlugins } from "@svartz/plugins";
import { afterEach, describe, expect, it } from "vitest";
import { media, type MediaOptions } from "../src/index";

const roots: string[] = [];
afterEach(() => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

const signIn = auth({ providers: { github: { clientId: "fake-client-id", clientSecret: { env: "PRIVATE_GITHUB_SECRET" } } } });
const BUCKET = { bucket: { env: "MEDIA" } };

async function build(notes: Record<string, string>, plugins: unknown[] = [signIn, media(BUCKET)], target = "cloudflare-workers") {
  const root = await mkdtemp(join(tmpdir(), "svartz-media-"));
  roots.push(root);
  await mkdir(join(root, "vault/deep/er"), { recursive: true });
  for (const [path, text] of Object.entries(notes)) await writeFile(join(root, "vault", path), text);
  const { vaults: [config] } = await resolveConfig({
    version: "1.0.0",
    vaults: [{ id: "wiki", path: join(root, "vault"), mountPath: "/wiki", target: { type: target }, site: { title: "Wiki", url: "https://wiki.test/docs" }, plugins }],
  }, root);
  const ctx: PluginContext = {
    config: config!, plugins: [...createCorePlugins(), ...config!.plugins], files: [], artifacts: new Map(),
    meta: new Map<string, unknown>([["svartz:protectionReady", true], ["svartz:deploymentBase", "/docs"]]),
  };
  await runStages(ctx.plugins!, ctx);
  return { ctx, contents: (key: string) => String(ctx.artifacts.get(key)?.contents) };
}

const [IMAGE, VIDEO, PDF] = ["a", "b", "c"].map((digit) => digit.repeat(64)) as [string, string, string];
const url = (name: string) => `/docs/wiki/_svartz/media/${name}/`;

describe("a note that names uploads", () => {
  it("shows an image in its own space, a video in a player and a PDF as a download, from any folder", async () => {
    const { contents } = await build({
      "deep/er/page.md": `![A mural](media:${IMAGE}.png#640x480)\n\n![[media:${VIDEO}.mp4|The making of]]\n\n![Report](media:${PDF}.pdf) and [the full size](media:${IMAGE}.png)\n`,
    });
    const page = contents("pages/deep/er/page.svelte");

    expect(page).toContain(`"attributes":{"src":"${url(`${IMAGE}.png`)}","alt":"A mural","width":"640","height":"480"}`);
    expect(page).toMatch(new RegExp(`"tag":"video","attributes":{"src":"${url(`${VIDEO}.mp4`)}","controls":true,"playsInline":true,"preload":"metadata","aria-label":"The making of"}`));
    expect(page).toContain(`"attributes":{"href":"${url(`${PDF}.pdf`)}","download":""}`);
    expect(page).toContain(`"attributes":{"href":"${url(`${IMAGE}.png`)}","rel":"external"}`);
  });

  it("shows them in an executable note too", async () => {
    const { contents } = await build({ "page.svx": `![A mural](media:${IMAGE}.png#640x480)\n\n![[media:${VIDEO}.mp4]]\n` });
    const page = contents("pages/page.svelte");

    expect(page).toMatch(new RegExp(`<img\\s[^>]*src="${url(`${IMAGE}.png`)}"[^>]*\\swidth="640"\\s+height="480"`));
    expect(page).toMatch(new RegExp(`<video\\s+src="${url(`${VIDEO}.mp4`)}"\\s+controls`));
  });

  it("shows them where another note embeds it, and leaves code as written", async () => {
    const { contents } = await build({
      "mural.md": `![[media:${IMAGE}.png#640x480]]\n\n\`![[media:${IMAGE}.png]]\`\n`,
      "page.md": "![[mural]]\n",
    });
    const page = contents("pages/page.svelte");

    expect(page).toContain(`"src":"${url(`${IMAGE}.png`)}"`);
    expect(page).toContain(`<code>![[media:${IMAGE}.png]]</code>`);
  });

  it("gives its Markdown copy addresses that work off the site", async () => {
    const { contents } = await build({ "page.md": `![[media:${IMAGE}.png#640x480|A mural]] [Report](media:${PDF}.pdf)\n` });

    expect(contents("assets/page.md")).toContain(`![A mural](https://wiki.test${url(`${IMAGE}.png`)}) [Report](https://wiki.test${url(`${PDF}.pdf`)})`);
  });

  it("leaves anything that isn't a stored file's name alone", async () => {
    const { contents } = await build({ "page.md": `![x](media:short.png) ![y](media:${IMAGE}.svg) ![z](media:${IMAGE}.png/../../auth)\n` });

    expect(contents("pages/page.svelte")).not.toContain("_svartz/media");
  });
});

describe("the config", () => {
  it.each([
    ["on a node target", () => build({}, [signIn, media(BUCKET)], "node"), /vault "wiki" deploys to node, but uploads are stored in Cloudflare R2/],
    ["without auth", () => build({}, [media(BUCKET)]), /vault "wiki" enables media without auth/],
    ["without a bucket", async () => media({} as MediaOptions), /bucket must name the R2 binding/],
    ["with a kind that isn't one", async () => media({ ...BUCKET, limits: { editors: { gif: 5 } as never } }), /limits\.editors names "gif"; choose from image, video, file/],
    ["with a limit of zero", async () => media({ ...BUCKET, limits: { editors: { video: 0 } } }), /limits\.editors\.video must be a number of megabytes above 0/],
  ])("fails the build %s", async (_case, run, error) => {
    await expect(run()).rejects.toThrow(error);
  });
});
