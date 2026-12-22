/**
 * References to files `@svartz/plugin-media` stores, `media:<sha-256>.<extension>`, and what each becomes on a page.
 * The build, the editor's previews and the plugin's own routes all read them here, so they can't disagree.
 * Browser-safe.
 */
import type { Element, Root } from "hast";
import { visit } from "unist-util-visit";

/** How a page shows a file: as an image, in a player, or as a link that downloads it. */
export type MediaKind = "image" | "video" | "file";

/**
 * Every type the site stores, by the extension its name gets, with the `Content-Type` it's served as. Formats that can
 * run scripts on the site's origin, SVG and HTML among them, are never here.
 */
export const MEDIA_TYPES = {
  png: { type: "image/png", kind: "image" },
  jpg: { type: "image/jpeg", kind: "image" },
  gif: { type: "image/gif", kind: "image" },
  webp: { type: "image/webp", kind: "image" },
  avif: { type: "image/avif", kind: "image" },
  mp4: { type: "video/mp4", kind: "video" },
  webm: { type: "video/webm", kind: "video" },
  pdf: { type: "application/pdf", kind: "file" },
} as const satisfies Record<string, { readonly type: string; readonly kind: MediaKind }>;

export type MediaExtension = keyof typeof MEDIA_TYPES;

/** A stored file as a reference names it. */
export interface MediaReference {
  /** `<sha-256>.<extension>`: the file's name in storage and in its URL. */
  readonly name: string;
  readonly hash: string;
  readonly extension: MediaExtension;
  readonly kind: MediaKind;
  /** An image's size in pixels, when the reference carries it. */
  readonly size?: { readonly width: number; readonly height: number };
}

const NAME = `([0-9a-f]{64})\\.(${Object.keys(MEDIA_TYPES).join("|")})`;
const FILE_NAME = new RegExp(`^${NAME}$`);
const REFERENCE = new RegExp(`^media:(${NAME})(?:#([1-9]\\d{0,4})x([1-9]\\d{0,4}))?$`);

/** `<sha-256>.<extension>` as a stored file's name, or `undefined` for any other text. */
export function parseMediaName(name: string): Pick<MediaReference, "name" | "hash" | "extension" | "kind"> | undefined {
  const match = FILE_NAME.exec(name);
  if (!match) return undefined;
  const extension = match[2] as MediaExtension;
  return { name, hash: match[1]!, extension, kind: MEDIA_TYPES[extension].kind };
}

/** `media:<sha-256>.<extension>`, with an image's size after it as `#<width>x<height>`, or `undefined` for any other text. */
export function parseMediaReference(reference: string): MediaReference | undefined {
  const match = REFERENCE.exec(reference);
  const file = match && parseMediaName(match[1]!);
  if (!file) return undefined;
  return { ...file, ...match[4] && match[5] && { size: { width: Number(match[4]), height: Number(match[5]) } } };
}

/** The reference pages use for a stored file. It carries an image's size, so a build reserves its space without asking the database. */
export const mediaReference = ({ name, size }: Pick<MediaReference, "name" | "size">): string =>
  `media:${name}${size ? `#${size.width}x${size.height}` : ""}`;

/** Where a vault at `root`, its deployment base and mount path, serves the file `name`. */
export const mediaUrl = (root: string, name: string): string => `${root}/_svartz/media/${name}/`;

/** `srcset` with each upload among its images replaced by the URL `url` gives for it; the rest stays as written. */
const resolveSrcset = (srcset: string, url: (name: string) => string): string =>
  srcset.replace(/(^|[\s,])(media:[^\s,]+)/g, (raw, before: string, reference: string) => {
    const media = parseMediaReference(reference);
    return media ? `${before}${url(media.name)}` : raw;
  });

/** What an image that names `media` becomes: an image that reserves its space, an inline player, or a download link. */
function mediaElement(image: Element, media: MediaReference, src: string, inLink: boolean): void {
  const { alt, title } = image.properties;
  const label = typeof alt === "string" && alt ? alt : undefined;
  if (media.kind === "image") {
    image.properties.src = src;
    // An author who sized the image knows better, and one attribute from each would give the wrong shape.
    if (media.size && image.properties.width === undefined && image.properties.height === undefined) Object.assign(image.properties, media.size);
  } else if (media.kind === "video") {
    image.tagName = "video";
    image.properties = { src, controls: true, playsInline: true, preload: "metadata", ...label && { ariaLabel: label }, ...title && { title } };
  } else if (inLink) {
    // A link can't hold another, so inside one a file is its name, and the link goes where its author sent it.
    image.tagName = "span";
    image.properties = { ...title && { title } };
    image.children = [{ type: "text", value: label ?? media.name }];
  } else {
    image.tagName = "a";
    image.properties = { href: src, download: "", ...title && { title } };
    image.children = [{ type: "text", value: label ?? media.name }];
  }
}

/** Rehype step: every element that names a stored file shows it, from the vault at `root` (its deployment base and mount path). */
export function rehypeMedia({ root }: { readonly root: string }) {
  return (tree: Root) => {
    const linked = new Set<Element>();
    visit(tree, "element", (element: Element) => {
      if (element.tagName === "a") visit(element, "element", (inside: Element) => void (inside.tagName === "img" && linked.add(inside)));
      const { srcSet } = element.properties;
      if (typeof srcSet === "string") element.properties.srcSet = resolveSrcset(srcSet, (name) => mediaUrl(root, name));
      for (const name of ["src", "href", "poster"] as const) {
        const value = element.properties[name];
        const media = typeof value === "string" ? parseMediaReference(value) : undefined;
        if (!media) continue;
        const url = mediaUrl(root, media.name);
        if (element.tagName === "img") {
          mediaElement(element, media, url, linked.has(element));
          return;
        }
        element.properties[name] = url;
        // SvelteKit would look for a page at the link's URL; either attribute leaves the link to the browser.
        if (element.tagName === "a") Object.assign(element.properties, media.kind === "file" ? { download: "" } : { rel: ["external"] });
      }
    });
  };
}
