import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { expect, it } from "vitest";
import { identify } from "../src/identify";

const picture = () => sharp({ create: { width: 60, height: 40, channels: 4, background: { r: 200, g: 80, b: 90, alpha: 0.5 } } });
const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url));

it.each([
  ["a PNG", () => picture().png().toBuffer(), "png"],
  ["a JPEG", () => picture().jpeg().toBuffer(), "jpg"],
  ["a progressive JPEG with a colour profile", () => picture().jpeg({ progressive: true }).withIccProfile("p3").toBuffer(), "jpg"],
  ["a GIF", () => picture().gif().toBuffer(), "gif"],
  ["a lossy WebP with alpha", () => picture().webp().toBuffer(), "webp"],
  ["a lossy WebP", () => picture().removeAlpha().webp().toBuffer(), "webp"],
  ["a lossless WebP", () => picture().webp({ lossless: true }).toBuffer(), "webp"],
  ["an AVIF", () => picture().avif().toBuffer(), "avif"],
])("measures %s", async (_case, make, extension) => {
  expect(identify(await make())).toEqual({ extension, size: { width: 60, height: 40 } });
});

it("measures a photo taken sideways as browsers show it", async () => {
  expect(identify(await picture().jpeg().withMetadata({ orientation: 6 }).toBuffer())).toEqual({ extension: "jpg", size: { width: 40, height: 60 } });
});

it.each([["clip.mp4", "mp4"], ["clip.webm", "webm"]])("knows %s", async (name, extension) => {
  expect(identify(await fixture(name))).toEqual({ extension });
});

it.each([
  ["nothing", ""],
  ["a PNG that claims to be 100,000 pixels wide", "\x89PNG\r\n\x1a\n\0\0\0\rIHDR\x00\x01\x86\xa0\x00\x00\x00\x01"],
  ["a Matroska video", "\x1a\x45\xdf\xa3\x93\x42\x82\x88matroska"],
  ["a QuickTime video", "\0\0\0\x14ftypqt  \0\0\0\0qt  "],
  ["a HEIC photo", "\0\0\0\x14ftypheic\0\0\0\0mif1"],
  ["XML", '<?xml version="1.0"?><svg/>'],
])("refuses %s", (_case, text) => {
  expect(identify(Buffer.from(text, "latin1"))).toBeUndefined();
});

it.each([
  ["a PNG cut off before its size", "\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0", "png"],
  ["a JPEG with a segment of no length", "\xff\xd8\xff\xe0\0\0\xff\xe0\0\0", "jpg"],
  ["a JPEG with nothing but padding", `\xff\xd8${"\xff".repeat(2000)}`, "jpg"],
  ["an AVIF whose boxes run in circles", "\0\0\0\x10ftypavif\0\0\0\0\0\0\0\0meta", "avif"],
])("finds no size in %s", (_case, text, extension) => {
  expect(identify(Buffer.from(text, "latin1"))).toEqual({ extension });
});

it("gives up on an AVIF that hides its size behind thousands of boxes", async () => {
  const avif = await picture().avif().toBuffer();
  // The file type box, `free` boxes, then the rest of a real AVIF.
  const start = avif.readUInt32BE(0);
  const padding = Buffer.from("\0\0\0\x08free".repeat(20_000), "latin1");

  expect(identify(Buffer.concat([avif.subarray(0, start), padding, avif.subarray(start)]))).toEqual({ extension: "avif" });
});
