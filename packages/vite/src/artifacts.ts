import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Artifact, BrowserResource, NormalizedSvartzPlugin, ResolvedConfig } from "@svartz/core";
import { fieldKindsSource, type FieldKindSource } from "./field-kinds";
import type { ProtectedBridgeModule } from "./protected-bridge";

const GENERATED_ARTIFACTS_DIRNAME = "artifacts" as const;
const GENERATED_PAGES_DIRNAME = "pages" as const;
const GENERATED_INDEX_BASENAME = "index.ts" as const;
const GENERATED_SEARCH_BASENAME = "search.ts" as const;
const GENERATED_RUNTIME_THEME_BASENAME = "runtime-theme.ts" as const;
const GENERATED_RUNTIME_ARTIFACTS_BASENAME = "runtime-artifacts.ts" as const;
const GENERATED_RUNTIME_SERVER_BASENAME = "runtime-server.ts" as const;
const GENERATED_PLUGIN_PAGES_BASENAME = "plugin-pages.ts" as const;

function getVaultBuildRoot(config: ResolvedConfig): string {
  return resolve(config.outDir, "..");
}

function getGeneratedArtifactsRoot(config: ResolvedConfig): string {
  return join(getVaultBuildRoot(config), GENERATED_ARTIFACTS_DIRNAME);
}

function getGeneratedPagesRoot(config: ResolvedConfig): string {
  return join(getGeneratedArtifactsRoot(config), GENERATED_PAGES_DIRNAME);
}

function getGeneratedIndexModulePath(config: ResolvedConfig): string {
  return join(getGeneratedArtifactsRoot(config), GENERATED_INDEX_BASENAME);
}

function getGeneratedSearchModulePath(config: ResolvedConfig): string {
  return join(getGeneratedArtifactsRoot(config), GENERATED_SEARCH_BASENAME);
}

function getGeneratedRuntimeThemeModulePath(config: ResolvedConfig): string {
  return join(getGeneratedArtifactsRoot(config), GENERATED_RUNTIME_THEME_BASENAME);
}

function getGeneratedRuntimeArtifactsModulePath(config: ResolvedConfig): string {
  return join(getGeneratedArtifactsRoot(config), GENERATED_RUNTIME_ARTIFACTS_BASENAME);
}

function getGeneratedPageModulePath(
  config: ResolvedConfig,
  relativePagePath: string,
): string {
  return join(getGeneratedPagesRoot(config), relativePagePath);
}

function getGeneratedRuntimeServerModulePath(config: ResolvedConfig): string {
  return join(getGeneratedArtifactsRoot(config), GENERATED_RUNTIME_SERVER_BASENAME);
}

function getGeneratedPluginPagesModulePath(config: ResolvedConfig): string {
  return join(getGeneratedArtifactsRoot(config), GENERATED_PLUGIN_PAGES_BASENAME);
}

/**
 * The page names the vault's plugins claim under `/-/`, which `virtual:svartz/host` reads so the plugin page route's
 * param matchers can tell a plugin page from a note in a folder named `-`, on the server and in the browser.
 */
function createPluginPagesModuleSource(plugins: readonly NormalizedSvartzPlugin[]): string {
  return `export const pluginPages = ${JSON.stringify(plugins.flatMap(({ server }) => server?.pages ?? []))};\n`;
}

function resolveCoreModuleId(): string {
  return typeof import.meta.resolve === "function"
    ? fileURLToPath(import.meta.resolve("@svartz/core"))
    : resolve(dirname(fileURLToPath(import.meta.url)), "../node_modules/@svartz/core/dist/index.js");
}

/** A JSON value as a source expression. Parsed at runtime: an object literal would turn an own `__proto__` key into a prototype. */
function jsonExpression(value: unknown): string {
  return value === undefined ? "undefined" : `JSON.parse(${JSON.stringify(JSON.stringify(value))})`;
}

