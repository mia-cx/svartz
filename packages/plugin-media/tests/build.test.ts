/** The plugin in the build pipeline: core's plugins, `auth` and this one on a real vault, read from the pages it hands SvelteKit. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auth } from "@svartz/auth";
import { resolveConfig } from "@svartz/config";
import { runStages, type PluginContext, type SvartzPlugin } from "@svartz/core";
import { createCorePlugins } from "@svartz/plugins";
import { afterEach, describe, expect, it, vi } from "vitest";
import { media, type MediaOptions } from "../src/index";

const roots: string[] = [];
afterEach(() => vi.unstubAllEnvs());
afterEach(() => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

const signIn = auth({ providers: { github: { clientId: "fake-client-id", clientSecret: { env: "PRIVATE_GITHUB_SECRET" } } } });
const BUCKET = { bucket: { env: "MEDIA" } };

async function build(notes: Record<string, string>, plugins: unknown[] = [signIn, media(BUCKET)], target = "cloudflare-workers", options: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "svartz-media-"));
  roots.push(root);
  await mkdir(join(root, "vault/deep/er"), { recursive: true });
  for (const [path, text] of Object.entries(notes)) await writeFile(join(root, "vault", path), text);
  const { vaults: [config] } = await resolveConfig({
    version: "1.0.0",
    ...options,
    vaults: [{ id: "wiki", path: join(root, "vault"), mountPath: "/wiki", target: { type: target }, site: { title: "Wiki", url: "https://wiki.test/docs" }, plugins }],
  }, root);
  const ctx: PluginContext = {
    config: config!, plugins: [...createCorePlugins(), ...config!.plugins], files: [], artifacts: new Map(),
    meta: new Map<string, unknown>([["svartz:protectionReady", true], ["svartz:deploymentBase", "/docs"], ["svartz:protectedGroupTokens", new Map([["friends", "token"]])]]),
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

  it("writes videos and PDFs as links in its Markdown copy, however the note names them", async () => {
    const { contents } = await build({
      "page.md": `![The making of](media:${VIDEO}.mp4) ![](media:${PDF}.pdf) ![Report][r] ![A mural][m] [![Small](media:${IMAGE}.png)](media:${IMAGE}.png "Open")\n\n[r]: media:${PDF}.pdf\n[m]: media:${IMAGE}.png\n`,
    });
    const at = (name: string) => `https://wiki.test${url(name)}`;

    expect(contents("assets/page.md")).toContain([
      `[The making of](${at(`${VIDEO}.mp4`)})`, `[${PDF}.pdf](${at(`${PDF}.pdf`)})`, `[Report](${at(`${PDF}.pdf`)})`, "![A mural][m]",
      `[![Small](${at(`${IMAGE}.png`)})](${at(`${IMAGE}.png`)} "Open")`,
    ].join(" "));
    expect(contents("assets/page.md")).toContain(`[m]: ${at(`${IMAGE}.png`)}`);
  });

  it("keeps one working link in its Markdown copy when a video or PDF labels another link", async () => {
    const { contents } = await build({
      "page.md": `[![The trailer](media:${VIDEO}.mp4)](https://film.test/credits) [![](media:${PDF}.pdf)][site] [![Trailer][v] here][site]\n\n[site]: https://film.test/\n[v]: media:${VIDEO}.mp4\n`,
    });

    expect(contents("assets/page.md")).toContain(`[The trailer](https://film.test/credits) [${PDF}.pdf][site] [Trailer here][site]`);
  });

  it("gives every way to write an upload's address one that works in its Markdown copy", async () => {
    const { contents } = await build({
      "page.md": [
        `See <media:${PDF}.pdf>.`,
        `<img src=media:${IMAGE}.png alt=Mural> <a href='media:${PDF}.pdf'>Report</a>`,
        `> The [report][r] is out.\n>\n> [r]:\n> media:${PDF}.pdf`,
      ].join("\n\n"),
    });
    const at = (name: string) => `https://wiki.test${url(name)}`;
    // Below the frontmatter, whose description is the page's own words.
    const copy = contents("assets/page.md").split("# page")[1]!;

    expect(copy).toContain(`See [${PDF}.pdf](${at(`${PDF}.pdf`)}).`);
    expect(copy).toContain(`<img src="${at(`${IMAGE}.png`)}" alt=Mural> <a href="${at(`${PDF}.pdf`)}">Report</a>`);
    expect(copy).toContain(`> [r]:\n> ${at(`${PDF}.pdf`)}`);
    expect(copy).not.toContain("media:");
  });

  it("rewrites each upload in a srcset in its Markdown copy, keeping descriptors and other images", async () => {
    const { contents } = await build({
      "page.md": `<img srcset="media:${IMAGE}.png 1x, media:${VIDEO}.webp#640x480 2x, https://cdn.test/a.png 800w" src="media:${IMAGE}.png">\n`,
    });
    const at = (name: string) => `https://wiki.test${url(name)}`;

    expect(contents("assets/page.md")).toContain(`<img srcset="${at(`${IMAGE}.png`)} 1x, ${at(`${VIDEO}.webp`)} 2x, https://cdn.test/a.png 800w" src="${at(`${IMAGE}.png`)}">`);
    expect(contents("pages/page.svelte")).toContain(`${url(`${IMAGE}.png`)} 1x, ${url(`${VIDEO}.webp`)} 2x, https://cdn.test/a.png 800w`);
  });

  it("rewrites an attribute on a quoted line of its own in its Markdown copy", async () => {
    const { contents } = await build({ "page.md": `> <img alt=Mural\n>    src=media:${IMAGE}.png>\n` });

    expect(contents("assets/page.md")).toContain(`> <img alt=Mural\n>    src="https://wiki.test${url(`${IMAGE}.png`)}">`);
  });

  it("keeps references in code, prose and other URLs as written in its Markdown copy", async () => {
    const lines = [
      `Write \`![A mural](media:${IMAGE}.png)\`, naming it media:${IMAGE}.png.`,
      `\`\`\`md\n![A mural](media:${IMAGE}.png#640x480)\n\`\`\``,
      `[Proxy](https://proxy.test/?file=media:${IMAGE}.png)`,
    ];
    const { contents } = await build({ "page.md": `${lines.join("\n\n")}\n` });

    for (const line of lines) expect(contents("assets/page.md")).toContain(line);
  });

  it("leaves embed syntax in an executable note's script, in raw HTML and behind a backslash alone", async () => {
    const embed = `![[media:${IMAGE}.png|Photo]]`;
    const { contents } = await build({
      "page.svx": `<script>\n  const example = "${embed}";\n</script>\n\n${embed}\n`,
      "html.md": `<div title="${embed}">\nPhoto\n</div>\n\n\\${embed}\n`,
    });

    expect(contents("pages/page.svelte")).toContain(`const example = "${embed}";`);
    expect(contents("pages/page.svelte")).toContain(url(`${IMAGE}.png`));
    expect(contents("pages/html.svelte")).toContain(`title="${embed}"`);
    expect(contents("pages/html.svelte")).not.toContain("_svartz/media");
  });

  it("tells the server which published pages show each file, in their text, a field or a note they embed, and leaves protected ones out", async () => {
    const { ctx } = await build({
      "mural.md": `![[media:${IMAGE}.png|A mural]] ![again](media:${IMAGE}.png#640x480)\n`,
      "deep/er/field.md": `---\nimage: media:${IMAGE}.png\nbox: { map: "media:${PDF}.pdf" }\n---\n`,
      "draft.md": `---\ndraft: true\n---\n![A mural](media:${IMAGE}.png)\n`,
      "tour.md": "![[mural]]\n",
      "raw.md": `<img src="media:${IMAGE}.png">\n`,
      "leftover.md": `The mural went.\n\n[photo]: media:${PDF}.pdf\n`,
      "reference.md": `![A mural][photo]\n\n[photo]: media:${IMAGE}.png\n[photo]: media:${PDF}.pdf\n`,
      "help.md": `Write \`![A mural](media:${IMAGE}.png)\`.\n`,
    });

    expect(ctx.compiler!.serverData.get("media")).toEqual({ uses: { [`${IMAGE}.png`]: ["deep/er/field", "mural", "raw", "reference", "tour"], [`${PDF}.pdf`]: ["deep/er/field"] } });
  });

  it("doesn't tell that a protected page shows a file, even when a public page embeds it", async () => {
    vi.stubEnv("FRIENDS_PASSWORD", "correct horse battery staple");
    const { ctx, contents } = await build({
      "locked.md": `---\npassword_group: friends\n---\n![A plan](media:${PDF}.pdf)\n`,
      "open.md": `![[locked]]\n\n![A mural](media:${IMAGE}.png)\n`,
    }, undefined, undefined, { passwordGroups: { friends: { env: "FRIENDS_PASSWORD" } } });

    expect(contents("pages/open.svelte")).toContain("svartz-embed-locked");
    expect(ctx.compiler!.serverData.get("media")).toEqual({ uses: { [`${IMAGE}.png`]: ["open"] } });
  });

  it("leaves anything that isn't a stored file's name alone", async () => {
    const { contents } = await build({ "page.md": `![x](media:short.png) ![y](media:${IMAGE}.svg) ![z](media:${IMAGE}.png/../../auth)\n` });

    expect(contents("pages/page.svelte")).not.toContain("_svartz/media");
  });
});

describe("the config", () => {
  it("tells each vault of an app every bucket the app's vaults keep uploads in", async () => {
    const root = await mkdtemp(join(tmpdir(), "svartz-media-"));
    roots.push(root);
    for (const id of ["wiki", "blog", "notes"]) await mkdir(join(root, id));
    const vault = (id: string, env: string) => ({ id, path: id, mountPath: `/${id}`, target: { type: "host" }, plugins: [signIn, media({ bucket: { env } })] });
    const { vaults } = await resolveConfig({ version: "1.0.0", vaults: [vault("wiki", "MEDIA"), vault("blog", "BLOG_MEDIA"), vault("notes", "MEDIA")] }, root);
    const buckets = vaults.map(({ plugins }) => (plugins as SvartzPlugin[]).find(({ id }) => id === "media")!.server!.options);

    expect(buckets).toMatchObject([{ buckets: ["MEDIA", "BLOG_MEDIA"] }, { buckets: ["MEDIA", "BLOG_MEDIA"] }, { buckets: ["MEDIA", "BLOG_MEDIA"] }]);
  });

  it.each([
    ["on a node target", () => build({}, [signIn, media(BUCKET)], "node"), /vault "wiki" deploys to node, but uploads are stored in Cloudflare R2/],
    ["without auth", () => build({}, [media(BUCKET)]), /vault "wiki" enables media without auth/],
    ["without a bucket", async () => media({} as MediaOptions), /bucket must name the R2 binding/],
    ["with a kind that isn't one", async () => media({ ...BUCKET, limits: { editors: { gif: 5 } as never } }), /limits\.editors names "gif"; choose from image, video, webm, file/],
    ["with a limit of zero", async () => media({ ...BUCKET, limits: { editors: { video: 0 } } }), /limits\.editors\.video must be a number of megabytes above 0/],
  ])("fails the build %s", async (_case, run, error) => {
    await expect(run()).rejects.toThrow(error);
  });
});
