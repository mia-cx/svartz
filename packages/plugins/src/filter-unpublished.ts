/** Publish notes after frontmatter parsing and retain only assets they reference. */
import { randomBytes } from "node:crypto";
import { minimatch } from "minimatch";
import { extname } from "node:path";
import { definePlugin, describeValue, isAccessKey, pageAccess, type ProcessedFile, type ResolvedConfig } from "@svartz/core";
import { referencedAssets } from "./internal/asset-references";
import { publicationOverride } from "./internal/datetime";
import { shouldIgnore } from "./internal/ignore";
import { TOO_DEEP } from "./internal/nesting";
import { requestedProtection } from "./internal/protection";

const NOTE_EXTENSIONS = new Set([".md", ".mdx", ".svx"]);

const matches = (path: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => minimatch(path.replaceAll("\\", "/"), pattern, { dot: true }));

function isNote(file: ProcessedFile): boolean {
  return NOTE_EXTENSIONS.has(file.extension ?? extname(file.path).toLowerCase());
}

/**
 * Whether the build publishes a note at `path` inside the vault with `frontmatter`: discovery reads its folder, and
 * the vault's include and exclude patterns let it through and it isn't a draft, unless a publication date publishes
 * it anyway, and it isn't private. A published note may still be password-protected. Page history judges a note's
 * earlier versions with it, at the paths they had then.
 */
export function publishesNote(
  config: Pick<ResolvedConfig, "include" | "exclude" | "publicationMode" | "frontmatter">,
  path: string,
  frontmatter: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (path.replaceAll("\\", "/").split("/").some(shouldIgnore)) return false;
  let published = (config.publicationMode !== "inclusion" || matches(path, config.include)) && !matches(path, config.exclude);
  const access = pageAccess(frontmatter, config.frontmatter.publishedField);
  const { date, unclear } = publicationOverride(frontmatter, config.frontmatter);
  if (access.draft) published = false;
  if (date) published = true;
  // A `publish` nobody can read keeps the page out, also where the vault takes its dates from it.
  return published && !access.private && !(unclear && isAccessKey(unclear.field));
}

/** Characters of a value a warning quotes: enough to find it. */
const LONGEST_SHOWN = 40;
const CONSEQUENCES = {
  private: "the page isn't published",
  draft: "the page isn't published",
  publish: "the page isn't published",
  hidden: "feeds and sitemaps leave the page out",
  encrypted: "feeds and sitemaps leave the page out",
  hide_locked: "public lists leave the page out",
} as const;

/** Names what `file` says about who may see it that nobody can be sure of, or that promises more than it does. */
function warnAboutAccess(config: ResolvedConfig, { path, frontmatter }: ProcessedFile, published: boolean): void {
  const warn = (name: string, value: unknown, problem: string) => {
    const shown = describeValue(value);
    console.warn(`[svartz:publication] ${path}: \`${name}\` is ${shown.length > LONGEST_SHOWN ? `${shown.slice(0, LONGEST_SHOWN)}…` : shown}, ${problem}`);
  };
  const access = pageAccess(frontmatter, config.frontmatter.publishedField);
  for (const { key, name, value } of access.unclear) {
    // A publication date publishes a draft, whatever the draft says.
    if (key !== "draft" || !published) warn(name, value, `which is neither true nor false, so ${CONSEQUENCES[key]}`);
  }
  const { unclear } = publicationOverride(frontmatter, config.frontmatter);
  if (unclear && !published) warn(unclear.field, unclear.value, "which is neither true nor a date written like 2026-04-01, so it doesn't publish the page");
  if (published && access.encrypted && !access.protected) {
    console.warn(`[svartz:publication] ${path}: everyone can read this page. \`encrypted\` only keeps it out of feeds, sitemaps and llms.txt. Use \`password_group\` to protect it, or \`private: true\` to keep it out`);
  }
}

