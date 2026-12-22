/**
 * Takes what a camera wrote about a photo out of its file: where it was taken, when, and with what. The picture's own
 * data is copied byte for byte, so it loses no quality, and what decides how it looks stays: its colours, its
 * animation, and which way up it goes. Browser-safe.
 *
 * What stays is listed, not what goes, so data this doesn't know goes too. A file that isn't built as its type says
 * throws {@link UncleanError} rather than leaving with something in it nobody looked at.
 */

/** The file can't be cleaned, because it isn't built as its type says or holds data that can't be taken out. */
export class UncleanError extends Error {}

const unclean = (what: string): never => {
  throw new UncleanError(what);
};

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
const bytesOf = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));

function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

// --- Which way up --------------------------------------------------------------------------------------------------

const ORIENTATION = 0x0112;

/** The orientation in a TIFF block, 2 to 8, or `undefined` for a picture that is upright or doesn't say. */
function orientationIn(tiff: Uint8Array): number | undefined {
  try {
    const view = viewOf(tiff);
    const little = view.getUint16(0) === 0x4949;
    const directory = view.getUint32(4, little);
    for (let index = 0; index < view.getUint16(directory, little); index++) {
      const entry = directory + 2 + index * 12;
      if (view.getUint16(entry, little) !== ORIENTATION) continue;
      const orientation = view.getUint16(entry + 8, little);
      return orientation >= 2 && orientation <= 8 ? orientation : undefined;
    }
  } catch {
    // It ends before it says.
  }
  return undefined;
}

/** A TIFF block that holds an orientation and nothing else. */
function orientationOnly(orientation: number): Uint8Array {
  const tiff = new Uint8Array(26);
  const view = viewOf(tiff);
  tiff.set(bytesOf("MM\0*"));
  view.setUint32(4, 8);
  view.setUint16(8, 1);
  view.setUint16(10, ORIENTATION);
  view.setUint16(12, 3);
  view.setUint32(14, 1);
  view.setUint16(18, orientation);
  return tiff;
}

/** `Exif\0\0` starts the block in a JPEG, and in some WebP files. */
const EXIF = "Exif\0\0";
const tiffIn = (block: Uint8Array) => (ascii(block, 0, 6) === EXIF ? block.subarray(6) : block);

// --- JPEG ----------------------------------------------------------------------------------------------------------

/** Whether a JPEG's segment says how to show the picture. */
function keepsSegment(marker: number, content: Uint8Array): boolean {
  if (marker === 0xe2) return ascii(content, 0, 12) === "ICC_PROFILE\0";
  if (marker === 0xee) return ascii(content, 0, 5) === "Adobe";
  // Any other application data, and comments.
  return !(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe;
}

/** Where JFIF's version and pixel density end, and the size of its preview starts. */
const JFIF_PREVIEW = 12;

/** A JFIF segment without the small preview it may hold, which can still show what was cropped away. */
function withoutPreview(content: Uint8Array): Uint8Array {
  const segment = new Uint8Array(4 + JFIF_PREVIEW + 2);
  segment.set([0xff, 0xe0, 0, segment.length - 2]);
  segment.set(content.subarray(0, JFIF_PREVIEW), 4);
  return segment;
}

function cleanJpeg(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const view = viewOf(bytes);
  const kept: Uint8Array[] = [];
  let orientation: number | undefined;
  for (let at = 2; ;) {
    if (at + 2 > bytes.length || bytes[at] !== 0xff) return unclean("a JPEG segment doesn't start where the last one ends");
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // The picture ends here. Phones put more behind it: previews with camera data of their own, or a whole video.
    if (marker === 0xd9) break;
    if (at + 4 > bytes.length) return unclean("a JPEG segment is cut off");
    let end = at + 2 + view.getUint16(at + 2);
    if (end > bytes.length || end < at + 4) return unclean("a JPEG segment is cut off");
    const content = bytes.subarray(at + 4, end);
    if (marker === 0xe1 && ascii(content, 0, 6) === EXIF) orientation ??= orientationIn(content.subarray(6));
    // A scan's data follows its header, up to the next marker that isn't part of it.
    if (marker === 0xda) {
      while (end < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && !(bytes[end + 1]! >= 0xd0 && bytes[end + 1]! <= 0xd7))) end++;
      if (end >= bytes.length) return unclean("a JPEG has no end");
    }
    if (marker === 0xe0 && ascii(content, 0, 5) === "JFIF\0") kept.push(withoutPreview(content));
    else if (keepsSegment(marker, content)) kept.push(bytes.subarray(at, end));
    at = end;
  }
  const upright: Uint8Array[] = [];
  if (orientation) {
    const block = joined([bytesOf(EXIF), orientationOnly(orientation)]);
    upright.push(Uint8Array.of(0xff, 0xe1, 0, block.length + 2), block);
  }
  return joined([Uint8Array.of(0xff, 0xd8), ...upright, ...kept, Uint8Array.of(0xff, 0xd9)]);
}

