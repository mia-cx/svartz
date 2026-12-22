import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Bucket } from "../src/server";
import { sweep, takeDown } from "../src/takedown";
import { BLOG_MEDIA, MEDIA, ORIGIN, png, sha256, startSite } from "./harness";

let site: Awaited<ReturnType<typeof startSite>>;
let ada: string;
let moderator: string;

beforeAll(async () => {
  site = await startSite();
  ada = await site.signIn("ada");
  moderator = await site.signIn("alan", ["editors"]);
  await site.grant("alan", "media:uploads:delete");
});
afterAll(() => site.dispose());

const REPORT = "/wiki/-/dashboard/moderation/reports/?status=file-removed#report-1";

/** Store a file of its own through the wiki and answer its bytes, name and URL. */
async function stored(bytes?: Uint8Array) {
  const file = bytes ?? await png();
  const { media: { name } } = await (await site.upload(file, moderator)).json() as { media: { name: string } };
  return { bytes: file, name, url: `${MEDIA}/${name}/` };
}

describe("taking a file down", () => {
  it("answers 410 from the next request, deletes the bytes, refuses the file again, and is recorded", async () => {
    const { bytes, name, url } = await stored();
    const etag = (await site.fetch(url)).headers.get("etag")!;

    const answer = await site.post(`${name}/remove`, moderator, { returnTo: REPORT });

    expect([answer.status, answer.headers.get("location")]).toEqual([303, REPORT]);
    expect((await site.fetch(url, { headers: { "if-none-match": etag } })).status).toBe(410);
    expect(await site.stored()).not.toContain(name);
    expect((await site.upload(bytes, moderator)).status).toBe(410);
    expect((await site.audited()).at(-1)).toEqual({ by: "alan", action: "media:file:remove", target: `media:${name}` });
  });

  it("is recorded once, however often it's asked", async () => {
    const { name } = await stored();
    const before = (await site.audited()).length;

    const answers = await Promise.all([1, 2, 3].map(() => site.post(`${name}/remove`, moderator, { returnTo: REPORT })));

    expect(answers.map(({ status }) => status)).toEqual([303, 303, 303]);
    expect(await site.audited()).toHaveLength(before + 1);
  });

  it("takes the permission, a session and this site, and never redirects to another", async () => {
    const { name, url } = await stored();

    expect((await site.post(`${name}/remove`, "")).status).toBe(401);
    expect((await site.post(`${name}/remove`, ada)).status).toBe(403);
    expect((await site.post(`${name}/remove`, moderator, {}, "https://evil.test")).status).toBe(403);
    expect((await site.post(`${"0".repeat(64)}.png/remove`, moderator)).status).toBe(404);
    expect((await site.fetch(url)).status).toBe(200);

    const answer = await site.post(`${name}/remove`, moderator, { returnTo: "/a/..//evil.test/" });
    expect(answer.headers.get("location")).toBe("/wiki/");
  });

  it("reaches a vault with its own bucket at once, and clears that bucket when the vault is next asked", async () => {
    const { bytes, name } = await stored();
    await site.upload(bytes, moderator, { media: BLOG_MEDIA });
    expect(await site.stored(site.blogBucket)).toContain(name);

    await site.post(`${name}/remove`, moderator, { returnTo: REPORT });

    expect((await site.fetch(`${BLOG_MEDIA}/${name}/`)).status).toBe(410);
    await vi.waitFor(async () => expect(await site.stored(site.blogBucket)).not.toContain(name));
  });

  it("stands when the bucket refuses to delete, says so, and deletes later", async () => {
    const { name, url } = await stored();
    const hash = name.slice(0, 64);
    const actor = { id: "alan-id", handle: "alan" };
    const failing = { ...site.bucket, delete: () => Promise.reject(new Error("R2 is down")) };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await takeDown({ database: site.db, bucket: failing }, "wiki", hash, actor)).toBe("pending");
    expect((await site.fetch(url, { headers: { accept: "application/json" } })).status).toBe(410);

    await sweep({ database: site.db, bucket: site.bucket }, "wiki");
    expect(await site.stored()).not.toContain(name);
    quiet.mockRestore();
  });
});

it("deletes the file it takes down first, whatever backlog a broken bucket left", async () => {
  await site.db.batch(Array.from({ length: 150 }, (_, n) => site.db.prepare(`INSERT INTO media_files (hash, extension, bytes, uploader_id, created_at, removed_at)
    VALUES (?, 'png', 1, 'someone', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`).bind(n.toString(16).padStart(64, "0"))));
  const { name } = await stored(await png(9, 9));

  await site.post(`${name}/remove`, moderator, { returnTo: REPORT });

  expect(await site.stored()).not.toContain(name);
});