/**
 * Whether the build may publish the attachment at `path` inside the vault: discovery reads its folder and the
 * exclude patterns let it through. The build publishes it only once a published note references it.
 */
export function keepsAttachment(config: Pick<ResolvedConfig, "exclude">, path: string): boolean {
  return !path.replaceAll("\\", "/").split("/").some(shouldIgnore) && !matches(path, config.exclude);
}

export const filterUnpublished = definePlugin(() => ({
  id: "core:filter-unpublished",

  filterUnpublished: {
    run(ctx) {
      const tooDeep = ctx.meta.get(TOO_DEEP) as ReadonlySet<string> | undefined;
      const publishedNotes = ctx.files.filter((file) => {
        if (!isNote(file)) return false;
        const published = publishesNote(ctx.config, file.path, file.frontmatter);
        warnAboutAccess(ctx.config, file, published);
        if (!published || !tooDeep?.has(file.path)) return published;
        console.warn(`[svartz:nesting] ${file.path} is nested too deeply, so the page isn't published. Look for tags that are never closed`);
        return false;
      });

      let protectedCount = 0;
      for (const file of publishedNotes) {
        delete file.protection;
        let protection: ProcessedFile["protection"];
        try {
          protection = requestedProtection(file.frontmatter, Object.keys(ctx.config.passwordGroups ?? {}));
        } catch (error) {
          throw new Error(`Note "${file.path}" ${(error as Error).message}`);
        }
        if (!protection) continue;
        const { env } = ctx.config.passwordGroups[protection.group]!;
        if (!process.env[env]) throw new Error(`Password group "${protection.group}" needs environment variable ${env}`);
        file.protection = protection;
        protectedCount++;
      }
      if (protectedCount > 0 && ctx.meta.get("svartz:protectionReady") !== true) {
        throw new Error("Protected notes require the encrypted publication pipeline");
      }
      const previousTokens = ctx.meta.get("svartz:protectedGroupTokens") as ReadonlyMap<string, string> | undefined;
      const groupTokens = new Map<string, string>();
      for (const file of publishedNotes) {
        const group = file.protection?.group;
        if (group && !groupTokens.has(group)) {
          groupTokens.set(group, previousTokens?.get(group) ?? randomBytes(18).toString("base64url"));
        }
      }
      ctx.meta.set("svartz:protectedGroupTokens", groupTokens);

      const assets = ctx.files.filter(
        (file) => !isNote(file) && keepsAttachment(ctx.config, file.path),
      );
      const roamMedia = ctx.meta.get("svartz:roamMedia") === true;
      const usedAssets = referencedAssets(publishedNotes, assets, roamMedia);
      ctx.meta.set("svartz:publicAssetPaths", referencedAssets(publishedNotes.filter((file) => !file.protection), assets, roamMedia));
      const protectedAssetPaths = new Map<string, Set<string>>();
      for (const file of publishedNotes) {
        if (!file.protection) continue;
        const groupAssets = protectedAssetPaths.get(file.protection.group) ?? new Set<string>();
        for (const path of referencedAssets([file], assets, roamMedia)) groupAssets.add(path);
        protectedAssetPaths.set(file.protection.group, groupAssets);
      }
      ctx.meta.set("svartz:protectedAssetPaths", protectedAssetPaths);
      const publishedPaths = new Set(publishedNotes.map((file) => file.path));
      ctx.files = ctx.files.filter((file) =>
        isNote(file) ? publishedPaths.has(file.path) : usedAssets.has(file.path),
      );

      const bodies = ctx.meta.get("sourceBodies");
      if (bodies instanceof Map) {
        const paths = new Set(publishedNotes.map((file) => file.path));
        for (const path of bodies.keys()) {
          if (!paths.has(path)) bodies.delete(path);
        }
      }
    },
    options: { fatal: true, enforce: "post" },
  },
}));

export const FILTER_UNPUBLISHED_ID = "core:filter-unpublished" as const;