/** The SvelteKit the server registry runs under, which decides where it reads the private env from. */
interface ServerRuntime {
  readonly kit3: boolean;
  /** The app deploys to Cloudflare: under SvelteKit 3, bindings come from `cloudflare:workers`. */
  readonly cloudflare: boolean;
}

/** SvelteKit 2's private env module, and the env and flags each runtime hands `createServerHandle`. */
function serverRuntimeSource({ kit3, cloudflare }: ServerRuntime): { imports: string[]; runtime: string } {
  if (!kit3) {
    return {
      imports: [`import { env } from "$env/dynamic/private";`, `import { building, dev } from "$app/environment";`],
      runtime: "{ privateEnv: env, building, dev }",
    };
  }
  // SvelteKit 3's `$env/dynamic/private` holds only declared variables, so plugins read the process env. Workers have
  // no `process` without `nodejs_compat`.
  const privateEnv = "globalThis.process?.env ?? {}";
  const flags = `import { building, dev } from "$app/env";`;
  if (!cloudflare) return { imports: [flags], runtime: `{ privateEnv: ${privateEnv}, building, dev }` };
  return {
    imports: [
      flags,
      // Only workerd has `cloudflare:workers`. Dev, prerendering and `svartz preview` run this module in Node, where
      // dev reads bindings through Wrangler and prerendering never serves plugins.
      `const workers = globalThis.navigator?.userAgent === "Cloudflare-Workers" ? await import("cloudflare:workers") : undefined;`,
    ],
    runtime: `{ privateEnv: ${privateEnv}, workers, building, dev }`,
  };
}

/** `virtual:svartz/server` for a vault without runtime routes: the handle passes through and no page renders. */
const PASSTHROUGH_SERVER_SOURCE = [
  "export const svartzHandle = ({ event, resolve }) => resolve(event);",
  "export const svartzPage = async () => undefined;",
  "",
].join("\n");

/**
 * The vault's server-only module: its active server plugins as a registry; `svartzHandle`, the SvelteKit `handle`
 * that routes `/_svartz/<id>/` to them; and `svartzPage`, which renders their pages under `/-/` for the plugin page
 * route's `load`. `virtual:svartz/server` is this module in the standalone shell; host apps get one that chains every
 * vault's. Its env imports keep it out of client bundles.
 * `serverData` is what each plugin's hooks recorded for its server module this build, keyed by plugin id.
 */
function createServerRegistrySource(
  config: ResolvedConfig,
  plugins: readonly NormalizedSvartzPlugin[],
  deploymentBasePath = "",
  markdown: Readonly<Record<string, string>> = {},
  serverData: ReadonlyMap<string, unknown> = new Map(),
  serverRuntime: ServerRuntime = { kit3: false, cloudflare: false },
): string {
  const servers = plugins.flatMap(({ id, server }) => {
    if (!server) return [];
    const specifier = server.module.startsWith("file:") ? fileURLToPath(server.module) : server.module;
    const options = jsonExpression(server.options);
    const data = jsonExpression(serverData.get(id));
    const eager = server.eager ? ", eager: true" : "";
    const pages = server.pages?.length ? `, pages: ${JSON.stringify(server.pages)}` : "";
    return [`  { id: ${JSON.stringify(id)}, load: () => import(${JSON.stringify(specifier)}), options: ${options}, data: ${data}${eager}${pages} },`];
  });
  // With no runtime routes the handle passes through, so the server bundle gains nothing else.
  if (servers.length === 0 && Object.keys(markdown).length === 0) return PASSTHROUGH_SERVER_SOURCE;
  const { favicon: _faviconSource, ...site } = config.site;
  const registry = [
    `const registry = {`,
    `  basePath: ${JSON.stringify(`${deploymentBasePath}${config.mountPath}`)},`,
    `  vault: ${JSON.stringify({ id: config.id, mountPath: config.mountPath, site })},`,
    `  servers: [\n${servers.map((server) => `  ${server}`).join("\n")}\n  ],`,
    `  markdown: ${JSON.stringify(markdown)},`,
    `};`,
  ].join("\n");
  const { imports, runtime } = serverRuntimeSource(serverRuntime);
  return [
    ...imports,
    `import { createServer } from ${JSON.stringify(resolveCoreModuleId())};`,
    "",
    registry,
    `const server = createServer(registry, ${runtime});`,
    "export const svartzHandle = server.handle;",
    "export const svartzPage = server.page;",
    "",
  ].join("\n");
}

