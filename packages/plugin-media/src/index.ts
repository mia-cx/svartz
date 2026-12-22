/**
 * Images, videos and PDFs people upload to the site, kept in R2 instead of git:
 * `plugins: [auth({ … }), media({ bucket: { env: "MEDIA" } })]` in `svartz.config.ts`. A page shows one as
 * `![A caption](media:<hash>.png)` or `![[media:<hash>.png|A caption]]`, and a field names it as `media:<hash>.png`.
 *
 * What the site knows about each file is in auth's accounts database, `SVARTZ_DB`.
 */
import { fileURLToPath } from "node:url";
import { definePlugin, getCompilerContributions, type NormalizedSvartzPlugin, type PluginContext, type SiteVaults, type SvartzPlugin } from "@svartz/core";
import { mediaEmbeds, mediaNames } from "@svartz/plugins";
import { MEDIA_TYPES, parseMediaReference, rehypeMedia, type MediaExtension } from "@svartz/plugins/media";
import type { BrowserOptions } from "./browser";
import { DEFAULT_LIMITS } from "./limits";
import { PERMISSIONS } from "./permissions";
import { limitedAs } from "./refusals";
import type { MediaData, MediaOptions, MediaServerOptions } from "./server";

export { DEFAULT_LIMITS } from "./limits";
export type { KindLimits, MediaOptions, RoleLimits } from "./server";

/** The plugin id, and so the path segment its routes answer under: `<mount>/_svartz/media/`. */
export const MEDIA_PLUGIN_ID = "media";

/** Uploads each account may send per hour unless `uploadsPerHour` says otherwise. */
export const DEFAULT_UPLOADS_PER_HOUR = 60;

// Beside this module in dist.
const SERVER_MODULE = fileURLToPath(new URL("./server.js", import.meta.url));
const BROWSER_MODULE = fileURLToPath(new URL("./browser.js", import.meta.url));

const NOTE = /\.(?:md|mdx|svx)$/i;

const KINDS: ReadonlySet<string> = new Set((Object.keys(MEDIA_TYPES) as MediaExtension[]).map(limitedAs));

function fail(message: string): never {
  throw new Error(`[svartz:media] ${message}`);
}

/** Refuse config the routes could never serve, so a typo fails the build instead of every upload. */
function resolve(options: MediaOptions): MediaServerOptions {
  const bucket = options?.bucket?.env;
  if (typeof bucket !== "string" || !bucket.trim()) fail('bucket must name the R2 binding: { env: "MEDIA" }');
  for (const [role, limits] of Object.entries(options.limits ?? {})) {
    for (const [kind, limit] of Object.entries(limits)) {
      if (!KINDS.has(kind)) fail(`limits.${role} names "${kind}"; choose from ${[...KINDS].join(", ")}`);
      if (!Number.isFinite(limit) || limit <= 0) fail(`limits.${role}.${kind} must be a number of megabytes above 0; leave it out to refuse the kind`);
    }
  }
  const uploadsPerHour = options.uploadsPerHour ?? DEFAULT_UPLOADS_PER_HOUR;
  if (!Number.isSafeInteger(uploadsPerHour) || uploadsPerHour < 1) fail("uploadsPerHour must be a whole number above 0");
  return { bucket: { env: bucket }, buckets: [bucket], limits: { ...DEFAULT_LIMITS, ...options.limits }, uploadsPerHour };
}

/** Uploads need accounts, which need auth, and R2 and D1, which a node target lacks. */
function checkVault(vault: { readonly id: string; readonly target: { readonly type: string }; readonly plugins: readonly unknown[] }): void {
  if (vault.target.type === "node") {
    fail(`vault "${vault.id}" deploys to node, but uploads are stored in Cloudflare R2; deploy it to cloudflare-workers or cloudflare-pages`);
  }
  const auth = (vault.plugins as readonly SvartzPlugin[]).find(({ id }) => id === "auth");
  if (!auth?.server || auth.disabled) fail(`vault "${vault.id}" enables media without auth; add auth({ providers: … }) to the same vault`);
}

/** Every string in a frontmatter value, however deep. */
function* strings(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (typeof value === "object" && value !== null) for (const each of Object.values(value)) yield* strings(each);
}

/**
 * The slugs of the pages that show each file, in their text, a field or a note they embed, for a moderator deciding
 * what to do with it. Protected pages stay out: that they use a file is theirs to tell.
 */
function usesOf(ctx: PluginContext): MediaData["uses"] {
  const uses: Record<string, string[]> = {};
  for (const { path, slug, content, frontmatter, protection } of ctx.files) {
    if (!NOTE.test(path) || protection) continue;
    // By now the notes a page embeds are part of its content.
    const fields = [...strings(frontmatter)].flatMap((value) => parseMediaReference(value.trim())?.name ?? []);
    for (const name of new Set([...mediaNames(content), ...fields])) (uses[name] ??= []).push(slug);
  }
  return uses;
}

/** The bindings of every bucket the vaults that share `vault`'s app keep uploads in. A standalone vault is its own app. */
function bucketsFor({ vault, vaults }: SiteVaults): string[] {
  const app = vault.target.type === "host" ? vaults.filter(({ target }) => target.type === "host") : [vault];
  return [...new Set(app.flatMap(({ plugins }) => {
    const plugin = (plugins as readonly SvartzPlugin[]).find(({ id, disabled }) => id === MEDIA_PLUGIN_ID && !disabled);
    return plugin?.server ? [(plugin.server.options as MediaServerOptions).bucket.env] : [];
  }))];
}

/** The `media` plugin: its routes on the server, and in the build, the step that shows uploads where notes name them. */
export const media = (options: MediaOptions): NormalizedSvartzPlugin => mediaPlugin(resolve(options));

function mediaPlugin(serverOptions: MediaServerOptions): NormalizedSvartzPlugin {
  return definePlugin(() => ({
    id: MEDIA_PLUGIN_ID,
    server: { module: SERVER_MODULE, options: serverOptions },
    permissions: PERMISSIONS,
    forVault(site) {
      checkVault(site.vault);
      return mediaPlugin({ ...serverOptions, buckets: bucketsFor(site) });
    },
    resolveLinks: {
      // Before core reads `![[…]]` as a note or an attachment, in the notes and in the sources other notes embed.
      options: { fatal: true, enforce: "pre" },
      run(ctx) {
        for (const file of ctx.files) if (NOTE.test(file.path)) file.content = mediaEmbeds(file.content);
        const sources = ctx.meta.get("sourceBodies") as Map<string, string> | undefined;
        for (const [path, body] of sources ?? []) sources!.set(path, mediaEmbeds(body));
        const base = (ctx.meta.get("svartz:deploymentBase") as string | undefined) ?? "";
        getCompilerContributions(ctx).rehypePlugins.push([rehypeMedia, { root: `${base}${ctx.config.mountPath ?? ""}` }]);
      },
    },
    emitArtifacts: {
      options: { fatal: true },
      run(ctx) {
        const compiler = getCompilerContributions(ctx);
        compiler.serverData.set(MEDIA_PLUGIN_ID, { uses: usesOf(ctx) } satisfies MediaData);
        compiler.browserResources.set(MEDIA_PLUGIN_ID, {
          id: MEDIA_PLUGIN_ID, kind: "script", importId: BROWSER_MODULE, options: { mountPath: ctx.config.mountPath ?? "" } satisfies BrowserOptions,
        });
      },
    },
  }))();
}