describe("a removed file's address", () => {
  it("shows a picture that says so where a page shows it, and words where a reader opens it", async () => {
    const image = await stored();
    const video = await stored(await readFile(new URL("./fixtures/clip.mp4", import.meta.url)));
    for (const { name } of [image, video]) await site.post(`${name}/remove`, moderator, { returnTo: REPORT });
    const asked = async (url: string, accept: string) => {
      const answer = await site.fetch(url, { headers: { accept } });
      return { status: answer.status, type: answer.headers.get("content-type"), cache: answer.headers.get("cache-control"), text: await answer.text() };
    };

    for (const [url, words] of [[image.url, "Image removed"], [video.url, "Video removed"]] as const) {
      expect(await asked(url, "image/avif,image/webp,*/*;q=0.8")).toEqual({ status: 410, type: "image/svg+xml", cache: "no-store", text: expect.stringContaining(words) });
    }
    expect(await asked(image.url, "text/html,*/*;q=0.8")).toMatchObject({ status: 410, type: "text/plain;charset=utf-8", text: "This file was removed from the site." });
    expect(await asked(image.url, "*/*")).toMatchObject({ status: 410, type: "application/json" });
  });
});

describe("allowing a file again", () => {
  it("lets the same file be uploaded again, brings nothing back, and is recorded", async () => {
    const { bytes, name, url } = await stored();
    await site.post(`${name}/remove`, moderator, { returnTo: REPORT });
    expect((await site.post(`${name}/allow`, ada, { returnTo: REPORT })).status).toBe(403);

    expect((await site.post(`${name}/allow`, moderator, { returnTo: REPORT })).status).toBe(303);

    expect((await site.fetch(url)).status).toBe(404);
    expect((await site.audited()).at(-1)).toEqual({ by: "alan", action: "media:file:allow", target: `media:${name}` });
    expect((await site.upload(bytes, moderator)).status).toBe(201);
    expect((await site.fetch(url)).status).toBe(200);
    // A second takedown deletes the new bytes, though the first already cleared this bucket.
    await site.post(`${name}/remove`, moderator, { returnTo: REPORT });
    expect(await site.stored()).not.toContain(name);
  });

  it("doesn't bring back a copy another vault hasn't deleted yet, and still has it deleted", async () => {
    const { bytes, name } = await stored();
    await site.upload(bytes, moderator, { media: BLOG_MEDIA });
    await site.post(`${name}/remove`, moderator, { returnTo: REPORT });
    await site.post(`${name}/allow`, moderator, { returnTo: REPORT });
    await site.upload(bytes, moderator);

    // The blog's bucket held the old copy until now, and nobody uploaded the file there again.
    expect((await site.fetch(`${BLOG_MEDIA}/${name}/`)).status).toBe(404);
    await sweep({ database: site.db, bucket: site.blogBucket as unknown as Bucket }, "blog");
    expect((await site.stored(site.blogBucket)).filter((key) => key.startsWith(name))).toEqual([]);
    expect((await site.fetch(`${MEDIA}/${name}/`)).status).toBe(200);
  });

  it("keeps a file uploaded again while the old copy was still being deleted", async () => {
    const { bytes, name, url } = await stored();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { ...site.bucket, delete: () => Promise.reject(new Error("R2 is down")) };
    await takeDown({ database: site.db, bucket: failing }, "wiki", name.slice(0, 64), { id: "alan-id", handle: "alan" });
    quiet.mockRestore();
    // The sweep has chosen what to delete when the file is allowed and uploaded again.
    const slow = { ...site.bucket, delete: async (keys: string | string[]) => {
      await site.post(`${name}/allow`, moderator, { returnTo: REPORT });
      expect((await site.upload(bytes, moderator)).status).toBe(201);
      await site.bucket.delete(keys);
    } };

    await sweep({ database: site.db, bucket: slow }, "wiki");

    expect((await site.fetch(url)).status).toBe(200);
  });

  it("changes nothing for a file the site still shows", async () => {
    const { name, url } = await stored();
    const before = (await site.audited()).length;

    await site.post(`${name}/allow`, moderator, { returnTo: REPORT });

    expect((await site.fetch(url)).status).toBe(200);
    expect(await site.audited()).toHaveLength(before);
  });
});
