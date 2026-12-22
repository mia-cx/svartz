/**
 * `@svartz/plugin-submissions`: readers edit a published note, or write a new one, from the site, and the site opens
 * a pull request.
 *
 * ```ts
 * plugins: [submissions({ repo: "wikiplace/wikiplace.live", labels: ["submission"] })]
 * ```
 *
 * The build records each editable note's repository path and the commit it built from, for the server only.
 * The vault needs a server target (`cloudflare-workers`, `cloudflare-pages` or `node`).
 */
import { execFile, execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  definePlugin,
  getCompilerContributions,
  type EnvReference,
  type NormalizedSvartzPlugin,
  type PluginContext,
  type ProcessedFile,
  type ResolvedConfig,
  type SvartzPlugin,
} from "@svartz/core";
import { publishedAttachments, sharedAttachmentNames, wikilinkResolver } from "@svartz/plugins";
import { alternateNames, alternateRoutes, isNote, pathRoute, requestedSlug, routeHref } from "@svartz/plugins/routes";
import { PLUGIN_ID, type BrowserOptions, type LinkTarget } from "./api";
import { sameRepository } from "./github";
import type { GuardOptions, RateLimitOptions, TurnstileOptions } from "./guard";
import { permissions } from "./permissions";
import type { BuildData, Credentials, Mode, RouteHolder, ServerOptions } from "./server";
import type { SyncOptions } from "./sync";

export interface SubmissionsOptions {
  /** The GitHub repository pull requests open on, as `owner/name`. */
  readonly repo: string;
  /** The branch pull requests target. Default: the repository's default branch. */
  readonly branch?: string;
  /** The vault folder's path inside the repository, such as `"content"`. Default: read from git. */
  readonly vaultRoot?: string;
  /** Labels every submission's pull request gets. */
  readonly labels?: readonly string[];
  /**
   * The server environment variable holding a fine-grained GitHub token with read and write access to the
   * repository's Contents and Pull requests. Default, unless `app` is set: `{ env: "SVARTZ_GITHUB_TOKEN" }`.
   */
  readonly token?: EnvReference;
  /** Open pull requests as a GitHub App, in place of `token`: they then come from `<app>[bot]`. */
  readonly app?: {
    /** The App's ID, or its Client ID. */
    readonly id: number | string;
    /** The server environment variable holding the App's private key, the `.pem` file GitHub generates. */
    readonly privateKey: EnvReference;
    /** The App's installation ID on `repo`. Default: looked up from the repository. */
    readonly installation?: number;
  };
  /**
   * Which saves commit straight to the branch. On a site with accounts, `permission` commits for whoever holds
   * `submissions:commits:write` on the page and opens a pull request for the rest; `commit` refuses the rest instead;
   * `pull-request` never commits. Commits need `app` and the `auth` plugin on the same vault. Default: `"permission"`.
   */
  readonly mode?: Mode;
  /** Reader sign-in, through the `auth` plugin on the same vault. */
  readonly signIn?: {
    /** Refuse submissions from readers who aren't signed in; the editor asks them to sign in. Default: `false`. */
    readonly required?: boolean;
  };
  /**
   * Mirror the repository's activity through GitHub webhooks into D1, and show editors their edit going live. Needs a
   * Cloudflare target.
   */
  readonly sync?: {
    /** The D1 binding the mirror lives in, such as `{ env: "SVARTZ_DB" }`; it may be the one `auth` uses. */
    readonly database: EnvReference;
    /** The server environment variable holding the webhook secret the GitHub App signs its deliveries with. */
    readonly webhookSecret: EnvReference;
    /**
     * What "live" means: a successful run of a workflow file in `.github/workflows/`, such as `{ workflow: "deploy.yml" }`,
     * or a successful deployment to an environment, such as `{ environment: "production" }`.
     */
    readonly live: { readonly workflow: string } | { readonly environment: string };
  };
  /** What every submission must pass before it reaches GitHub. */
  readonly guard?: {
    /** Show a Cloudflare Turnstile challenge in the editor and verify its token on the server. Skipped when sign-in is required. */
    readonly turnstile?: TurnstileOptions;
    /** Submissions allowed per signed-in identity, or per IP when anonymous. Default: 10 an hour. */
    readonly rateLimit?: RateLimitOptions;
  };
}