// --- PNG -----------------------------------------------------------------------------------------------------------

/** The chunks that make the picture, its colours and its animation. */
const PNG_CHUNKS = new Set("IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP sBIT bKGD pHYs cICP mDCV cLLI acTL fcTL fdAT".split(" "));

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, content: Uint8Array): Uint8Array {
  const named = joined([bytesOf(type), content]);
  const chunk = new Uint8Array(named.length + 8);
  viewOf(chunk).setUint32(0, content.length);
  chunk.set(named, 4);
  viewOf(chunk).setUint32(named.length + 4, crc32(named));
  return chunk;
}

function cleanPng(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const view = viewOf(bytes);
  const kept = [bytes.subarray(0, 8)];
  for (let at = 8; ;) {
    if (at + 12 > bytes.length) return unclean("a PNG has no end");
    const end = at + 12 + view.getUint32(at);
    if (end > bytes.length) return unclean("a PNG chunk is cut off");
    const type = ascii(bytes, at + 4, 4);
    if (type === "eXIf") {
      const orientation = orientationIn(tiffIn(bytes.subarray(at + 8, end - 4)));
      if (orientation) kept.push(pngChunk("eXIf", orientationOnly(orientation)));
    } else if (PNG_CHUNKS.has(type)) kept.push(bytes.subarray(at, end));
    // What follows the end is no part of the picture.
    if (type === "IEND") return joined(kept);
    at = end;
  }
}

// --- GIF -----------------------------------------------------------------------------------------------------------

/** What a GIF's applications may say: how often it repeats. */
const GIF_APPLICATIONS = new Set(["NETSCAPE2.0", "ANIMEXTS1.0"]);

function cleanGif(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const colours = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  /** Past the blocks from `at`, each its length and that many bytes, up to an empty one. */
  const pastBlocks = (at: number) => {
    while (at < bytes.length && bytes[at] !== 0) at += bytes[at]! + 1;
    return at + 1;
  };
  let at = 13 + colours(bytes[10] ?? 0);
  const kept = [bytes.subarray(0, at)];
  for (;;) {
    const start = at;
    const kind = bytes[at];
    if (kind === 0x3b) return joined([...kept, bytes.subarray(at, at + 1)]);
    let keep = true;
    if (kind === 0x2c) at = pastBlocks(at + 11 + colours(bytes[at + 9] ?? 0));
    else if (kind === 0x21) {
      const label = bytes[at + 1];
      // How long a frame shows, and text drawn as part of the picture; comments and other applications' data go.
      keep = label === 0xf9 || label === 0x01 || (label === 0xff && GIF_APPLICATIONS.has(ascii(bytes, at + 3, 11)));
      at = pastBlocks(at + 2);
    } else return unclean("a GIF block isn't one of a GIF's");
    if (at > bytes.length) return unclean("a GIF is cut off");
    if (keep) kept.push(bytes.subarray(start, at));
  }
}

// --- WebP ----------------------------------------------------------------------------------------------------------

const WEBP_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
/** `VP8X`'s flags for a file that holds EXIF and XMP. */
const [HAS_EXIF, HAS_XMP] = [0x08, 0x04];

function riffChunk(type: string, content: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(8 + content.length + (content.length & 1));
  chunk.set(bytesOf(type));
  viewOf(chunk).setUint32(4, content.length, true);
  chunk.set(content, 8);
  return chunk;
}

/** The chunks from `at` to `end`: each one's type and content. */
function* riffChunks(bytes: Uint8Array, at: number, end: number): Generator<{ type: string; content: Uint8Array }> {
  while (at < end) {
    if (at + 8 > end) return unclean("a WebP chunk is cut off");
    const length = viewOf(bytes).getUint32(at + 4, true);
    if (at + 8 + length > end) return unclean("a WebP chunk is cut off");
    yield { type: ascii(bytes, at, 4), content: bytes.subarray(at + 8, at + 8 + length) };
    at += 8 + length + (length & 1);
  }
}

