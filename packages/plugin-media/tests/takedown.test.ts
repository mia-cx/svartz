import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { storeUpload, type Bucket } from "../src/server";
import { bucketId } from "../src/upload";
import { findFile, type Database, type Statement } from "../src/store";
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

// Every request for a file asks this first, a browser's check of its cached copy too, and D1 bills by rows read.
it("finds a file without reading the other files' copies", async () => {
  const { name } = await stored();
  await site.db.prepare("INSERT INTO media_copies (bucket, hash, key) SELECT 'elsewhere', 'other-' || value, 'other-' || value FROM json_each(?)")
    .bind(JSON.stringify(Array.from({ length: 200 }, (_, index) => index))).run();
  let read = 0;
  const counting = (statement: Statement): Statement => ({
    ...statement,
    bind: (...values) => counting(statement.bind(...values)),
    async all<Row>() {
      const answer = await statement.all<Row>();
      read += (answer as unknown as { meta: { rows_read: number } }).meta.rows_read;
      return answer;
    },
  });
  const db = { prepare: (query) => counting(site.db.prepare(query)) } as Database;

  expect((await findFile(db, name.split(".")[0]!))?.copies.size).toBe(1);
  expect(read).toBeGreaterThan(0);
  expect(read).toBeLessThan(10);
});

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

  it("reaches a vault with its own bucket at once, bytes and all", async () => {
    const { bytes, name } = await stored();
    await site.upload(bytes, moderator, { media: BLOG_MEDIA });
    expect(await site.stored(site.blogBucket)).toContain(name);

    await site.post(`${name}/remove`, moderator, { returnTo: REPORT });

    expect((await site.fetch(`${BLOG_MEDIA}/${name}/`)).status).toBe(410);
    expect(await site.stored(site.blogBucket)).not.toContain(name);
  });
});

describe("taking several files down at once", () => {
  const removeAll = (names: readonly string[], cookie: string, origin = ORIGIN) => site.fetch(`${MEDIA}/remove/`, {
    method: "POST", headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams([...names.map((name) => ["file", name]), ["returnTo", REPORT]]).toString(),
  });

  it("takes just those, bytes and all, with an entry each, and one that was down already gets none", async () => {
    const [first, second, down, kept] = [await stored(), await stored(), await stored(), await stored()];
    await site.post(`${down.name}/remove`, moderator, { returnTo: REPORT });
    const before = (await site.audited()).length;

    const answer = await removeAll([first.name, second.name, down.name, first.name, `${"0".repeat(64)}.png`, "nonsense"], moderator);

    expect([answer.status, answer.headers.get("location")]).toEqual([303, REPORT]);
    expect(await Promise.all([first, second, down, kept].map(async ({ url }) => (await site.fetch(url)).status))).toEqual([410, 410, 410, 200]);
    const left = await site.stored();
    expect([first, second, kept].map(({ name }) => left.includes(name))).toEqual([false, false, true]);
    const entries = (await site.audited()).slice(before);
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(expect.arrayContaining([first, second].map(({ name }) => ({ by: "alan", action: "media:file:remove", target: `media:${name}` }))));
  });

  it("leaves alone a file it was asked for that finishes uploading only after it looked", async () => {
    const { name, url } = await stored();
    const late = await png();
    const db: Database = {
      prepare: (query) => site.db.prepare(query),
      // Between looking the files up and taking them down.
      batch: async (statements) => {
        expect((await site.upload(late, moderator)).status).toBe(201);
        return site.db.batch(statements);
      },
    };

    const result = await takeDown(db, [site.bucket], "wiki", [name.split(".")[0]!, sha256(late)], { id: "alan", handle: "alan" });

    expect(result).toBe("removed");
    expect((await site.fetch(url)).status).toBe(410);
    expect((await site.fetch(`${MEDIA}/${sha256(late)}.png/`)).status).toBe(200);
  });

  it("takes the permission, a session, this site, and files the site has, up to a hundred", async () => {
    const { name, url } = await stored();

    expect((await removeAll([name], "")).status).toBe(401);
    expect((await removeAll([name], ada)).status).toBe(403);
    expect((await removeAll([name], moderator, "https://evil.test")).status).toBe(403);
    expect((await removeAll([], moderator)).status).toBe(404);
    expect((await removeAll([name, ...Array.from({ length: 100 }, (_, n) => `${String(n).padStart(64, "0")}.png`)], moderator)).status).toBe(400);
    expect((await site.fetch(`${MEDIA}/remove/`)).status).toBe(405);
    expect((await site.fetch(url)).status).toBe(200);
  });
});

/** Queue `count` deletions due at `at` in bucket `bucket`, answering their keys. */
async function queue(bucket: string, at: number, count = 150) {
  const keys = Array.from({ length: count }, () => `old/${crypto.randomUUID()}`);
  await site.db.batch(keys.map((key) => site.db.prepare("INSERT INTO media_deletions (key, bucket, hash, due_at) VALUES (?, ?, ?, ?)").bind(key, bucket, "0".repeat(64), at)));
  return keys;
}
const queued = async (bucket: string) => (await site.db.prepare("SELECT COUNT(*) AS n FROM media_deletions WHERE bucket = ?").bind(bucket).all<{ n: number }>()).results[0]!.n;

