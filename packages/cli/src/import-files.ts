/**
 * Opens the storage of the site an import goes to, for its files. Everything comes from the site's own config, so there
 * is no bucket or database to name, and none to get wrong. The bindings go into a Wrangler config of their own that
 * holds just those two: opening it can't touch the Worker, its routes or anything else the site binds.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, type ResolvedConfig } from "@svartz/config";
import type { FileStorage } from "@svartz/import-mediawiki";
import { getVaultBuildRoot } from "@svartz/vite";

/** Where files go: the site's real storage on Cloudflare, or the one `svartz dev` keeps on this computer. */
export const FILE_TARGETS = ["site", "local"] as const;
export type FileTarget = (typeof FILE_TARGETS)[number];

export interface OpenStorage {
  readonly storage: FileStorage;
  /** Where that is, as the import says it before it asks. */
  readonly place: string;
  readonly close: () => Promise<void>;
}

/** The first Wrangler this is tested with. An older one may take a remote binding for a local one, and lose the files. */
const OLDEST_WRANGLER = [4, 164];
const WRANGLER_CONFIG_FILES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"];
/** Auth's accounts database, which has the media plugin's tables too. */
const DATABASE = "SVARTZ_DB";

interface D1Binding { readonly binding: string; readonly database_name?: string; readonly database_id?: string }
interface R2Binding { readonly binding: string; readonly bucket_name?: string; readonly jurisdiction?: string }
interface BindingSettings { readonly account_id?: string; readonly d1_databases?: readonly D1Binding[]; readonly r2_buckets?: readonly R2Binding[] }

interface Wrangler {
  getPlatformProxy(options: { configPath: string; persist: false | { path: string }; remoteBindings: boolean }): Promise<{ readonly env: Readonly<Record<string, unknown>>; dispose(): Promise<void> }>;
  unstable_readConfig(args: { config: string; env?: string }, options: { hideWarnings: boolean }): BindingSettings;
}

/** The parts of `@svartz/plugin-media/server` used here. The package is optional, so nothing here imports it. */
interface MediaServer {
  importStorage(storage: { readonly database: unknown; readonly bucket: unknown }, limits: unknown): FileStorage;
}

interface MediaPlugin {
  readonly module: string;
  readonly options: { readonly bucket: { readonly env: string }; readonly limits: unknown };
}

const mediaOf = (vault: ResolvedConfig): MediaPlugin | undefined => {
  const plugin = (vault.plugins as readonly { id: string; disabled?: boolean; server?: unknown }[]).find(({ id, disabled }) => id === "media" && !disabled);
  return plugin?.server as MediaPlugin | undefined;
};

const vaultAt = (vaults: readonly ResolvedConfig[], folder: string) => vaults.find((vault) => path.resolve(vault.path) === path.resolve(folder));

/** Whether the vault at `folder` keeps uploads, as far as this project has a config that says so. */
export async function keepsUploads(folder: string, config?: string): Promise<boolean> {
  // A config only loads once its vaults' folders are there, and the import makes this one later.
  const made = await mkdir(folder, { recursive: true });
  // A first import often comes before the config, and then there's nothing to say about it.
  const loaded = await loadConfig(config).catch(() => undefined);
  if (made !== undefined) await rm(made, { recursive: true });
  const vault = loaded && vaultAt(loaded.vaults, folder);
  return vault !== undefined && mediaOf(vault) !== undefined;
}

async function loadWrangler(projectRoot: string): Promise<Wrangler> {
  const project = createRequire(path.join(projectRoot, "package.json"));
  let entry: string, version: string;
  try {
    entry = project.resolve("wrangler");
    version = (project("wrangler/package.json") as { version: string }).version;
  } catch (cause) {
    throw new Error("Bringing files needs Wrangler. Install it in this project first, for example with \"npm install -D wrangler\".", { cause });
  }
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major < OLDEST_WRANGLER[0]! || (major === OLDEST_WRANGLER[0] && minor < OLDEST_WRANGLER[1]!)) {
    throw new Error(`Bringing files needs Wrangler ${OLDEST_WRANGLER.join(".")} or newer, and this project has ${version}.`);
  }
  return import(pathToFileURL(entry).href) as Promise<Wrangler>;
}