function cleanWebp(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunks = [...riffChunks(bytes, 12, Math.min(bytes.length, 8 + viewOf(bytes).getUint32(4, true)))];
  const exif = chunks.find(({ type }) => type === "EXIF");
  const orientation = exif && orientationIn(tiffIn(exif.content));
  const kept = chunks.filter(({ type }) => WEBP_CHUNKS.has(type)).map(({ type, content }) => {
    if (type === "VP8X") {
      const header = content.slice();
      header[0] = (header[0]! & ~(HAS_EXIF | HAS_XMP)) | (orientation ? HAS_EXIF : 0);
      return riffChunk(type, header);
    }
    // A frame's 16 bytes say where it goes; its picture is in chunks of its own.
    if (type === "ANMF") {
      const frame = [...riffChunks(content, 16, content.length)].filter((chunk) => WEBP_CHUNKS.has(chunk.type));
      return riffChunk(type, joined([content.subarray(0, 16), ...frame.map((chunk) => riffChunk(chunk.type, chunk.content))]));
    }
    return riffChunk(type, content);
  });
  if (orientation) kept.push(riffChunk("EXIF", orientationOnly(orientation)));
  const body = joined([bytesOf("WEBP"), ...kept]);
  return joined([riffChunk("RIFF", body)]);
}

// --- AVIF and MP4 --------------------------------------------------------------------------------------------------

/** A box: its type, where it starts, and where its content runs. */
interface Box {
  readonly type: string;
  readonly at: number;
  readonly from: number;
  readonly to: number;
}

function boxesIn(bytes: Uint8Array, start: number, end: number): Box[] {
  const view = viewOf(bytes);
  const boxes: Box[] = [];
  for (let at = start; at < end;) {
    if (at + 8 > end) return unclean("a box is cut off");
    const short = view.getUint32(at);
    if (short === 1 && at + 16 > end) return unclean("a box is cut off");
    const length = short === 0 ? end - at : short === 1 ? Number(view.getBigUint64(at + 8)) : short;
    const from = at + (short === 1 ? 16 : 8);
    if (length < from - at || at + length > end) return unclean("a box is cut off");
    boxes.push({ type: ascii(bytes, at + 4, 4), at, from, to: at + length });
    at += length;
  }
  return boxes;
}

/** Blank `box` where it is. Other boxes say where the picture is by its place in the file, so nothing may move. */
function free(bytes: Uint8Array, { at, from, to }: Box) {
  bytes.set(bytesOf("free"), at + 4);
  bytes.fill(0, from, to);
}

/** An AVIF's items that make the picture: coded images, how tiles, layers and brightness go together. */
const PICTURE_ITEMS = new Set(["av01", "grid", "iovl", "iden", "tmap"]);

/** Boxes in an AVIF's `meta` that list its items, how they look and how they go together. */
const META_BOXES = new Set(["hdlr", "pitm", "iinf", "iloc", "iprp", "iref", "idat", "grpl", "dinf"]);

/** Blank the items of an AVIF that aren't the picture: EXIF, XMP and anything else, wherever the file keeps them. */
function blankItems(bytes: Uint8Array, meta: Box) {
  const view = viewOf(bytes);
  // `meta`, `iinf`, `infe` and `iloc` start with a version and flags.
  const inside = boxesIn(bytes, meta.from + 4, meta.to);
  const find = (type: string) => inside.find((box) => box.type === type);
  for (const box of inside) if (!META_BOXES.has(box.type)) free(bytes, box);
  const [info, locations] = [find("iinf"), find("iloc")];
  if (!info || !locations) return unclean("an AVIF doesn't list its items");
  const others = new Set<number>();
  for (const { from } of boxesIn(bytes, info.from + (bytes[info.from] === 0 ? 6 : 8), info.to)) {
    const version = bytes[from]!;
    if (version < 2) return unclean("an AVIF names its items an old way");
    const wide = version > 2;
    const id = wide ? view.getUint32(from + 4) : view.getUint16(from + 4);
    if (!PICTURE_ITEMS.has(ascii(bytes, from + (wide ? 10 : 8), 4))) others.add(id);
  }

  let at = locations.from;
  const version = bytes[at]!;
  const read = (size: number) => {
    const value = size === 0 ? 0 : size === 2 ? view.getUint16(at) : size === 4 ? view.getUint32(at) : size === 8 ? Number(view.getBigUint64(at)) : unclean("an AVIF says where its items are in a way no AVIF does");
    at += size;
    return value;
  };
  at += 4;
  const sizes = read(2);
  const [offsetSize, lengthSize, baseSize, indexSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15, version ? sizes & 15 : 0];
  const count = read(version < 2 ? 2 : 4);
  for (let item = 0; item < count; item++) {
    const id = read(version < 2 ? 2 : 4);
    const method = version ? read(2) & 15 : 0;
    read(2);
    const base = read(baseSize);
    const extents = read(2);
    for (let extent = 0; extent < extents; extent++) {
      read(indexSize);
      const offset = read(offsetSize);
      const length = read(lengthSize);
      if (!others.has(id)) continue;
      const data = method === 0 ? { from: 0, to: bytes.length } : method === 1 ? find("idat") : undefined;
      if (!data) return unclean("an AVIF keeps its camera data where it can't be found");
      const start = data.from + base + offset;
      // A length of 0 runs to the end.
      const end = length ? start + length : data.to;
      if (end > data.to) return unclean("an AVIF's camera data is cut off");
      bytes.fill(0, start, end);
    }
  }
}