function createArtifactsVirtualModuleSource(
  artifacts: readonly Artifact[],
  indexModulePath: string,
  searchModulePath: string,
  themeConfig: Record<string, unknown> = {},
  siteConfig: ResolvedConfig["site"] = { title: "Svartz" },
  browserResources: readonly BrowserResource[] = [],
  vaultId = "default",
  protectedBridgeModules: readonly ProtectedBridgeModule[] = [],
  deploymentBasePath = "",
  fieldKinds: readonly FieldKindSource[] = [],
): string {
  const coreModuleId = resolveCoreModuleId();
  const records = artifacts.map((artifact) => ({
    key: artifact.key,
    path: artifact.path,
    type: artifact.type,
    noteSlug: artifact.noteSlug,
  }));

  const svelteArtifacts = artifacts.filter((artifact) => artifact.type === "svelte");
  const noteLoaders = svelteArtifacts
    .map(
      (artifact) =>
        `  ${JSON.stringify(artifact.key)}: () => import(${JSON.stringify(artifact.path)}),`,
    )
    .join("\n");
  const resourceImports = browserResources.map((resource, index) =>
    resource.kind === "asset"
      ? `import browserAsset${index} from ${JSON.stringify(resource.importId)};`
      : resource.kind === "script"
      ? ""
      : `import ${JSON.stringify(resource.importId)};`,
  ).join("\n");
  const scriptLoaders = browserResources.filter((resource) => resource.kind === "script")
    .map((resource) => `  { id: ${JSON.stringify(resource.id)}, load: () => import(${JSON.stringify(resource.importId)}), options: ${JSON.stringify(resource.options ?? null)} },`)
    .join("\n");
  const resourceUrls = browserResources.flatMap((resource, index) =>
    resource.kind === "asset" ? [`  ${JSON.stringify(resource.id)}: browserAsset${index},`] : [],
  ).join("\n");
  const { favicon: _faviconSource, ...authoredSiteConfig } = siteConfig;
  // Themes link the feed only when discovery emitted it; `discovery.feed.enabled: false` skips it.
  const feed = artifacts.some((artifact) => artifact.key === "assets/rss.xml");
  const publicSiteConfig = feed ? { ...authoredSiteConfig, feed } : authoredSiteConfig;
  const bridgeLoaders = protectedBridgeModules.map((module) =>
    `  ${JSON.stringify(module.id)}: () => import(${JSON.stringify(module.path)}),`,
  ).join("\n");

  return [
    resourceImports,
    `import { index, graph, backlinks, search, tags, folders, routes, assets } from ${JSON.stringify(indexModulePath)};`,
    `import { searchDocuments, searchIndex } from ${JSON.stringify(searchModulePath)};`,
    fieldKindsSource(fieldKinds),
    `import { createVaultView, mergeProtectedIndex, mountBrowserScripts, SEARCH_INDEX_OPTIONS } from ${JSON.stringify(coreModuleId)};`,
    "",
    `export const artifacts = new Map(${JSON.stringify(records)}.map((record) => [record.key, record]));`,
    `export const browserResources = {\n${resourceUrls}\n};`,
    `const browserScripts = [\n${scriptLoaders}\n];`,
    "export async function mountBrowserResources(pathname, note, mountContent, pageForms) {",
    "  if (import.meta.env.SSR) return () => {};",
    `  return mountBrowserScripts(browserScripts, pathname, { base: ${JSON.stringify(deploymentBasePath)}, note, mountContent, pageForms });`,
    "}",
    `const protectedBridgeLoaders = {\n${bridgeLoaders}\n};`,
    "export async function loadProtectedBridgeUrls(ids) {",
    "  const entries = await Promise.all(ids.map(async (id) => {",
    "    const load = protectedBridgeLoaders[id];",
    "    if (!load) throw new Error(`Unsupported protected runtime import: ${id}`);",
    "    const module = await load();",
    "    if (!module.svartzBridgeExports) throw new Error(`Incomplete protected runtime bridge: ${id}`);",
    "    return [id, module.svartzBridgeUrl];",
    "  }));",
    "  return Object.fromEntries(entries);",
    "}",
    "",
    "const noteArtifactLoaders = {",
    noteLoaders,
    "};",
    "const noteArtifactModules = new Map();",
    "const pendingNoteArtifacts = new Map();",
    "",
    "export function hasNoteArtifact(key) {",
    "  return Object.hasOwn(noteArtifactLoaders, key);",
    "}",
    "export async function prepareNoteArtifact(key) {",
    "  const load = noteArtifactLoaders[key];",
    '  if (!load) throw new Error(`[svartz:vite] note artifact "${key}" is not available`);',
    "  if (noteArtifactModules.has(key)) return noteArtifactModules.get(key);",
    "  let pending = pendingNoteArtifacts.get(key);",
    "  if (!pending) {",
    "    pending = load().then((module) => { noteArtifactModules.set(key, module); pendingNoteArtifacts.delete(key); return module; },",
    "      (error) => { pendingNoteArtifacts.delete(key); throw error; });",
    "    pendingNoteArtifacts.set(key, pending);",
    "  }",
    "  return pending;",
    "}",
    "",
    "export function getNoteArtifact(key) {",
    "  const artifact = noteArtifactModules.get(key);",
    "  if (!artifact) {",
    '    throw new Error(`[svartz:vite] note artifact "${key}" was not prepared`);',
    "  }",
    "  return artifact;",
    "}",
    "",
    `export const themeConfig = ${JSON.stringify(themeConfig)};`,
    `export const siteConfig = ${JSON.stringify(publicSiteConfig)};`,
    `export const deploymentBasePath = ${JSON.stringify(deploymentBasePath)};`,
    `export const vault = createVaultView(index, ${JSON.stringify(vaultId)}, deploymentBasePath, fieldKinds);`,
    `export function createUnlockedVault(groups) {`,
    `  const unlockedIndex = mergeProtectedIndex(index, groups);`,
    `  return { index: unlockedIndex, vault: createVaultView(unlockedIndex, ${JSON.stringify(vaultId)}, deploymentBasePath, fieldKinds), searchDocuments: unlockedIndex.search, searchIndex: groups.length ? undefined : searchIndex };`,
    `}`,
    `export const searchOptions = SEARCH_INDEX_OPTIONS;`,
    "",
    "export { index, graph, backlinks, search, tags, folders, routes, assets, searchDocuments, searchIndex };",
  ].join("\n");
}

export {
  createArtifactsVirtualModuleSource,
  createPluginPagesModuleSource,
  createServerRegistrySource,
  GENERATED_ARTIFACTS_DIRNAME,
  GENERATED_INDEX_BASENAME,
  GENERATED_PAGES_DIRNAME,
  GENERATED_RUNTIME_ARTIFACTS_BASENAME,
  GENERATED_RUNTIME_THEME_BASENAME,
  GENERATED_SEARCH_BASENAME,
  getGeneratedArtifactsRoot,
  getGeneratedIndexModulePath,
  getGeneratedPageModulePath,
  getGeneratedPagesRoot,
  getGeneratedPluginPagesModulePath,
  getGeneratedRuntimeArtifactsModulePath,
  getGeneratedRuntimeServerModulePath,
  getGeneratedRuntimeThemeModulePath,
  getGeneratedSearchModulePath,
  getVaultBuildRoot,
};