const DEFAULT_TOKEN: EnvReference = { env: "SVARTZ_GITHUB_TOKEN" };
const DEFAULT_RATE_LIMIT: RateLimitOptions = { limit: 10, period: 60 * 60 };
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

function fail(message: string): never {
  throw new Error(`[submissions] ${message}`);
}

const isBlank = (value: unknown) => typeof value !== "string" || !value.trim();
const isPositiveInteger = (value: unknown) => Number.isInteger(value) && (value as number) > 0;

/** Refuse guard config the server could never apply, so a typo fails the build instead of every submission. */
function guardOptions({ signIn = {}, guard = {} }: SubmissionsOptions): GuardOptions {
  const { turnstile, rateLimit = DEFAULT_RATE_LIMIT } = guard;
  const { required = false } = signIn;
  if (typeof required !== "boolean") fail("signIn.required must be true or false");
  if (turnstile) {
    if (isBlank(turnstile.siteKey)) fail("guard.turnstile.siteKey must be the widget's site key");
    if (isBlank(turnstile.secret?.env)) fail('guard.turnstile.secret must name its environment variable: { env: "NAME" }');
  }
  if (!isPositiveInteger(rateLimit.limit) || !isPositiveInteger(rateLimit.period)) {
    fail("guard.rateLimit needs a whole number of submissions (limit) per whole number of seconds (period)");
  }
  return {
    ...(required ? { signInRequired: true } : {}),
    // Signed-in readers skip the challenge, so a site that requires sign-in never shows it.
    ...(turnstile && !required ? { turnstile: { siteKey: turnstile.siteKey, secret: { env: turnstile.secret.env } } } : {}),
    rateLimit: { limit: rateLimit.limit, period: rateLimit.period },
  };
}

/** Required sign-in and commits need the `auth` plugin on the same vault: nobody could sign in, or have an account. */
function checkVault(vault: { readonly id: string; readonly plugins: readonly unknown[] }, needs: string): void {
  const auth = (vault.plugins as readonly SvartzPlugin[]).find(({ id }) => id === "auth");
  if (!auth?.server || auth.disabled) fail(`vault "${vault.id}" ${needs} without auth; add auth({ providers: … }) to the same vault`);
}

const MODES: readonly Mode[] = ["commit", "pull-request", "permission"];

/**
 * The mode, refused at load when it can never work. Commits are made by a GitHub App, so `commit` needs `app`; the
 * build can't ask GitHub what the App may do, so a missing Contents permission shows on the first save instead.
 */
function modeOption({ mode = "permission", app }: SubmissionsOptions): Mode {
  if (!MODES.includes(mode)) fail(`mode must be "commit", "pull-request" or "permission", not ${JSON.stringify(mode)}`);
  if (mode === "commit" && !app) {
    fail('mode "commit" needs a GitHub App: commits are made by the App, so set app (see the README\'s GitHub App section) and give it Contents write on the branch');
  }
  return mode;
}

// Beside this module in dist.
const SERVER_MODULE = fileURLToPath(new URL("./server.js", import.meta.url));
const BROWSER_SCRIPT = fileURLToPath(new URL("./browser.js", import.meta.url));
const STYLESHEET = fileURLToPath(new URL("./browser.css", import.meta.url));

const exec = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", ["-C", cwd, ...args])).stdout.trim();
}

/** The commit the vault is built from, and the vault's folder inside its repository. */
async function readCheckout(vaultPath: string): Promise<{ commit: string; vaultRoot: string }> {
  try {
    const [top, commit] = await Promise.all([git(vaultPath, "rev-parse", "--show-toplevel"), git(vaultPath, "rev-parse", "HEAD")]);
    // Both sides resolved, so a symlinked checkout (macOS's /tmp) still yields a relative path.
    const vaultRoot = relative(await realpath(top), await realpath(vaultPath)).replaceAll("\\", "/");
    return { commit, vaultRoot };
  } catch (cause) {
    throw new Error(
      `[submissions] ${vaultPath} must be in a git checkout with at least one commit: edits branch from the commit the site is built from.`,
      { cause },
    );
  }
}