/** The bindings a vault deploys with, and the folder `svartz dev` keeps their local data under. */
function settingsOf(vault: ResolvedConfig, projectRoot: string, wrangler: Wrangler): { settings: BindingSettings; folder: string } {
  // The same variable that selects an environment for Wrangler, a build and `svartz dev`.
  const environment = process.env["CLOUDFLARE_ENV"] || undefined;
  if (vault.target.type === "cloudflare-workers") {
    const { env, ...target } = vault.target;
    const chosen = environment === undefined ? target : (env as Readonly<Record<string, BindingSettings>> | undefined)?.[environment];
    if (!chosen) throw new Error(`CLOUDFLARE_ENV is "${environment}", and vault "${vault.id}" has no such environment.`);
    // Wrangler takes an account from the top level, and never bindings.
    return { settings: { ...("account_id" in target && { account_id: target.account_id }), ...chosen } as BindingSettings, folder: getVaultBuildRoot(vault) };
  }
  const config = WRANGLER_CONFIG_FILES.map((name) => path.join(projectRoot, name)).find(existsSync);
  if (!config) throw new Error(`Vault "${vault.id}" keeps uploads, but ${projectRoot} has no Wrangler config with its bindings.`);
  return { settings: wrangler.unstable_readConfig({ config, env: environment }, { hideWarnings: true }), folder: projectRoot };
}

/** A Wrangler config with nothing in it but where uploads go. */
export function storageConfig(settings: BindingSettings, bucketBinding: string, target: FileTarget) {
  const database = settings.d1_databases?.find(({ binding }) => binding === DATABASE);
  const bucket = settings.r2_buckets?.find(({ binding }) => binding === bucketBinding);
  if (!database) throw new Error(`The site's config binds no D1 database as ${DATABASE}.`);
  if (!bucket) throw new Error(`The site's config binds no R2 bucket as ${bucketBinding}.`);
  if (target === "site" && !(database.database_id && bucket.bucket_name)) {
    throw new Error(`The site's config has to give ${DATABASE} a database_id and ${bucketBinding} a bucket_name.`);
  }
  // Named one by one: a preview id would send a remote binding somewhere else.
  const remote = target === "site";
  return {
    name: "svartz-import", compatibility_date: "2026-03-03", ...(settings.account_id && { account_id: settings.account_id }),
    d1_databases: [{ binding: DATABASE, database_name: database.database_name, database_id: database.database_id, remote }],
    r2_buckets: [{ binding: bucketBinding, bucket_name: bucket.bucket_name, ...(bucket.jurisdiction && { jurisdiction: bucket.jurisdiction }), remote }],
  };
}

/** Where files go, in words, for the person who's about to agree to it. */
export function describePlace({ r2_buckets: [bucket], d1_databases: [database] }: ReturnType<typeof storageConfig>, target: FileTarget): string {
  if (target === "local") return "the storage svartz dev uses on this computer, not to the site";
  const { database_name: name, database_id: id } = database!;
  return `the R2 bucket "${bucket!.bucket_name}" on Cloudflare, listed in the D1 database ${name === undefined ? id : `"${name}" (${id})`}`;
}

/** Opens the storage of the vault at `folder`, and makes sure it answers. */
export async function openFileStorage(target: FileTarget, folder: string, config?: string): Promise<OpenStorage> {
  // A config only loads once its vaults' folders are there.
  await mkdir(folder, { recursive: true });
  const { vaults, configDir } = await loadConfig(config);
  const vault = vaultAt(vaults, folder);
  if (!vault) throw new Error(`No vault in the site's config is at ${folder}, so there's no telling where its files go. Set one up first, with the media plugin.`);
  const media = mediaOf(vault);
  if (!media) throw new Error(`Vault "${vault.id}" has no storage for files. Add media({ bucket: … }) from @svartz/plugin-media to its plugins.`);
  const wrangler = await loadWrangler(configDir);
  const { settings, folder: dataFolder } = settingsOf(vault, configDir, wrangler);
  const bindings = storageConfig(settings, media.options.bucket.env, target);

  const temporary = await mkdtemp(path.join(os.tmpdir(), "svartz-import-"));
  const removeTemporary = () => rm(temporary, { recursive: true, force: true });
  try {
    const configPath = path.join(temporary, "wrangler.json");
    await writeFile(configPath, JSON.stringify(bindings));
    const proxy = await wrangler.getPlatformProxy({
      configPath, remoteBindings: target === "site",
      persist: target === "site" ? false : { path: path.join(dataFolder, ".wrangler", "state", "v3") },
    });
    const database = proxy.env[DATABASE] as { prepare(query: string): { all(): Promise<unknown> } };
    const bucket = proxy.env[media.options.bucket.env] as { head(key: string): Promise<unknown> };
    try {
      // A wrong id or a missing login shows here, and not after hours of reading the wiki.
      await Promise.all([database.prepare("SELECT 1").all(), bucket.head("svartz-bucket-id")]);
    } catch (cause) {
      await proxy.dispose();
      throw cause;
    }
    const { importStorage } = await import(pathToFileURL(media.module).href) as MediaServer;
    return {
      storage: importStorage({ database, bucket }, media.options.limits),
      place: describePlace(bindings, target),
      close: async () => {
        await proxy.dispose();
        await removeTemporary();
      },
    };
  } catch (cause) {
    await removeTemporary();
    throw new Error(`Couldn't open the site's file storage: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}
