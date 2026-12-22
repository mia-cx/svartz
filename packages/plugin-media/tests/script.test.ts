import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { storeUpload } from "../src/server";
import sharp from "sharp";
import { MEDIA, png, sha256, startSite } from "./harness";

it("stores a file from a Node script with the site's bindings, and skips it on a rerun", async () => {
  const site = await startSite();
  try {
    // Longer than the part read to identify it, which a Worker streams and Node can't.
    const bytes = Buffer.concat([await readFile(new URL("./fixtures/clip.webm", import.meta.url)), Buffer.alloc(1024 * 1024)]);
    const send = () => storeUpload({ database: site.db, bucket: site.bucket }, {
      hash: sha256(bytes), bytes: bytes.byteLength, body: new Blob([bytes]).stream(), uploader: "importer", limits: { video: 5 },
    });

    expect(await send()).toMatchObject({ created: true, media: { reference: `media:${sha256(bytes)}.webm` } });
    expect(await send()).toMatchObject({ created: false, media: { reference: `media:${sha256(bytes)}.webm` } });
    expect(await site.stored()).toEqual([`${sha256(bytes)}.webm`]);
  } finally {
    await site.dispose();
  }
});

it("refuses a file that isn't as long as the script says, which would slip past the limit and break its ranges", async () => {
  const site = await startSite();
  try {
    const bytes = Buffer.concat([await readFile(new URL("./fixtures/clip.webm", import.meta.url)), Buffer.alloc(2 * 1024 * 1024)]);
    const send = (claimed: number) => storeUpload({ database: site.db, bucket: site.bucket }, {
      hash: sha256(bytes), bytes: claimed, body: new Blob([bytes]).stream(), uploader: "importer", limits: { video: 1 },
    });

    expect(await send(1000)).toMatchObject({ refused: "wrong_hash" });
    expect(await send(1024 * 1024)).toMatchObject({ refused: "wrong_hash" });
    expect(await send(bytes.byteLength)).toMatchObject({ refused: "too_large" });
    expect(await site.stored()).toEqual([]);
  } finally {
    await site.dispose();
  }
});

it("refuses a file over its limit after reading only its start, from a script too", async () => {
  const site = await startSite();
  try {
    const CHUNK = 64 * 1024;
    const start = await readFile(new URL("./fixtures/clip.webm", import.meta.url));
    const chunks = 160;
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = new Uint8Array(CHUNK);
        if (sent === 0) chunk.set(start);
        sent++;
        controller.enqueue(chunk);
        if (sent === chunks) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    }, { highWaterMark: 0 });

    const result = await storeUpload({ database: site.db, bucket: site.bucket }, { hash: "a".repeat(64), bytes: chunks * CHUNK, body, uploader: "importer", limits: { video: 1 } });

    expect(result).toMatchObject({ refused: "too_large" });
    // The 512 KiB it takes to tell what a file is.
    expect(sent).toBe(8);
    expect(cancelled).toBe(true);
  } finally {
    await site.dispose();
  }
});

/** `bytes` 64 KiB at a time, as a file or a network sends them. */
const inChunks = (bytes: Uint8Array) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (let at = 0; at < bytes.byteLength; at += 64 * 1024) controller.enqueue(new Uint8Array(bytes.subarray(at, at + 64 * 1024)));
    controller.close();
  },
});

/** A real JPEG whose size comes after `padding` bytes of colour profile and other metadata, as some cameras and editors write. */
async function lateJpeg(padding: number) {
  const jpeg = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#4a7dbd" } }).jpeg().toBuffer();
  const segment = Buffer.concat([Buffer.from([0xff, 0xe2, 0xff, 0xff]), Buffer.alloc(0xffff - 2)]);
  return Buffer.concat([jpeg.subarray(0, 2), ...Array.from({ length: Math.ceil(padding / segment.length) }, () => segment), jpeg.subarray(2)]);
}

it("measures a photo whose size comes after more than half a megabyte of metadata, from a script and in a Worker", async () => {
  const site = await startSite();
  try {
    const bytes = await lateJpeg(600 * 1024);
    const send = storeUpload({ database: site.db, bucket: site.bucket }, {
      hash: sha256(bytes), bytes: bytes.byteLength, body: inChunks(bytes), uploader: "importer", limits: { image: 5 },
    });
    expect(await send).toMatchObject({ created: true, media: { reference: `media:${sha256(bytes)}.jpg#60x40` } });

    const other = await lateJpeg(700 * 1024);
    const answer = await site.upload(other, await site.signIn("ada"));
    expect([answer.status, await answer.json()]).toMatchObject([201, { media: { width: 60, height: 40 } }]);
    const served = await site.fetch(`${MEDIA}/${sha256(other)}.jpg/`);
    expect(sha256(new Uint8Array(await served.arrayBuffer()))).toBe(sha256(other));
  } finally {
    await site.dispose();
  }
});