it("deletes the file it takes down first, whatever backlog a broken bucket left", async () => {
  await queue(await bucketId(site.bucket), 1);
  const { name } = await stored(await png(9, 9));

  await site.post(`${name}/remove`, moderator, { returnTo: REPORT });

  expect(await site.stored()).not.toContain(name);
});

it.each([
  ["it can't reach", async () => ({ id: "another Worker's", buckets: [] as Bucket[] })],
  ["that always fails", async () => {
    const failing: Bucket = { head: (key) => site.secondBucket.head(key), get: (key) => (site.secondBucket as unknown as Bucket).get(key, {}), put: () => Promise.reject(new Error("no")), delete: () => Promise.reject(new Error("R2 is down")) };
    return { id: await bucketId(site.secondBucket as unknown as Bucket), buckets: [failing] };
  }],
])("deletes an older copy though a full sweep's worth waits in a bucket %s", async (_case, other) => {
  const { id, buckets } = await other();
  const healthy = await bucketId(site.bucket);
  await sweep(site.db, [site.bucket], Date.now()).catch(() => {});
  await queue(healthy, 5, 3);
  await queue(id, Date.now() - 1000);

  await sweep(site.db, [...buckets, site.bucket]).catch(() => {});

  expect(await queued(healthy)).toBe(0);
  expect(await queued(id)).toBe(150);
  await site.db.prepare("DELETE FROM media_deletions WHERE bucket = ?").bind(id).run();
});

describe("two Workers that share accounts and each call their own bucket MEDIA", () => {
  const both = async (name: string) => [(await site.fetch(`${MEDIA}/${name}/`)).status, (await site.fetchSecond(`${MEDIA}/${name}/`)).status];

  it("keep a copy each: neither shows the other's, nor loses its own to it", async () => {
    const { bytes, name } = await stored();
    expect(await both(name)).toEqual([200, 404]);

    expect((await site.upload(bytes, moderator, { to: site.fetchSecond })).status).toBe(200);

    expect(await both(name)).toEqual([200, 200]);
    expect([await site.stored(), await site.stored(site.secondBucket)].map((names) => names.filter((each) => each === name).length)).toEqual([1, 1]);
  });

  it("share a takedown, and each deletes its own copy when it's next asked", async () => {
    const { bytes, name } = await stored();
    await site.upload(bytes, moderator, { to: site.fetchSecond });

    await site.post(`${name}/remove`, moderator, { returnTo: REPORT });

    expect(await site.stored()).not.toContain(name);
    // The first can't reach the second's bucket, and doesn't take it for clear.
    expect(await site.stored(site.secondBucket)).toContain(name);
    expect(await both(name)).toEqual([410, 410]);
    await vi.waitFor(async () => expect(await site.stored(site.secondBucket)).not.toContain(name));
  });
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

  it("changes nothing for a file the site still shows", async () => {
    const { name, url } = await stored();
    const before = (await site.audited()).length;

    await site.post(`${name}/allow`, moderator, { returnTo: REPORT });

    expect((await site.fetch(url)).status).toBe(200);
    expect(await site.audited()).toHaveLength(before);
  });
});

