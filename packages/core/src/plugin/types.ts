import type {
  ArtifactBag,
  ChangeEvent,
  Index,
  MaybePromise,
  ProcessedFile,
  ResolvedConfig,
} from "../types";
import type { CompilerContributions } from "./compiler";
import type { ServerModuleSpec } from "./server";

// --- Hook options ---

type HookOptions = {
  fatal?: boolean;
  enforce?: "pre" | "post";
  parallel?: boolean;
};

// --- Hook types (object form) ---

type PluginHook = {
  run: (ctx: PluginContext) => MaybePromise<void>;
  options?: HookOptions;
};

type PluginChangeHook = {
  run: (event: ChangeEvent, ctx: PluginContext) => MaybePromise<void>;
  options?: HookOptions;
};

// --- Hook input types (shorthand | object) ---

type PluginHookInput =
  | ((ctx: PluginContext) => MaybePromise<void>)
  | PluginHook;

type PluginChangeHookInput =
  | ((event: ChangeEvent, ctx: PluginContext) => MaybePromise<void>)
  | PluginChangeHook;

// --- Plugin context ---

interface PluginContext {
  readonly config: ResolvedConfig;
  /**
   * Every plugin this build runs for the vault: core's, the theme preset's and the config's, merged. `config.plugins`
   * holds only the config's.
   */
  readonly plugins?: readonly NormalizedSvartzPlugin[];
  /** The field kinds those plugins register, for the theme that reads page types. */
  readonly fieldKinds?: readonly RegisteredFieldKind[];
  files: ProcessedFile[];
  artifacts: ArtifactBag;
  index?: Index;
  meta: Map<string, unknown>;
  compiler?: CompilerContributions;
}

/** Every vault in the config, and the one a {@link SvartzPlugin.forVault} call resolves the plugin for. */
interface SiteVaults {
  readonly vault: ResolvedConfig;
  readonly vaults: readonly ResolvedConfig[];
}

// --- Pipeline stage names (canonical execution order) ---

const STAGE_NAMES = [
  "buildStart",
  "configResolved",
  "discoverFiles",
  "parseFrontmatter",
  "filterUnpublished",
  "allocateRoutes",
  "resolveLinks",
  "transformOfm",
  "transformGfm",
  "transformToc",
  "transformDescription",
  "transformSyntax",
  "transformLatex",
  "transformEmbeds",
  "indexContent",
  "emitArtifacts",
  "buildEnd",
] as const;

type StageName = (typeof STAGE_NAMES)[number];

// --- Permissions (collected by `@svartz/auth`) ---

/** What a permission lets someone do. */
type PermissionAction = "read" | "write" | "delete";

/** `namespace:feature:action`, where the namespace is the declaring plugin's id: `annotations:comments:delete`. */
type PermissionSlug = `${string}:${string}:${PermissionAction}`;

/**
 * A permission a plugin checks with `can()` from `@svartz/auth/server`. `defaults` are the site-wide grants to the
 * built-in actors (`guest` is everyone, `signed-in` everyone with an account) until a stored grant says otherwise.
 */
interface PermissionDeclaration {
  readonly slug: PermissionSlug;
  /** Short, for the dashboard: "Delete any comment". */
  readonly name: string;
  /** One sentence on what holding it allows. */
  readonly description: string;
  readonly defaults?: { readonly guest?: "allow" | "deny"; readonly "signed-in"?: "allow" | "deny" };
  /**
   * Set for a permission that administers the site rather than a page's content: seeing or changing who may do what,
   * moderating people. Owning a page, as an account owns its user page or a group's owners what the group is linked
   * to, never gives it; only the `admin` role or a grant does.
   */
  readonly administrative?: boolean;
}

// --- Field kinds (used by `@svartz/theme-wiki`'s page types) ---

/**
 * A kind of field a plugin adds to the wiki's page types: the files that hold its parts, each an absolute path or a
 * `file:` URL, such as `new URL("./location.ts", import.meta.url).href`. They run in the browser, so none may import
 * the plugin's server or build code.
 */
interface FieldKindFiles {
  /** Default-exports the kind, a `FieldKind` from `@svartz/theme-wiki/page-types`. The build runs it too. */
  readonly kind: string;
  /** The Svelte component that shows a value; its props are `FieldKindProps` from `@svartz/theme-wiki/page-types`. */
  readonly component: string;
  /**
   * A Svelte component an editor fills the field in with; its props are `FieldInputProps` from
   * `@svartz/theme-wiki/page-types`. Loaded in the editor only. A kind without one gets a text input.
   */
  readonly input?: string;
}

