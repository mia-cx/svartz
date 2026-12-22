/** What the browser script gives the editor: files sent from a real browser to the deployed Worker. */
import { describe, expect, it, vi } from "vitest";
import { provides } from "../src/browser";
import type { UploadError } from "../src/uploader";

const as = (handle: string) => provides({ mountPath: "/wiki" }, { base: `/as/${handle}` }).uploads();
const file = (bytes: BlobPart, name = "picture") => new File([bytes], name);
const MEGABYTE = 1024 * 1024;

let made = 0;
/** A PNG no other call makes. */
async function png(): Promise<Blob> {
  const canvas = new OffscreenCanvas(40, 30);
  const context = canvas.getContext("2d")!;
  context.fillStyle = `rgb(${++made} 80 90)`;
  context.fillRect(0, 0, 40, 30);
  return canvas.convertToBlob({ type: "image/png" });
}
const padded = async (blob: Blob, bytes: number) => new Blob([blob, new Uint8Array(bytes - blob.size)]);
const failure = (sending: Promise<unknown>) => sending.then(() => expect.unreachable(), ({ message, retry }: UploadError) => ({ message, retry }));

describe("a reader's uploads", () => {
  it("are offered for the kinds the account may send, and not to a guest or where the site has none", async () => {
    expect((await as("ada"))?.types).toEqual({ image: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"] });
    // WebM is a video too, but isn't cleaned, so a site turns it on by itself.
    expect((await as("grace"))!.types).toMatchObject({ video: ["video/mp4"], file: ["application/pdf"] });
    expect(await as("guest")).toBeUndefined();
    expect(await provides({ mountPath: "/none" }, { base: "" }).uploads()).toBeUndefined();
  });
});

describe("sending a file", () => {
  it("stores it, says how far it is, and takes one the site already has as sent", async () => {
    const uploads = (await as("ada"))!;
    const picture = file(await png());
    const progress: number[] = [];

    const media = await uploads.send(picture, { onprogress: (sent) => progress.push(sent) });

    expect(media.reference).toMatch(/^media:[0-9a-f]{64}\.png#40x30$/);
    expect(progress.at(-1)).toBe(1);
    expect((await uploads.send(picture)).reference).toBe(media.reference);
  });

  it("leaves out where and with what a photo was taken, and keeps it the right way up", async () => {
    const taken = await (await fetch("/made/photo.jpeg")).blob();
    expect(await taken.text()).toContain("PhoneCorp");

    const { name, width, height } = await (await as("ada"))!.send(file(taken));

    const stored = await (await fetch(`/as/guest/wiki/_svartz/media/${name}/`)).blob();
    expect(await stored.text()).not.toContain("PhoneCorp");
    const shown = await createImageBitmap(stored);
    expect([width, height, shown.width, shown.height]).toEqual([300, 400, 300, 400]);
  });

  it.each(["jpeg", "png", "webp", "avif", "gif"])("gives a %s photo the size a page shows it at, however it was held", async (format) => {
    for (const orientation of [1, 3, 6, 8]) {
      const taken = await (await fetch(`/made/photo.${format}?orientation=${orientation}`)).blob();
      const { name, width, height } = await (await as("ada"))!.send(file(taken));
      const shown = new Image();
      shown.src = `/as/guest/wiki/_svartz/media/${name}/`;
      await shown.decode();
      expect([orientation, width, height]).toEqual([orientation, shown.naturalWidth, shown.naturalHeight]);
    }
  });

  it.each([
    ["one over its limit", async () => padded(new Blob([(await png())]), 41 * MEGABYTE), {}, "Your account can upload images of up to 10 MB. This one is 41 MB."],
    ["a kind the account may not send", async () => new Blob(["%PDF-1.7\n"]), {}, "Your account can't upload PDFs."],
    ["another kind than the place takes", async () => new Blob(["%PDF-1.7\n"]), { only: "image" as const }, "This isn't an image."],
    ["a type the site doesn't store", async () => new Blob(["<svg/>"]), {}, "Upload a PNG, JPEG, GIF, WebP or AVIF image, an MP4 or WebM video, or a PDF."],
    ["a HEIC photo", async () => new Blob(["\0\0\0\x18ftypheic\0\0\0\0mif1heic"]), {}, "HEIC photos can't be shown on the web. Save it as a JPEG, then upload that."],
    ["a photo that can't be cleaned", async () => (await png()).slice(0, 60), {}, "Its location and camera details can't be removed. Save it as a new JPEG or PNG, then upload that."],
  ])("refuses %s before any of it is sent", async (_case, make, options, message) => {
    const uploads = (await as("ada"))!;
    const open = vi.spyOn(XMLHttpRequest.prototype, "open");
    expect(await failure(uploads.send(file(await make()), options))).toEqual({ message, retry: false });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("can be tried again when the connection breaks, and stops when asked", async () => {
    const { send } = await import("../src/uploader");
    const picture = file(await png());
    expect(await failure(send("/as/offline/wiki/_svartz/media/", { image: 10 }, picture))).toEqual({
      message: "Couldn't reach the site. Check your connection and try again.", retry: true,
    });
    const stop = new AbortController();
    const sending = send("/as/ada/wiki/_svartz/media/", { image: 10 }, picture, { signal: stop.signal });
    stop.abort();
    await expect(sending).rejects.toHaveProperty("name", "AbortError");
  });
});
