/** Build owned preview and favicon assets from the final published index. */
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { extractLargestImageAsPng } from "@humanwhocodes/ico-to-png";
import { definePlugin, type Artifact, type IndexEntry, type PluginContext, type SvartzTheme } from "@svartz/core";
import sharp from "sharp";
import { createAssetResolver } from "./internal/asset-references";
import { mediaUrl, parseMediaReference } from "./media";

const OWNED_PATH = "__svartz";
const ICON_INPUTS = new Set([".svg", ".png", ".jpg", ".jpeg", ".webp", ".ico"]);
const IMAGE_BATCH_SIZE = 4;
/** Characters no XML document may hold, escaped or not, such as control characters pasted into a title. */
const NOT_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

function addImage(ctx: PluginContext, name: string, contents: Uint8Array | string, mimeType: string): void {
  const ownedPath = `${OWNED_PATH}/${name}`;
  if (ctx.files.some((file) => file.path === ownedPath)) {
    throw new Error(`Published vault asset "${ownedPath}" conflicts with a generated Svartz image.`);
  }
  const key = `assets/${OWNED_PATH}/${name}`;
  const artifact: Artifact = {
    key,
    path: resolve(ctx.config.outDir, "..", "artifacts", key),
    type: "asset",
    pluginId: EMIT_IMAGES_ID,
    contents,
    mimeType,
  };
  ctx.artifacts.set(key, artifact);
}

function mountedAsset(ctx: PluginContext, name: string): string {
  return `${ctx.config.mountPath}/${OWNED_PATH}/${name}`;
}

/**
 * Frontmatter fields whose values a plugin checks itself, by note path, as theme-wiki does for page types' fields. The
 * plugin warns about one that names no published image, so this doesn't.
 */
const CHECKED_IMAGES = "svartz:checkedImages";

/**
 * The address of the image a note's `field` names. One that isn't published gives a warning and no address: a mistake in
 * one page never stops the others from being published.
 */
function noteImage(ctx: PluginContext, path: string, field: string, raw: string): string | undefined {
  if (/^https?:\/\//i.test(raw)) return raw;
  const media = parseMediaReference(raw);
  if (media?.kind === "image") return mediaUrl(ctx.config.mountPath, media.name);
  const assets = ctx.files.filter((file) => ![".md", ".mdx", ".svx"].includes(file.extension ?? ""));
  const note = ctx.files.find((file) => file.path === path)!;
  const asset = createAssetResolver(assets)(note, raw);
  if (asset) return `${ctx.config.mountPath}/${asset.split("/").map(encodeURIComponent).join("/")}`;
  if (raw.startsWith("/")) return raw;
  const checked = ctx.meta.get(CHECKED_IMAGES) as ReadonlyMap<string, ReadonlySet<string>> | undefined;
  if (!checked?.get(path)?.has(field)) {
    console.warn(`[svartz:images] ${path}: \`${field}\` names "${raw}", which isn't a published attachment, so the page has no preview image of its own`);
  }
  return undefined;
}

async function emitSocialImages(ctx: PluginContext, theme: SvartzTheme): Promise<void> {
  if (!ctx.index) return;
  if (ctx.config.discovery.socialImages.enabled && !ctx.config.site.url && ctx.meta.get("svartz:mode") !== "development") {
    throw new Error(`Vault "${ctx.config.id}" needs site.url to generate social previews in production.`);
  }
  const enabled = ctx.config.discovery.socialImages.enabled && Boolean(theme.socialImage);
  const renderEntry = async (entry: IndexEntry) => {
    if (entry.locked === true || entry.properties.encrypted === true || entry.properties.hidden === true) {
      return { ...entry, socialImage: ctx.config.site.image };
    }

    const override = ["socialImage", "image", "cover"]
      .map((field) => [field, entry.properties[field]] as const)
      .find((named): named is readonly [string, string] => typeof named[1] === "string" && named[1].trim().length > 0);
    const image = override && noteImage(ctx, entry.path, override[0], override[1].trim());
    if (image) return { ...entry, socialImage: image };
    if (!enabled) return { ...entry, socialImage: ctx.config.site.image };

    const svg = theme.socialImage!({
      title: entry.title.replace(NOT_XML, ""),
      description: entry.description?.replace(NOT_XML, ""),
      siteTitle: ctx.config.site.title,
    });
    const png = await sharp(Buffer.from(svg)).resize(1200, 630).png().toBuffer();
    const name = `social/${entry.slug}.png`;
    addImage(ctx, name, png, "image/png");
    return { ...entry, socialImage: mountedAsset(ctx, name) };
  };
  const entries: IndexEntry[] = [];
  for (let index = 0; index < ctx.index.entries.length; index += IMAGE_BATCH_SIZE) {
    entries.push(...await Promise.all(ctx.index.entries.slice(index, index + IMAGE_BATCH_SIZE).map(renderEntry)));
  }
  ctx.index = { ...ctx.index, entries };
}

async function faviconSource(ctx: PluginContext, theme: SvartzTheme): Promise<{ data: Buffer; extension: string } | undefined> {
  const configured = ctx.config.site.favicon;
  if (!configured) return theme.faviconSvg
    ? { data: Buffer.from(theme.faviconSvg), extension: ".svg" }
    : undefined;
  if (/^[a-z]+:\/\//i.test(configured)) throw new Error("site.favicon must be a local file path.");
  const extension = extname(configured).toLowerCase();
  if (!ICON_INPUTS.has(extension)) throw new Error(`Unsupported favicon format "${extension}".`);
  return { data: await readFile(configured), extension };
}

async function emitFavicon(ctx: PluginContext, theme: SvartzTheme): Promise<void> {
  if (!ctx.config.discovery.favicon.enabled || !ctx.index) return;
  const source = await faviconSource(ctx, theme);
  if (!source) return;
  const input = source.extension === ".ico"
    ? Buffer.from(extractLargestImageAsPng(source.data).data)
    : source.data;
  const image = sharp(input);
  const metadata = await image.metadata();
  if (!metadata.width || !metadata.height) throw new Error("Favicon source has no image dimensions.");
  const icon = await sharp(input).resize(32, 32, { fit: "contain" }).png().toBuffer();
  const touch = await sharp(input).resize(180, 180, { fit: "contain" }).png().toBuffer();
  addImage(ctx, "favicon-32.png", icon, "image/png");
  addImage(ctx, "apple-touch-icon.png", touch, "image/png");
  if (source.extension === ".svg") addImage(ctx, "favicon.svg", source.data, "image/svg+xml");
  if (source.extension === ".ico") addImage(ctx, "favicon.ico", source.data, "image/x-icon");
  ctx.index = {
    ...ctx.index,
    favicon: {
      ...(source.extension === ".svg" && { svg: mountedAsset(ctx, "favicon.svg") }),
      png: mountedAsset(ctx, "favicon-32.png"),
      appleTouch: mountedAsset(ctx, "apple-touch-icon.png"),
      inline: `data:image/png;base64,${icon.toString("base64")}`,
    },
  };
}

export const EMIT_IMAGES_ID = "core:emit-images" as const;

export const emitImages = definePlugin(() => ({
  id: EMIT_IMAGES_ID,
  emitArtifacts: {
    async run(ctx) {
      if (!ctx.index) return;
      const theme = ctx.meta.get("svartz:theme") as SvartzTheme | undefined;
      if (!theme) return;
      await emitSocialImages(ctx, theme);
      await emitFavicon(ctx, theme);
    },
    options: { fatal: true },
  },
}));
