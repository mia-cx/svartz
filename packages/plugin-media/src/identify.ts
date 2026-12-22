/**
 * What a file is, read from its own first bytes: the name and `Content-Type` its sender gave never count. A file that
 * matches none of the types here is refused, so SVG, HTML and anything unknown never reach storage. Every offset
 * comes from a hostile file, so each read is bounds-checked by `DataView`, and every loop moves forward.
 */
import type { MediaExtension } from "@svartz/plugins/media";

/** A file's type, and an image's size as a browser shows it. */
export interface Identified {
  readonly extension: MediaExtension;
  /** Missing on an image whose size isn't in the bytes read, as when a photo's camera data comes first. */
  readonly size?: { readonly width: number; readonly height: number };
}

type Size = NonNullable<Identified["size"]>;

/** The most boxes or chunks read in one container. A real file has a few dozen; one made of nothing else has tens of thousands. */
const MAX_BOXES = 1000;

/** The longest side of an image, which is as far as browsers decode; a larger one is a decompression bomb. */
const MAX_SIDE = 16_384;

/** MP4's major brands. QuickTime's `qt  ` isn't one, since not every browser plays it. */
const MP4_BRANDS = /^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/;

const ascii = (view: DataView, at: number, length: number): string =>
  String.fromCharCode(...Array.from({ length }, (_, index) => view.getUint8(at + index)));

/** `size` as a browser shows it: a photo taken sideways says so in its EXIF orientation, 5 to 8, which swaps the two. */
const turned = ({ width, height }: Size, orientation = 1): Size => (orientation >= 5 ? { width: height, height: width } : { width, height });

/** A JPEG's size, from its frame header, turned as its EXIF says. */
function jpegSize(view: DataView): Size | undefined {
  // The first EXIF block decides. Reading every one would let a file made of thousands keep the Worker busy.
  let orientation: number | undefined;
  for (let at = 2; view.getUint8(at) === 0xff;) {
    const marker = view.getUint8(at + 1);
    // 0xff may pad a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = view.getUint16(at + 2);
    if (length < 2) return undefined;
    // The frame headers, SOF0 to SOF15, without the three markers in that range that are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return turned({ width: view.getUint16(at + 7), height: view.getUint16(at + 5) }, orientation);
    }
    if (marker === 0xe1 && ascii(view, at + 4, 6) === "Exif\0\0") orientation ??= exifOrientation(view, at + 10);
    at += 2 + length;
  }
  return undefined;
}

const ORIENTATION_TAG = 0x0112;

/** The orientation in the TIFF block at `tiff`, 1 to 8; 1, upright, when it has none. */
function exifOrientation(view: DataView, tiff: number): number {
  const little = view.getUint16(tiff) === 0x4949;
  const directory = tiff + view.getUint32(tiff + 4, little);
  const entries = view.getUint16(directory, little);
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12;
    if (view.getUint16(entry, little) === ORIENTATION_TAG) return view.getUint16(entry + 8, little);
  }
  return 1;
}

/** A PNG's size, turned as its EXIF says when that comes before the picture's data, where browsers look for it. */
function pngSize(view: DataView): Size {
  const size = { width: view.getUint32(16), height: view.getUint32(20) };
  for (let at = 33, read = 0; at + 8 <= view.byteLength && read < MAX_BOXES; read++) {
    const type = ascii(view, at + 4, 4);
    if (type === "IDAT") break;
    if (type === "eXIf") {
      try {
        return turned(size, exifOrientation(view, at + 8));
      } catch (error) {
        // EXIF that points past its end turns nothing.
        if (!(error instanceof RangeError)) throw error;
        return size;
      }
    }
    at += 12 + view.getUint32(at);
  }
  return size;
}

/** A WebP's size. Browsers don't turn one, whatever its EXIF says. */
function webpSize(view: DataView): Size | undefined {
  const uint24 = (at: number) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
  switch (ascii(view, 12, 4)) {
    case "VP8X": return { width: uint24(24) + 1, height: uint24(27) + 1 };
    case "VP8 ": return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    case "VP8L": {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    default: return undefined;
  }
}

/** The first {@link MAX_BOXES} ISO media boxes from `start` to `end`: each one's type and where its content runs. */
function* boxes(view: DataView, start: number, end: number): Generator<{ type: string; from: number; to: number }> {
  for (let at = start, read = 0; at + 8 <= end && read < MAX_BOXES; read++) {
    const length = view.getUint32(at);
    // 0 runs to the end of the file and 1 has a 64-bit length; no box read here is written either way.
    if (length < 8) return;
    yield { type: ascii(view, at + 4, 4), from: at + 8, to: Math.min(at + length, end) };
    at += length;
  }
}

/** An AVIF's size: the largest its properties list, since a tile, a thumbnail and the whole image each have one. */
function avifSize(view: DataView): Size | undefined {
  const find = (type: string, start: number, end: number) => {
    for (const box of boxes(view, start, end)) if (box.type === type) return box;
    return undefined;
  };
  const meta = find("meta", 0, view.byteLength);
  const properties = meta && find("iprp", meta.from + 4, meta.to);
  const container = properties && find("ipco", properties.from, properties.to);
  if (!container) return undefined;
  let size: Size | undefined;
  let sideways = false;
  for (const { type, from } of boxes(view, container.from, container.to)) {
    // A quarter turn swaps the sides.
    if (type === "irot") sideways = (view.getUint8(from) & 1) === 1;
    if (type !== "ispe") continue;
    const [width, height] = [view.getUint32(from + 4), view.getUint32(from + 8)];
    if (!size || width * height > size.width * size.height) size = { width, height };
  }
  return size && sideways ? { width: size.height, height: size.width } : size;
}

/** An image's type, with its size when `measure` finds it. `undefined` for a size no browser shows. */
function image(extension: MediaExtension, measure: () => Size | undefined): Identified | undefined {
  let size: Size | undefined;
  try {
    size = measure();
  } catch (error) {
    // The header points past the bytes read.
    if (!(error instanceof RangeError)) throw error;
  }
  if (!size) return { extension };
  return Math.min(size.width, size.height) > 0 && Math.max(size.width, size.height) <= MAX_SIDE ? { extension, size } : undefined;
}

/**
 * What the file starting with `head` is, or `undefined` for a type the site doesn't store. An image without a `size`
 * may have one further on: ask again with more of it.
 */
export function identify(head: Uint8Array): Identified | undefined {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const start = ascii(view, 0, Math.min(view.byteLength, 64));
  if (start.startsWith("\x89PNG\r\n\x1a\n") && start.slice(12, 16) === "IHDR") return image("png", () => pngSize(view));
  if (/^GIF8[79]a/.test(start)) return image("gif", () => ({ width: view.getUint16(6, true), height: view.getUint16(8, true) }));
  if (start.startsWith("\xff\xd8\xff")) return image("jpg", () => jpegSize(view));
  if (start.startsWith("RIFF") && start.slice(8, 12) === "WEBP") return image("webp", () => webpSize(view));
  if (start.slice(4, 8) === "ftyp") {
    const brand = start.slice(8, 12);
    if (brand === "avif" || brand === "avis") return image("avif", () => avifSize(view));
    return MP4_BRANDS.test(brand) ? { extension: "mp4" } : undefined;
  }
  // An EBML header whose DocType is `webm`; Matroska's is `matroska`.
  if (start.startsWith("\x1a\x45\xdf\xa3") && start.includes("\x42\x82\x84webm")) return { extension: "webm" };
  if (start.startsWith("%PDF-")) return { extension: "pdf" };
  return undefined;
}