describe("uploads, takedowns and deletions in any order", () => {
  const real = () => ({
    head: (key: string) => site.bucket.head(key), get: (...get: Parameters<Bucket["get"]>) => site.bucket.get(...get),
    put: (...put: Parameters<Bucket["put"]>) => site.bucket.put(...put), delete: (keys: string | string[]) => site.bucket.delete(keys),
  });
  /** Send `bytes` as a script does, through a bucket that may be slow or broken. */
  const send = (bytes: Uint8Array, bucket: Bucket = real()) => storeUpload({ database: site.db, bucket }, {
    hash: sha256(bytes), bytes: bytes.byteLength, body: new Blob([bytes]).stream(), uploader: "someone", limits: { image: 5 },
  });
  const copies = async (name: string) => (await site.stored()).filter((stored) => stored === name).length;
  const status = async (name: string, media = MEDIA, init = {}) => (await site.fetch(`${media}/${name}/`, init)).status;
  const remove = (name: string) => site.post(`${name}/remove`, moderator);
  const allow = (name: string) => site.post(`${name}/allow`, moderator);

  /** What happens while one upload's bytes are on their way, how that upload ends, and what the site then shows. */
  it.each<[string, (bytes: Uint8Array, name: string) => Promise<unknown>, object, number]>([
    ["nothing", async () => {}, { created: true }, 200],
    ["the same file is stored by someone else", async (bytes) => send(bytes), { created: false }, 200],
    ["it's stored and taken down", async (bytes, name) => { await send(bytes); await remove(name); }, { refused: "removed" }, 410],
    ["it's stored, taken down and allowed", async (bytes, name) => { await send(bytes); await remove(name); await allow(name); }, { created: true }, 200],
    ["it's stored, taken down, allowed and stored again", async (bytes, name) => { await send(bytes); await remove(name); await allow(name); await send(bytes); }, { created: false }, 200],
    ["it's stored, taken down, allowed, stored and taken down again", async (bytes, name) => { await send(bytes); await remove(name); await allow(name); await send(bytes); await remove(name); }, { refused: "removed" }, 410],
  ])("while an upload arrives, %s", async (_case, meanwhile, outcome, shown) => {
    const bytes = await png();
    const name = `${sha256(bytes)}.png`;
    const slow: Bucket = { ...real(), put: async (...put) => {
      await meanwhile(bytes, name);
      return site.bucket.put(...put);
    } };

    expect(await send(bytes, slow)).toMatchObject(outcome);

    expect(await status(name)).toBe(shown);
    expect(await copies(name)).toBe(shown === 200 ? 1 : 0);
  });

  it("a losing upload's late cleanup leaves the file that was stored since", async () => {
    const bytes = await png();
    const name = `${sha256(bytes)}.png`;
    const slow: Bucket = {
      ...real(),
      put: async (...put) => { await send(bytes); await remove(name); return site.bucket.put(...put); },
      // It has lost, and is about to delete what it wrote.
      delete: async (keys) => { await allow(name); await send(bytes); await site.bucket.delete(keys); },
    };

    await send(bytes, slow);

    expect(await status(name)).toBe(200);
    expect(await copies(name)).toBe(1);
  });

  it("a file allowed and stored again during a deletion stays", async () => {
    const { bytes, name } = await stored();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await site.db.prepare("UPDATE media_files SET removed_at = '2026-12-02T00:00:00.000Z' WHERE hash = ?").bind(sha256(bytes)).run();
    await site.db.batch([
      site.db.prepare("INSERT INTO media_deletions (key, bucket, hash, due_at) SELECT key, bucket, hash, 0 FROM media_copies WHERE hash = ?").bind(sha256(bytes)),
      site.db.prepare("DELETE FROM media_copies WHERE hash = ?").bind(sha256(bytes)),
    ]);
    const slow: Bucket = { ...real(), delete: async (keys) => { await allow(name); await send(bytes); await site.bucket.delete(keys); } };

    await sweep(site.db, [slow]);
    quiet.mockRestore();

    expect(await status(name)).toBe(200);
    expect(await copies(name)).toBe(1);
  });

  it("a copy that only seemed lost is deleted once another replaces it", async () => {
    const { bytes, name } = await stored();
    const forgetful: Bucket = { ...real(), head: async () => null };

    expect(await send(bytes, forgetful)).toMatchObject({ created: false });

    expect(await status(name)).toBe(200);
    await sweep(site.db, [real()]);
    expect(await copies(name)).toBe(1);
    expect(await status(name)).toBe(200);
  });

  it("a vault whose copy was removed doesn't show the file because another stored it again", async () => {
    const { bytes, name } = await stored();
    await site.upload(bytes, moderator, { media: BLOG_MEDIA });
    const etag = (await site.fetch(`${BLOG_MEDIA}/${name}/`)).headers.get("etag")!;
    await remove(name);
    await allow(name);
    await site.upload(bytes, moderator);

    expect(await status(name)).toBe(200);
    expect(await status(name, BLOG_MEDIA)).toBe(404);
    expect(await status(name, BLOG_MEDIA, { method: "HEAD" })).toBe(404);
    expect(await status(name, BLOG_MEDIA, { headers: { "if-none-match": etag } })).toBe(404);
  });

  it("a takedown stands when the bucket refuses to delete, says so, and the bytes go later", async () => {
    const { bytes, name } = await stored();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: Bucket = { ...real(), delete: () => Promise.reject(new Error("R2 is down")) };

    expect(await takeDown(site.db, [broken], "wiki", [sha256(bytes)], { id: "alan-id", handle: "alan" })).toBe("pending");
    expect(await status(name, MEDIA, { headers: { accept: "application/json" } })).toBe(410);
    await vi.waitFor(async () => expect(await copies(name)).toBe(0));
    quiet.mockRestore();
  });

  it("an upload that dies after sending its bytes leaves nothing for good", async () => {
    const bytes = await png();
    const name = `${sha256(bytes)}.png`;
    const dying: Bucket = { ...real(), put: async (...put) => { await site.bucket.put(...put); throw new Error("The Worker stopped"); } };
    await expect(send(bytes, { ...dying, delete: () => Promise.reject(new Error("The Worker stopped")) })).rejects.toThrow("The Worker stopped");
    expect(await copies(name)).toBe(1);

    await sweep(site.db, [real()], Date.now() + 2 * 24 * 3_600_000);

    expect(await copies(name)).toBe(0);
    expect(await status(name)).toBe(404);
  });
});
