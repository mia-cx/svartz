import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { storeUpload } from "../src/server";
import { sha256, startSite } from "./harness";

it("stores a file from a Node script with the site's bindings, and skips it on a rerun", async () => {
  const site = await startSite();
  try {
    // Longer than the part read to identify it, which a Worker streams and Node can't.
    const bytes = Buffer.concat([await readFile(new URL("./fixtures/clip.webm", import.meta.url)), Buffer.alloc(1024 * 1024)]);
    const send = () => storeUpload({ database: site.db, bucket: site.bucket, bucketName: "MEDIA" }, {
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
    const send = (claimed: number) => storeUpload({ database: site.db, bucket: site.bucket, bucketName: "MEDIA" }, {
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