/**
 * `vault`'s folder in its repository, as the build will find it: `vaultRoot` when the config names one, else where git
 * places the vault's folder. `undefined` outside a git checkout, where the build fails anyway.
 */
function folderOf(vault: ResolvedConfig, vaultRoot: string | undefined): string | undefined {
  if (vaultRoot !== undefined) return vaultRoot;
  try {
    const folder = realpathSync(resolve(vault.path));
    const top = execFileSync("git", ["-C", folder, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return relative(realpathSync(top), folder).replaceAll("\\", "/");
  } catch {
    return undefined;
  }
}

/**
 * Sync keys a vault's saved submissions by repository and folder, so two syncing vaults on the same folder of the same
 * repository would share them, and a reviewer of one could close the other's. Refuse that, naming both vaults.
 */
function refuseSharedSync(vault: ResolvedConfig, vaults: readonly ResolvedConfig[], repo: string, vaultRoot: string | undefined): void {
  for (const other of vaults) {
    if (other.id === vault.id) continue;
    const theirs = (other.plugins as readonly SvartzPlugin[]).find(({ id, disabled }) => id === PLUGIN_ID && !disabled)?.server?.options as ServerOptions | undefined;
    if (!theirs?.sync || !sameRepository(theirs.repo, repo)) continue;
    const folder = folderOf(vault, vaultRoot);
    if (folder === undefined || folder !== folderOf(other, theirs.vaultRoot)) continue;
    fail(`vaults "${vault.id}" and "${other.id}" both sync submissions for the folder "${folder}" of ${repo.toLowerCase()}, so each would close the other's; give each vault its own folder, or sync only one`);
  }
}

/** `"./content/"` → `"content"`; the repository root is `""`. */
function normalizeVaultRoot(value: string): string {
  const root = value.replaceAll("\\", "/").replace(/^(?:\.\/)+|^\/+|\/+$/g, "");
  if (isAbsolute(value) || root.split("/").includes("..")) {
    fail(`vaultRoot "${value}" must be a folder inside the repository, such as "content".`);
  }
  return root === "." ? "" : root;
}

/**
 * Every route a note holds or would ask for again, of any type and protected ones included, and every route its
 * aliases redirect from or ask to, each mapped to the note that holds it. Read from the files rather than the index:
 * the index redacts protected notes' paths and leaves hidden ones out.
 */
function routeClaims(files: readonly ProcessedFile[], mountPath: string, aliasesField: string): Pick<BuildData, "routes" | "aliases"> {
  const notes = files.filter(isNote).sort((a, b) => a.path.localeCompare(b.path));
  const holder = (file: ProcessedFile): RouteHolder => ({ slug: file.slug, href: file.protection?.hidden ? null : routeHref(file.slug, mountPath) });
  // A note's own route first, so a key two notes ask for names the one holding it.
  const routes: Record<string, RouteHolder> = Object.fromEntries(notes.map((file) => [file.slug, holder(file)]));
  // Path order, as `core:allocate-routes` grants a redirect two notes ask for to the first.
  const aliases: Record<string, RouteHolder> = {};
  for (const file of notes) {
    for (const key of [requestedSlug(file), pathRoute(file.path)]) routes[key] ??= holder(file);
    for (const key of alternateRoutes(file.frontmatter, aliasesField)) aliases[key] ??= holder(file);
  }
  return { routes, aliases };
}

/**
 * What a wikilink to each published note says, as Obsidian writes it: the note's name when the build resolves that
 * to this note from anywhere, or else its vault path. Any note (protected and hidden ones included) taking the name,
 * by file name, slug or alias, makes the link name the path. Each also carries what the Split preview resolves links
 * by: its slug, path and aliases.
 */
function linkTargets(published: ReadonlyArray<{ href: string; path: string; slug: string; title: string }>, ctx: PluginContext): LinkTarget[] {
  const resolve = wikilinkResolver(ctx);
  const frontmatter = new Map(ctx.files.map((file) => [file.slug, file.frontmatter]));
  return published.map(({ href, path, slug, title }) => {
    const link = path.replace(/\.md$/i, "");
    const name = link.slice(link.lastIndexOf("/") + 1);
    const aliases = alternateNames(frontmatter.get(slug), ctx.config.frontmatter.aliasesField);
    return { link: resolve(name) === slug ? name : link, title, slug, path, href, ...(aliases.length ? { aliases } : {}) };
  });
}

/** Exactly one kind of GitHub credentials, checked so a typo fails the build instead of every submission. */
function credentials({ token, app }: SubmissionsOptions): Credentials {
  if (token && app) fail("set either token or app, not both");
  if (!app) {
    if (token && isBlank(token.env)) fail('token must name its environment variable: { env: "NAME" }');
    return { token: { env: (token ?? DEFAULT_TOKEN).env } };
  }
  if (!isPositiveInteger(app.id) && isBlank(app.id)) fail("app.id must be the App's ID or Client ID");
  if (isBlank(app.privateKey?.env)) fail('app.privateKey must name its environment variable: { env: "NAME" }');
  if (app.installation !== undefined && !isPositiveInteger(app.installation)) {
    fail("app.installation must be the installation's numeric ID, or left out to look it up");
  }
  return {
    app: {
      id: app.id,
      privateKey: { env: app.privateKey.env },
      ...(app.installation === undefined ? {} : { installation: app.installation }),
    },
  };
}

/** A workflow file's name, as `.github/workflows/` holds it. */
const WORKFLOW_FILE = /^[\w.-]+\.ya?ml$/;

/** The `sync` option, refused at load when the server could never use it. */
function syncOptions({ sync }: SubmissionsOptions): SyncOptions | undefined {
  if (sync === undefined) return undefined;
  if (isBlank(sync.database?.env)) fail('sync.database must name the D1 binding: { env: "SVARTZ_DB" }');
  if (isBlank(sync.webhookSecret?.env)) fail('sync.webhookSecret must name its environment variable: { env: "NAME" }');
  const live = sync.live as { workflow?: unknown; environment?: unknown } | undefined;
  const { workflow, environment } = live ?? {};
  if ((workflow === undefined) === (environment === undefined)) {
    fail('sync.live must name either a workflow file, { workflow: "deploy.yml" }, or a deployment environment, { environment: "production" }');
  }
  if (workflow !== undefined && (typeof workflow !== "string" || !WORKFLOW_FILE.test(workflow))) {
    fail('sync.live.workflow must be a file name in .github/workflows/, such as "deploy.yml"');
  }
  if (environment !== undefined && isBlank(environment)) fail("sync.live.environment must name a deployment environment");
  return {
    database: { env: sync.database.env },
    webhookSecret: { env: sync.webhookSecret.env },
    live: typeof workflow === "string" ? { workflow } : { environment: environment as string },
  };
}

/** Let readers edit any published Markdown note, or add one in a published folder, as a pull request on `repo`. */
export function submissions(options: SubmissionsOptions) {
  if (!REPO_PATTERN.test(options.repo)) fail(`repo "${options.repo}" must be "owner/name".`);
  const guard = guardOptions(options);
  const mode = modeOption(options);
  const vaultRoot = options.vaultRoot === undefined ? undefined : normalizeVaultRoot(options.vaultRoot);
  const sync = syncOptions(options);
  const serverOptions: ServerOptions = {
    repo: options.repo,
    ...(options.branch ? { branch: options.branch } : {}),
    labels: [...(options.labels ?? [])],
    ...credentials(options),
    guard,
    mode,
    ...(sync ? { sync } : {}),
    ...(vaultRoot === undefined ? {} : { vaultRoot }),
  };

  const plugin: NormalizedSvartzPlugin = definePlugin(() => ({
    id: PLUGIN_ID,
    server: { module: SERVER_MODULE, options: serverOptions },
    // Guests open pull requests by default only behind Turnstile, which the guard drops when sign-in is required.
    permissions: permissions(guard.turnstile !== undefined, sync !== undefined),
    forVault({ vault, vaults }) {
      if (guard.signInRequired) checkVault(vault, "requires sign-in for submissions");
      if (mode === "commit") checkVault(vault, 'uses submissions mode "commit"');
      if (sync && vault.target.type === "node") {
        fail(`vault "${vault.id}" deploys to node, but sync keeps its mirror in Cloudflare D1; deploy it to cloudflare-workers or cloudflare-pages`);
      }
      if (sync) refuseSharedSync(vault, vaults, options.repo, vaultRoot);
      return plugin;
    },
    emitArtifacts: {
      options: { fatal: true },
      async run(ctx) {
        const checkout = await readCheckout(resolve(ctx.config.path));
        const root = vaultRoot ?? checkout.vaultRoot;
        const entries = ctx.index?.entries ?? [];
        const { aliasesField } = ctx.config.frontmatter;
        const { routes, aliases } = routeClaims(ctx.files, ctx.config.mountPath ?? "", aliasesField);
        // Protected notes stay out: their source must not leave the repository through the site.
        const published = entries
          .filter((entry) => !entry.locked)
          .map((entry) => ({ href: entry.href, path: entry.path.replaceAll("\\", "/"), slug: entry.slug, title: entry.title }));
        const pages: Record<string, string> = Object.fromEntries(published
          .filter(({ path }) => /\.md$/i.test(path))
          .map(({ href, path }) => [href, root ? `${root}/${path}` : path]));
        // New pages go only where a published note already is. Discovery skips hidden folders, so none are here.
        const folders = [...new Set(published.map(({ path }) => path.slice(0, Math.max(path.lastIndexOf("/"), 0))))]
          .sort((a, b) => a.localeCompare(b));

        const compiler = getCompilerContributions(ctx);
        const links = linkTargets(published, ctx);
        // Inline `#tags` link under the theme's tags route, as core:transform-ofm links them.
        const tagsRoute = (ctx.config.theme.routes as { tags?: string } | undefined)?.tags ?? "tags";
        const preview = {
          linkResolution: ctx.config.linkResolution,
          mountPath: ctx.config.mountPath ?? "",
          tagsRoute,
          // Only what the site serves, so an unpublished or protected file's name never leaves the build.
          attachments: publishedAttachments(ctx).map((file) => file.path),
          sharedNames: sharedAttachmentNames(ctx),
          titleField: ctx.config.frontmatter.titleField,
        };
        compiler.serverData.set(PLUGIN_ID, {
          commit: checkout.commit, pages, routes, aliases, aliasesField, passwordGroups: Object.keys(ctx.config.passwordGroups ?? {}), vaultRoot: root, folders, links, preview,
        } satisfies BuildData);
        compiler.browserResources.set(PLUGIN_ID, {
          id: PLUGIN_ID,
          kind: "script",
          importId: BROWSER_SCRIPT,
          options: {
            endpoint: `${ctx.config.mountPath}/_svartz/${PLUGIN_ID}`,
            pages: Object.keys(pages),
            folders,
            ...(guard.turnstile ? { turnstileSiteKey: guard.turnstile.siteKey } : {}),
            ...(sync ? { tracked: true } : {}),
          } satisfies BrowserOptions,
        });
        compiler.browserResources.set(`${PLUGIN_ID}:css`, { id: `${PLUGIN_ID}:css`, kind: "css", importId: STYLESHEET });
      },
    },
  }))();
  return plugin;
}

export type {
  BrowserOptions,
  Destination,
  DestinationResponse,
  EditRequest,
  EditResponse,
  ErrorResponse,
  LinksResponse,
  LinkTarget,
  NewPageRequest,
  SourceResponse,
} from "./api";
export type { Mode } from "./server";
export type { RateLimitOptions, TurnstileOptions } from "./guard";
