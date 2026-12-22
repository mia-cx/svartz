import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOG_MEDIA, MEDIA, ORIGIN, png, sha256, startSite } from "./harness";

let site: Awaited<ReturnType<typeof startSite>>;
let ada: string;
let editor: string;

beforeAll(async () => {
  site = await startSite();
  ada = await site.signIn("ada");
  editor = await site.signIn("grace", ["editors"]);
});
afterAll(() => site.dispose());

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url));
const MEGABYTE = 1024 * 1024;
/** `start` followed by zeros up to `bytes`: a file of a known type and any size. */
const padded = (start: Uint8Array, bytes: number) => Buffer.concat([start, Buffer.alloc(bytes - start.byteLength)]);

describe("what an account may upload", () => {
  const limits = async (cookie?: string) => {
    const answer = await site.fetch(`${MEDIA}/`, { headers: cookie ? { cookie } : {} });
    expect([answer.status, answer.headers.get("cache-control")]).toEqual([200, "no-store"]);
    return (await answer.json() as { limits: unknown }).limits;
  };

  it("is what its roles allow, and nothing for a guest", async () => {
    expect(await limits(ada)).toEqual({ image: 10 });
    expect(await limits(editor)).toEqual({ image: 10, video: 50, file: 20 });
    expect(await limits()).toEqual({});
  });

  it("is nothing once an account may no longer upload here", async () => {
    const banned = await site.signIn("eve");
    await site.grant("eve", "media:uploads:write", "deny");
    expect(await limits(banned)).toEqual({});
  });
});

