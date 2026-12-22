// Shared types
export type {
  Artifact,
  AssetRecord,
  AnalyticsConfig,
  ArtifactBag,
  MaybePromise,
  LinkResolutionStrategy,
  TargetConfig,
  ResolvedConfig,
  ResolvedFrontmatterConfig,
  ResolvedSiteConfig,
  ResolvedDiscoveryConfig,
  DateSource,
  RobotsRule,
  ResolvedThemeConfig,
  ResolvedBuildConfig,
  ResolvedVaultDefaults,
  ProcessedFile,
  ChangeEvent,
  FolderIndexEntry,
  IndexLink,
  IndexEntry,
  Index,
  RawLink,
  GraphTarget,
  Graph,
  RouteIndex,
  SearchDocument,
  TagIndexEntry,
  TocEntry,
} from "./types";
export { createVaultEntryView, createVaultView, type VaultNoteView, type VaultView } from "./vault-view";
export type { CustomInput, CustomInputState, FormField, FormInput, PageForms, PageFormsSite } from "./page-forms";
export { SEARCH_INDEX_OPTIONS } from "./search-options";
export { describeValue } from "./describe-value";
export {
  createProtectionSalt,
  deriveProtectionKey,
  sealProtectedPayload,
  openProtectedPayload,
  ProtectionFormatError,
  ProtectionAuthenticationError,
  type ProtectedEnvelope,
} from "./protection";
export { attachmentPath } from "./attachment-path";
export { accessKeyOf, isAccessKey, pageAccess, yesOrNo, type PageAccess, type UnclearAccess } from "./page-access";
export { ProtectedSession, encodeProtectedPayload, mergeProtectedIndex, resolveProtectedBridgeImports, type ProtectedGroupPayload } from "./protected-session";

// Plugin contract — types
export type {
  PluginContext,
  HookOptions,
  PluginHook,
  PluginChangeHook,
  PluginHookInput,
  PluginChangeHookInput,
  PermissionAction,
  FieldKindFiles,
  RegisteredFieldKind,
  PermissionDeclaration,
  PermissionSlug,
  SiteVaults,
  SvartzPlugin,
  NormalizedSvartzPlugin,
  StageName,
} from "./plugin/types";
export { STAGE_NAMES } from "./plugin/types";
export { getCompilerContributions } from "./plugin/compiler";
export type { BrowserResource, CompilerContributions } from "./plugin/compiler";
export {
  createServer,
  createServerHandle,
  sameSitePath,
  DEV_BINDINGS,
  markdownCopyFor,
  PAGE_ROUTE_SEGMENT,
  SECRET_ENV_NAME_PATTERN,
  SERVER_PLUGIN_ID_PATTERN,
  SERVER_ROUTE_SEGMENT,
} from "./plugin/server";
export type {
  DashboardContribution,
  DashboardPanel,
  DashboardSection,
  DevBindings,
  EnvReference,
  PageContext,
  PageRenderer,
  PageResult,
  PluginPage,
  ServerContext,
  ServerHandleEvent,
  ServerHandleRuntime,
  ServerHandler,
  ServerModule,
  ServerModuleFactory,
  ServerModuleSpec,
  SvartzServer,
  ServerRegistry,
  ServerRoute,
  ServerVaultSettings,
} from "./plugin/server";

// Plugin contract — utilities
export { definePlugin, type PluginFactory } from "./plugin/define-plugin";
export { mergePlugins } from "./plugin/merge";
export {
  normalizePlugin,
  isPluginEnabled,
  sortPluginsForStage,
} from "./plugin/utils";
export {
  HOOK_PARALLEL_DEFAULTS,
  executeHandleChange,
  executeStage,
  runLifecycleHooks,
  runStages,
} from "./plugin/runner";
export type {
  HookExecutionResult,
  RunnerPlugin,
  RunnerResult,
} from "./plugin/runner";
export {
  PluginAggregateError,
  PluginValidationError,
  PluginHookError,
  type PluginError,
} from "./plugin/errors";

// Plugin contract — Effect Schema (internal validation schemas)
export {
  PluginSchema,
  HookInputSchema,
  HookOptionsSchema,
  HookObjectSchema,
  FnSchema,
  validatePluginShape,
  KNOWN_PLUGIN_KEYS,
} from "./plugin/schema";

// Theme contract — types
export type {
  ThemeComponentLoader,
  ThemeLayoutMap,
  ThemeRouteDefinition,
  ThemeComponentRegistry,
  ThemeArtifactRequirements,
  ThemeRenderCapabilities,
  ThemePluginPreset,
  SvartzTheme,
} from "./theme/types";
export { CONTRACT_VERSION, THEME_FEATURE_STAGES } from "./theme/types";
export { decodeRoutePath } from "./route-path";
export type { JsonLdNode, PageStructuredData, SocialImageMetadata, ThemeRequiredFeature } from "./theme/types";
export {
  matchThemeRoute,
  normalizePathname,
  resolveThemeRouteToArtifactKey,
} from "./theme/route-matcher";
export type {
  RuntimeRouteInput,
  RuntimeRouteMatch,
} from "./theme/route-matcher";

// Theme contract — utilities
export { defineTheme, validateTheme, type ThemeFactory } from "./theme/define-theme";
export { materializeTheme } from "./theme/materialize-theme";
export {
  mountBrowserScripts,
  type BrowserScriptContext,
  type BrowserScriptLoader,
  type BrowserScriptModule,
  type ContentView,
} from "./plugin/browser-scripts";
export { ThemeValidationError, type ThemeError } from "./theme/errors";

// Tailwind — schema + types
export {
  TailwindThemeConfigPropertyRecordSchema,
  TailwindThemeConfigSchema,
} from "./tailwind/schema";
export type {
  TailwindThemeConfig,
  DefaultThemeOverrideHints,
} from "./tailwind/types";

// Wrangler — schema + types
export {
  CustomDomainRouteSchema,
  ZoneIdRouteSchema,
  ZoneNameRouteSchema,
  WranglerRouteSchema,
  WranglerAssetsSchema,
  WranglerBuildSchema,
  WranglerLimitsSchema,
  WranglerObservabilitySchema,
  WranglerPlacementSchema,
  WranglerTriggersSchema,
  WranglerConfigFieldsSchema,
  WranglerEnvRecordSchema,
  WranglerConfigSchema,
} from "./wrangler/schema";
export type {
  CustomDomainRoute,
  WranglerAssets,
  WranglerBuild,
  WranglerConfig,
  WranglerConfigFields,
  WranglerEnvRecord,
  WranglerLimits,
  WranglerObservability,
  WranglerPlacement,
  WranglerRoute,
  WranglerTriggers,
  ZoneIdRoute,
  ZoneNameRoute,
} from "./wrangler/types";
