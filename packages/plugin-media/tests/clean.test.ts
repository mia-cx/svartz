/**
 * Photos as cameras and phones write them, made with the encoders behind most of them (libjpeg, libpng, libwebp and
 * libaom), before and after cleaning: nothing about the camera is left, and every pixel is where it was.
 */
import { readFile } from "node:fs/promises";
import sharp, { type Sharp } from "sharp";
import { describe, expect, it } from "vitest";
import { clean, UncleanError } from "../src/clean";
import { identify } from "../src/identify";

const MAKE = "PhoneCorp";
/** What must never leave the browser, as it is written in EXIF, XMP and comments. */
const SECRETS = [MAKE, "Owner Name", "2026:08:01", "GPSLatitude", "secret note"];
const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="51,30.0N"/></rdf:RDF></x:xmpmeta>`;

/** A picture with a different colour in each part, so turning or cropping it shows, with a photo's notes in it. */
function photo(orientation?: number): Sharp {
  const [width, height] = [48, 32];
  const pixels = Buffer.from(Array.from({ length: width * height }, (_, at) => [(at % width) * 5, Math.floor(at / width) * 7, (at * 13) % 256]).flat());
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .withExif({ IFD0: { Make: MAKE, Artist: "Owner Name", DateTime: "2026:08:01 12:00:00" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "0/1 7/1 0/1" } })
    .withXmp(XMP)
    .withIccProfile("p3", { attach: true })
    .withMetadata({ ...(orientation && { orientation }) });
}

const cleaned = (file: Buffer) => Buffer.from(clean(Uint8Array.from(file)));
const holds = (file: Buffer) => SECRETS.filter((secret) => file.includes(secret) || file.includes(Buffer.from(secret, "utf16le")));
/** What a browser draws: the pixels, turned as the file says. */
const drawn = async (file: Buffer) => sharp(file, { animated: true }).autoOrient().raw().toBuffer({ resolveWithObject: true });

describe.each([
  ["JPEG", (made: Sharp) => made.jpeg({ quality: 90 })],
  ["progressive JPEG", (made: Sharp) => made.jpeg({ progressive: true })],
  ["PNG", (made: Sharp) => made.png()],
  ["WebP", (made: Sharp) => made.webp({ quality: 80 })],
  ["lossless WebP", (made: Sharp) => made.webp({ lossless: true })],
  ["AVIF", (made: Sharp) => made.avif({ quality: 60 })],
])("a %s photo", (name, encode) => {
  it("loses where and with what it was taken, and nothing of the picture", async () => {
    const before = await encode(photo()).toBuffer();
    // The camera data is really there to begin with.
    expect(holds(before)).toContain(MAKE);
    expect((await sharp(before).metadata()).exif).toBeDefined();
    const after = cleaned(before);

    expect(holds(after)).toEqual([]);
    const { xmp, exif, icc } = await sharp(after).metadata();
    // An AVIF says where its picture is by its place in the file, so there the notes are blanked rather than cut out.
    expect([xmp, exif].flatMap((notes) => [...(notes ?? [])]).filter((byte) => byte !== 0)).toEqual([]);
    expect(icc).toBeDefined();
    expect(await drawn(after)).toEqual(await drawn(before));
    expect(identify(after)).toEqual(identify(before));
    // Cleaning again finds nothing more to do.
    expect(cleaned(after).equals(after)).toBe(true);
  });

  it.each([2, 3, 4, 5, 6, 7, 8])("still shows the right way up when it was taken at orientation %i", async (orientation) => {
    const before = await encode(photo(orientation)).toBuffer();
    const after = cleaned(before);
    expect(holds(after)).toEqual([]);
    expect(await drawn(after)).toEqual(await drawn(before));
    if (name !== "AVIF") expect((await sharp(after).metadata()).orientation).toBe(orientation);
  });
});

describe("an animation", () => {
  const frames = Buffer.from(Array.from({ length: 16 * 48 * 3 }, (_, at) => (at * 7 + Math.floor(at / 768) * 60) % 256));
  const moving = () => sharp(frames, { raw: { width: 16, height: 48, channels: 3, pageHeight: 16 } });

  it.each([["GIF", () => moving().gif({ loop: 3, delay: [100, 200, 300] })], ["WebP", () => moving().webp({ loop: 3, delay: [100, 200, 300], lossless: true })]])("in %s keeps its frames, timing and repeats", async (_, encode) => {
    const before = await encode().toBuffer();
    const after = cleaned(before);
    const { pages, delay, loop } = await sharp(after, { animated: true }).metadata();
    expect([pages, delay, loop]).toEqual([3, [100, 200, 300], 3]);
    expect(await drawn(after)).toEqual(await drawn(before));
  });

  it("loses a GIF's comments and other applications' data", async () => {
    const gif = await moving().gif().toBuffer();
    const block = (label: number, ...parts: string[]) => Buffer.concat([Buffer.of(0x21, label), ...parts.map((part) => Buffer.concat([Buffer.of(part.length), Buffer.from(part)])), Buffer.of(0)]);
    // Before the first frame, where encoders put them.
    const first = gif.indexOf(Buffer.of(0x21, 0xf9));
    const before = Buffer.concat([gif.subarray(0, first), block(0xfe, "secret note"), block(0xff, "XMP DataXMP", "GPSLatitude"), gif.subarray(first)]);
    const after = cleaned(before);
    expect([holds(before).length, holds(after)]).toEqual([2, []]);
    expect(await drawn(after)).toEqual(await drawn(gif));
  });
});

describe("what hides in odd places", () => {
  const jpeg = () => photo().jpeg().toBuffer();
  const segment = (marker: number, content: Buffer) => Buffer.concat([Buffer.of(0xff, marker, (content.length + 2) >> 8, (content.length + 2) & 255), content]);

  it("goes: comments, Photoshop's notes, and a second photo or a video behind the first", async () => {
    const plain = await jpeg();
    const before = Buffer.concat([
      plain.subarray(0, 2), segment(0xfe, Buffer.from("secret note")), segment(0xed, Buffer.from(`Photoshop 3.0\0${MAKE}`)), segment(0xe2, Buffer.from(`MPF\0${MAKE}`)), plain.subarray(2),
      // As phones append a preview with camera data of its own, or the seconds around the shot.
      plain, await readFile(new URL("./fixtures/clip-located.mp4", import.meta.url)),
    ]);
    const after = cleaned(before);
    expect(holds(after)).toEqual([]);
    expect(after.includes("51.5007")).toBe(false);
    expect(after.length).toBeLessThan(plain.length);
    expect(await drawn(after)).toEqual(await drawn(plain));
  });

  it("goes from a JPEG's own preview, which can show what was cropped away", async () => {
    const plain = await photo().jpeg({ quality: 90 }).toBuffer();
    // As older cameras and editors write it: 4 by 3 pixels in the JFIF segment, and a second preview after it.
    const pixels = Buffer.alloc(4 * 3 * 3, "PREVIEW");
    const jfif = (rest: number[], more = Buffer.alloc(0)) => segment(0xe0, Buffer.concat([Buffer.from("JFIF\0"), Buffer.from([1, 2, 1, 0, 72, 0, 96, ...rest]), more]));
    const before = Buffer.concat([
      plain.subarray(0, 2), jfif([4, 3], pixels), segment(0xe0, Buffer.concat([Buffer.from("JFXX\0"), Buffer.from([0x13, 4, 3]), pixels])), plain.subarray(2),
    ]);
    const after = cleaned(before);
    expect([before.includes("PREVIEW"), after.includes("PREVIEW"), after.includes("JFXX")]).toEqual([true, false, false]);
    // Its version and pixel density stay, and it says it has no preview.
    expect(after.includes(jfif([0, 0]))).toBe(true);
    expect(await drawn(after)).toEqual(await drawn(plain));
  });

  it("goes from a PNG: text, times and what follows its end", async () => {
    const plain = await photo().png().toBuffer();
    const chunk = (type: string, content: string) => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(content.length);
      return Buffer.concat([size, Buffer.from(type + content), Buffer.alloc(4)]);
    };
    const before = Buffer.concat([plain.subarray(0, 33), chunk("tEXt", "Comment\0secret note"), chunk("iTXt", MAKE), plain.subarray(33), Buffer.from("secret note")]);
    expect(holds(cleaned(before))).toEqual([]);
  });

  it("goes from an MP4, which still plays the same frames", async () => {
    const before = await readFile(new URL("./fixtures/clip-located.mp4", import.meta.url));
    const after = cleaned(before);
    expect([before.includes("51.5007"), after.includes("51.5007"), after.includes("Phone X")]).toEqual([true, false, false]);
    expect(after.length).toBe(before.length);
    const frames = (file: Buffer) => file.subarray(file.indexOf("mdat"), file.indexOf("moov"));
    expect(frames(after).equals(frames(before))).toBe(true);
  });

  it("goes from an MP4's headers: when it was filmed, and the camera its tracks name", async () => {
    const before = await readFile(new URL("./fixtures/clip-located.mp4", import.meta.url));
    const DATE = 0xe5a1b2c3;
    for (const type of ["mvhd", "tkhd", "mdhd"]) for (const at of [8, 12]) before.writeUInt32BE(DATE, before.indexOf(type) + at);
    const named = before.indexOf("hdlr") + 28;
    before.write("GoPro AVC", named);
    // The encoder's name, in the 32 bytes a picture's description keeps for it.
    const encoder = before.indexOf("avc1", before.indexOf("stsd")) + 46;
    before.write("GoPro AVC encoder", encoder);
    const after = cleaned(before);

    expect(after.includes("GoPro")).toBe(false);
    const date = Buffer.alloc(4);
    date.writeUInt32BE(DATE);
    expect([before.includes(date), after.includes(date)]).toEqual([true, false]);
    // How long it runs, and at what speed, follows the dates in each header.
    for (const type of ["mvhd", "tkhd", "mdhd"]) {
      const at = before.indexOf(type) + 16;
      expect(after.subarray(at, at + 12).equals(before.subarray(at, at + 12))).toBe(true);
    }
  });

  it("goes from a long MP4's 64-bit dates, and from one sent in fragments", () => {
    const box = (type: string, ...content: Buffer[]) => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(8 + content.reduce((sum, { length }) => sum + length, 0));
      return Buffer.concat([size, Buffer.from(type), ...content]);
    };
    const header = Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.alloc(16, 0xda), Buffer.from("timescale and length")]);
    const note = Buffer.from("secret note");
    const file = Buffer.concat([
      box("ftyp", Buffer.from("isom\0\0\0\0")), box("moov", box("mvhd", header), box("trak", box("tkhd", header), box("mdia", box("mdhd", header)))),
      box("moof", box("uuid", note), box("traf", box("udta", note), box("meta", note))), box("mdat", Buffer.from("frames")),
    ]);
    const after = cleaned(file);
    expect([after.includes(0xda), holds(after), after.length]).toEqual([false, [], file.length]);
    expect(after.toString("latin1").match(/timescale and length/g)).toHaveLength(3);
  });
});

describe("a file it can't vouch for", () => {
  it("is refused when it is cut off anywhere, never passed on", async () => {
    for (const encode of [(made: Sharp) => made.jpeg(), (made: Sharp) => made.png(), (made: Sharp) => made.avif()]) {
      const file = await encode(photo()).toBuffer();
      for (const part of [0.1, 0.3, 0.6, 0.95]) {
        const cut = file.subarray(0, Math.floor(file.length * part));
        try {
          expect(holds(cleaned(cut))).toEqual([]);
        } catch (error) {
          expect(error).toBeInstanceOf(UncleanError);
        }
      }
    }
  });

  it("is refused when a video has a track of data, which can say where it was second by second", async () => {
    const file = Buffer.from(await readFile(new URL("./fixtures/clip-located.mp4", import.meta.url)));
    file.write("meta", file.indexOf("vide", file.indexOf("hdlr")));
    expect(() => cleaned(file)).toThrow(UncleanError);
  });

  it("is left alone when it is a type with nothing to clean", async () => {
    const pdf = Buffer.from("%PDF-1.7 secret note");
    expect(cleaned(pdf).equals(pdf)).toBe(true);
  });
});