describe("uploading", () => {
  it("stores an image under its own hash and answers the reference pages use, with its size", async () => {
    const bytes = await png(40, 30);
    const answer = await site.upload(bytes, ada);

    const name = `${sha256(bytes)}.png`;
    expect(answer.status).toBe(201);
    expect(await answer.json()).toEqual({
      media: { reference: `media:${name}#40x30`, name, type: "image/png", bytes: bytes.byteLength, width: 40, height: 30 },
    });
    const served = await site.fetch(`${MEDIA}/${name}/`);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it("stores a file sent many times at once, and again later, once", async () => {
    const bytes = await png();
    const before = (await site.stored()).length;

    const racing = await Promise.all(Array.from({ length: 5 }, () => site.upload(bytes, ada)));
    const later = await site.upload(bytes, editor);

    expect(racing.map(({ status }) => status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(later.status).toBe(200);
    expect(((await later.json()) as { media: { name: string } }).media.name).toBe(`${sha256(bytes)}.png`);
    expect(await site.stored()).toHaveLength(before + 1);
    const { results } = await site.db.prepare("SELECT hash FROM media_files WHERE hash = ?").bind(sha256(bytes)).all();
    expect(results).toHaveLength(1);
  });

  it("stores a file again where its bytes are missing: another vault's bucket, or one that lost it", async () => {
    const bytes = await png();
    const name = `${sha256(bytes)}.png`;
    const served = async (media: string) => (await site.fetch(`${media}/${name}/`)).status;
    await site.upload(bytes, ada);

    expect(await served(BLOG_MEDIA)).toBe(404);
    expect((await site.upload(bytes, ada, { media: BLOG_MEDIA })).status).toBe(200);
    expect(await served(BLOG_MEDIA)).toBe(200);

    await site.bucket.delete((await site.keys(name)));
    expect(await served(MEDIA)).toBe(404);
    expect((await site.upload(bytes, ada)).status).toBe(200);
    expect(await served(MEDIA)).toBe(200);

    // One row for the site, so taking it down reaches every vault.
    await site.db.prepare("UPDATE media_files SET removed_at = '2026-12-02T00:00:00.000Z' WHERE hash = ?").bind(sha256(bytes)).run();
    expect([await served(MEDIA), await served(BLOG_MEDIA)]).toEqual([410, 410]);
  });

  it("takes a video larger than it holds in memory, from an account whose role may", async () => {
    const bytes = padded(await fixture("clip.mp4"), 12 * MEGABYTE);

    const answer = await site.upload(bytes, editor);

    expect(answer.status).toBe(201);
    const { media } = await answer.json() as { media: { name: string } };
    const served = await site.fetch(`${MEDIA}/${media.name}/`);
    expect(sha256(new Uint8Array(await served.arrayBuffer()))).toBe(sha256(bytes));
  });

  it.each([
    ["an image over the limit", async () => padded(await png(), 10 * MEGABYTE + 1), 413, "Your account can upload images of up to 10 MB."],
    ["a video, which only editors may send", () => fixture("clip.mp4"), 403, "Your account can't upload videos."],
    ["a WebM video, which nobody may send unless the site says so", () => fixture("clip.webm"), 403, "Your account can't upload WebM videos."],
    ["a PDF, which only editors may send", async () => Buffer.from("%PDF-1.7\n"), 403, "Your account can't upload PDFs."],
  ])("refuses %s, and stores nothing", async (_case, make, status, message) => {
    const before = await site.stored();
    const answer = await site.upload(await make(), ada);

    expect(answer.status).toBe(status);
    expect(await answer.json()).toMatchObject({ message });
    expect(await site.stored()).toEqual(before);
  });

  it.each([
    ["SVG", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ["HTML", "<!doctype html><script>alert(1)</script>"],
    ["HTML behind a PNG's first bytes", "\x89PNG\r\n\x1a\n<!doctype html><script>alert(1)</script>"],
    ["JavaScript", "alert(1)"],
  ])("refuses %s whatever type it claims", async (_case, text) => {
    const before = await site.stored();
    const answer = await site.upload(Buffer.from(text, "latin1"), editor, { headers: { "content-type": "image/png" } });

    expect(answer.status).toBe(415);
    expect(await site.stored()).toEqual(before);
  });

  it("refuses bytes that aren't the file their address names, small or streamed", async () => {
    const before = await site.stored();
    const small = await site.upload(await png(), editor, { hash: "a".repeat(64) });
    const streamed = await site.upload(padded(await fixture("clip.mp4"), MEGABYTE), editor, { hash: "b".repeat(64) });

    expect([small.status, streamed.status]).toEqual([400, 400]);
    expect(await site.stored()).toEqual(before);
  });

  it("refuses guests, other sites, and accounts denied the permission", async () => {
    const bytes = await png();
    const denied = await site.signIn("mallory");
    await site.db.prepare(`INSERT INTO auth_grants (actor_type, actor_id, object, permission, value, updated_at)
      SELECT 'account', id, 'vault:wiki', 'media:uploads:write', 'deny', '2026-12-01T00:00:00.000Z' FROM auth_accounts WHERE handle = 'mallory'`).run();

    expect((await site.upload(bytes, "")).status).toBe(401);
    expect((await site.upload(bytes, ada, { headers: { origin: "https://evil.test" } })).status).toBe(403);
    expect((await site.upload(bytes, denied)).status).toBe(403);
    expect((await site.fetch(`${MEDIA}/${sha256(bytes)}.png/`)).status).toBe(404);
  });

  it("stops an account at its uploads for the hour, however many it sends at once", async () => {
    const flood = await site.signIn("flood");
    const bytes = await png();

    const answers = await Promise.all(Array.from({ length: 65 }, () => site.upload(bytes, flood)));

    // The harness allows 60.
    expect(answers.filter(({ status }) => status === 429)).toHaveLength(5);
  });
});

describe("serving", () => {
  const upload = async (bytes: Uint8Array) => {
    const { media } = await (await site.upload(bytes, editor)).json() as { media: { name: string } };
    return `${MEDIA}/${media.name}/`;
  };

  it("shows an image inline, and holds a browser to its type with no scripts, even with HTML inside", async () => {
    const polyglot = Buffer.concat([await png(), Buffer.from("<script>alert(1)</script>")]);
    const { headers } = await site.fetch(await upload(polyglot));

    expect(headers.get("content-type")).toBe("image/png");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("content-disposition")).toMatch(/^inline;/);
    expect(headers.get("content-security-policy")).toMatch(/^default-src 'none';.* sandbox/);
    expect(headers.get("content-security-policy")).not.toMatch(/script|allow-scripts/);
  });

  it("downloads a PDF instead of opening it", async () => {
    const { headers } = await site.fetch(await upload(Buffer.from("%PDF-1.4\nreport")));

    expect(headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  it("sends the parts of a video a player asks for", async () => {
    const bytes = await fixture("clip.mp4");
    const url = await upload(bytes);
    const part = async (range: string) => {
      const answer = await site.fetch(url, { headers: { range } });
      return { status: answer.status, range: answer.headers.get("content-range"), body: Buffer.from(await answer.arrayBuffer()) };
    };

    expect(await part("bytes=0-99")).toEqual({ status: 206, range: `bytes 0-99/${bytes.length}`, body: bytes.subarray(0, 100) });
    expect(await part("bytes=3000-")).toEqual({ status: 206, range: `bytes 3000-${bytes.length - 1}/${bytes.length}`, body: bytes.subarray(3000) });
    expect(await part("bytes=-10")).toEqual({ status: 206, range: `bytes ${bytes.length - 10}-${bytes.length - 1}/${bytes.length}`, body: bytes.subarray(-10) });
    expect(await part(`bytes=${bytes.length}-`)).toMatchObject({ status: 416, range: `bytes */${bytes.length}` });
  });

  it("answers 410 from the next request on once a file is taken down, even where it was cached, and refuses it again", async () => {
    const bytes = await png();
    const url = await upload(bytes);
    const first = await site.fetch(url);
    const cached = { "if-none-match": first.headers.get("etag")! };
    // A browser must ask before each use, and SvelteKit's edge cache skips a response marked either way.
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect((await site.fetch(url, { headers: cached })).status).toBe(304);

    await site.db.prepare("UPDATE media_files SET removed_at = '2026-12-02T00:00:00.000Z' WHERE hash = ?").bind(sha256(bytes)).run();

    expect((await site.fetch(url, { headers: cached })).status).toBe(410);
    expect((await site.fetch(url, { headers: { range: "bytes=0-9" } })).status).toBe(410);
    expect((await site.upload(bytes, editor)).status).toBe(410);
  });

  it("answers 404 for a file it never had, and for one asked for as another type", async () => {
    const url = await upload(await png());

    expect((await site.fetch(`${MEDIA}/${"0".repeat(64)}.png/`)).status).toBe(404);
    expect((await site.fetch(url.replace(".png", ".pdf"))).status).toBe(404);
    expect((await site.fetch(`${MEDIA}/..%2Fsecret/`)).status).toBe(404);
  });
});

it("says which binding is missing", async () => {
  const { default: mediaServer } = await import("../src/server");
  const { handle } = mediaServer({ bucket: { env: "MEDIA" }, buckets: ["MEDIA"], limits: {}, uploadsPerHour: 1 }, undefined) as { handle: (request: Request, context: unknown) => Promise<Response> };
  const answer = await handle(new Request(`${ORIGIN}${MEDIA}/${"0".repeat(64)}.png/`), { env: { SVARTZ_DB: site.db }, base: MEDIA, vault: { id: "wiki" } });

  expect(answer.status).toBe(503);
  expect(await answer.json()).toMatchObject({ message: "Bind an R2 bucket as MEDIA." });
});