/** Boxes at the top of an AVIF or MP4 that hold the picture or say how to read it. */
const FILE_BOXES = new Set(["ftyp", "styp", "meta", "moov", "mdat", "moof", "sidx", "mfra", "free", "skip"]);
/** What a track may hold: picture, sound and subtitles. */
const TRACKS = new Set(["vide", "soun", "auxv", "pict", "text", "sbtl", "subt"]);
const PICTURES = new Set(["vide", "auxv", "pict"]);

/** Boxes of a movie that hold others, down to the descriptions of what its tracks hold. */
const MOVIE_PARTS = new Set(["trak", "mdia", "minf", "stbl", "traf"]);
/** Headers of a movie, a track and its media, which start with when each was made and last changed. */
const DATED = new Set(["mvhd", "tkhd", "mdhd"]);
/** Where a picture's description names its encoder, which cameras name after themselves, and the space for it. */
const ENCODER_NAME = { at: 42, length: 32 };

/** Zero `length` bytes at `from`, all of them inside `box`. */
function blank(bytes: Uint8Array, box: Box, from: number, length: number) {
  if (from + length > box.to) return unclean("a video's header is cut off");
  bytes.fill(0, from, from + length);
}

/**
 * Blank a movie's notes about itself: where and when it was filmed, and the camera's name. A track of anything but
 * picture and sound can't be. `track` is what the track around it holds.
 */
function blankNotes(bytes: Uint8Array, movie: Box, track?: string) {
  const inside = boxesIn(bytes, movie.from, movie.to);
  const handler = movie.type === "mdia" ? inside.find(({ type }) => type === "hdlr") : undefined;
  if (handler) {
    track = ascii(bytes, handler.from + 8, 4);
    // A track of data, such as the position second by second, has it among the picture's.
    if (!TRACKS.has(track)) return unclean("a video holds a track of other data");
  }
  for (const box of inside) {
    if (["udta", "meta", "uuid"].includes(box.type)) free(bytes, box);
    else if (MOVIE_PARTS.has(box.type)) blankNotes(bytes, box, track);
    // After a version and flags: two dates, of 64 bits each in version 1.
    else if (DATED.has(box.type)) blank(bytes, box, box.from + 4, bytes[box.from] === 1 ? 16 : 8);
    // After what kind of track it is: a name for people.
    else if (box.type === "hdlr") bytes.fill(0, Math.min(box.from + 24, box.to), box.to);
    else if (box.type === "stsd" && track !== undefined && PICTURES.has(track)) {
      for (const entry of boxesIn(bytes, box.from + 8, box.to)) blank(bytes, entry, entry.from + ENCODER_NAME.at, ENCODER_NAME.length);
    }
  }
}

function cleanBoxes(original: Uint8Array, avif: boolean): Uint8Array<ArrayBuffer> {
  const bytes = joined([original]);
  for (const box of boxesIn(bytes, 0, bytes.length)) {
    if (box.type === "moov" || box.type === "moof") blankNotes(bytes, box);
    else if (box.type === "meta" && avif) blankItems(bytes, box);
    else if (box.type === "meta" || box.type === "free" || box.type === "skip" || !FILE_BOXES.has(box.type)) free(bytes, box);
  }
  return bytes;
}

// ------------------------------------------------------------------------------------------------------------------

/**
 * `bytes` without what its camera or editor noted in it. PNG, JPEG, GIF, WebP, AVIF and MP4 are cleaned; any other type
 * is answered as it is. Throws {@link UncleanError}.
 */
export function clean(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const start = ascii(bytes, 0, 12);
  try {
    if (start.startsWith("\xff\xd8\xff")) return cleanJpeg(bytes);
    if (start.startsWith("\x89PNG\r\n\x1a\n")) return cleanPng(bytes);
    if (/^GIF8[79]a/.test(start)) return cleanGif(bytes);
    if (start.startsWith("RIFF") && start.endsWith("WEBP")) return cleanWebp(bytes);
    if (start.slice(4, 8) === "ftyp") return cleanBoxes(bytes, /^avi[fs]$/.test(start.slice(8, 12)));
  } catch (error) {
    // A length that points past the end.
    if (error instanceof RangeError) return unclean("the file is cut off");
    throw error;
  }
  return bytes;
}