/** A plugin's field kind once its files are loaded, before the theme checks it. */
interface RegisteredFieldKind {
  /** The id of the plugin that registers it. */
  readonly plugin: string;
  /** What the `kind` file default-exports. */
  readonly kind: unknown;
  /** What the `component` file default-exports. Absent in the build, which renders nothing. */
  readonly component?: unknown;
  /** Loads what the `input` file exports, for an editor. */
  readonly input?: () => Promise<{ readonly default: unknown }>;
}

// --- Plugin interface (author-facing) ---

interface SvartzPlugin {
  readonly id: string;
  readonly contractVersion?: string;
  readonly disabled?: boolean;
  /**
   * Answers requests under `/_svartz/<id>/` at runtime, and renders its `pages` under `/-/`. Needs a server target;
   * the id must be a URL path segment.
   */
  readonly server?: ServerModuleSpec;
  /** The permissions this plugin checks, each in its own namespace (`<id>:feature:action`). `auth` collects them at build time. */
  readonly permissions?: readonly PermissionDeclaration[];
  /** Kinds of field this plugin adds to the wiki theme's page types. */
  readonly fieldKinds?: readonly FieldKindFiles[];
  /**
   * For plugins that span vaults: runs once per vault at config resolution, after every vault resolves, and returns
   * the plugin that vault runs. Throw to fail config resolution, naming the vault.
   */
  readonly forVault?: (site: SiteVaults) => SvartzPlugin;
  /**
   * The plain data the plugin was made from, such as a factory's options merged over its defaults. A plugin whose
   * output depends on values its hooks close over puts them here: a closure's captured values can't be read from
   * outside, and the version cache of `@svartz/plugin-history` compiles versions again when this changes.
   */
  readonly options?: unknown;
  /**
   * Files the plugin's hooks read while building, such as a bibliography, each a path from the vault's folder or an
   * absolute one. `options` holds their paths; the version cache of `@svartz/plugin-history` also reads their
   * contents, and compiles versions again when one changes.
   */
  readonly reads?: readonly string[];

  // Lifecycle hooks
  buildStart?: PluginHookInput;
  configResolved?: PluginHookInput;
  buildEnd?: PluginHookInput;
  handleChange?: PluginChangeHookInput;

  // Pipeline hooks (plugin-specific, in execution order)
  discoverFiles?: PluginHookInput;
  parseFrontmatter?: PluginHookInput;
  filterUnpublished?: PluginHookInput;
  allocateRoutes?: PluginHookInput;
  resolveLinks?: PluginHookInput;
  transformOfm?: PluginHookInput;
  transformGfm?: PluginHookInput;
  transformToc?: PluginHookInput;
  transformDescription?: PluginHookInput;
  transformSyntax?: PluginHookInput;
  transformLatex?: PluginHookInput;
  transformEmbeds?: PluginHookInput;
  indexContent?: PluginHookInput;
  emitArtifacts?: PluginHookInput;
}

// --- Normalized plugin (runner-facing, all hooks in object form) ---

interface NormalizedSvartzPlugin {
  readonly id: string;
  readonly contractVersion?: string;
  readonly disabled?: boolean;
  readonly server?: ServerModuleSpec;
  readonly permissions?: SvartzPlugin["permissions"];
  readonly fieldKinds?: SvartzPlugin["fieldKinds"];
  readonly forVault?: SvartzPlugin["forVault"];
  readonly options?: SvartzPlugin["options"];
  readonly reads?: SvartzPlugin["reads"];

  // Lifecycle hooks
  buildStart?: PluginHook;
  configResolved?: PluginHook;
  buildEnd?: PluginHook;
  handleChange?: PluginChangeHook;

  // Pipeline hooks
  discoverFiles?: PluginHook;
  parseFrontmatter?: PluginHook;
  filterUnpublished?: PluginHook;
  allocateRoutes?: PluginHook;
  resolveLinks?: PluginHook;
  transformOfm?: PluginHook;
  transformGfm?: PluginHook;
  transformToc?: PluginHook;
  transformDescription?: PluginHook;
  transformSyntax?: PluginHook;
  transformLatex?: PluginHook;
  transformEmbeds?: PluginHook;
  indexContent?: PluginHook;
  emitArtifacts?: PluginHook;
}

export type {
  FieldKindFiles,
  RegisteredFieldKind,
  HookOptions,
  PluginHook,
  PluginChangeHook,
  PluginHookInput,
  PluginChangeHookInput,
  PluginContext,
  PermissionAction,
  PermissionDeclaration,
  PermissionSlug,
  SiteVaults,
  SvartzPlugin,
  NormalizedSvartzPlugin,
  StageName,
};

export { STAGE_NAMES };
