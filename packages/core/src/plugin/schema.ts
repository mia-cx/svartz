import { Schema, Either } from "effect";
import { STAGE_NAMES } from "./types";
import type { SvartzPlugin } from "./types";
import { PluginValidationError } from "./errors";

/**
 * Effect Schema definitions for SvartzPlugin shape validation.
 * Canonical source of truth for the plugin contract structure.
 * Author-facing types remain plain TS — these schemas are internal.
 */

const FnSchema = Schema.declare(
  (input: unknown): input is (...args: unknown[]) => unknown =>
    typeof input === "function",
).annotations({ identifier: "Function" });

const HookOptionsSchema = Schema.Struct({
  fatal: Schema.optional(Schema.Boolean),
  enforce: Schema.optional(Schema.Literal("pre", "post")),
  parallel: Schema.optional(Schema.Boolean),
});

const HookObjectSchema = Schema.Struct({
  run: FnSchema,
  options: Schema.optional(HookOptionsSchema),
});

const HookInputSchema = Schema.Union(FnSchema, HookObjectSchema);

const ServerModuleSchema = Schema.Struct({
  module: Schema.String.pipe(Schema.minLength(1)),
  options: Schema.optional(Schema.Unknown),
});

const FieldKindFilesSchema = Schema.Struct({
  kind: Schema.String.pipe(Schema.minLength(1)),
  component: Schema.String.pipe(Schema.minLength(1)),
  input: Schema.optional(Schema.String.pipe(Schema.minLength(1))),
});

const PluginSchema = Schema.Struct({
  id: Schema.String.pipe(Schema.minLength(1)),
  contractVersion: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  server: Schema.optional(ServerModuleSchema),
  // Each declaration's shape is `@svartz/auth`'s to check, since it alone reads them.
  permissions: Schema.optional(Schema.Array(Schema.Unknown)),
  fieldKinds: Schema.optional(Schema.Array(FieldKindFilesSchema)),
  forVault: Schema.optional(FnSchema),
  options: Schema.optional(Schema.Unknown),
  reads: Schema.optional(Schema.Array(Schema.String)),
  buildStart: Schema.optional(HookInputSchema),
  configResolved: Schema.optional(HookInputSchema),
  buildEnd: Schema.optional(HookInputSchema),
  handleChange: Schema.optional(HookInputSchema),
  discoverFiles: Schema.optional(HookInputSchema),
  parseFrontmatter: Schema.optional(HookInputSchema),
  filterUnpublished: Schema.optional(HookInputSchema),
  allocateRoutes: Schema.optional(HookInputSchema),
  resolveLinks: Schema.optional(HookInputSchema),
  transformOfm: Schema.optional(HookInputSchema),
  transformGfm: Schema.optional(HookInputSchema),
  transformToc: Schema.optional(HookInputSchema),
  transformDescription: Schema.optional(HookInputSchema),
  transformSyntax: Schema.optional(HookInputSchema),
  transformLatex: Schema.optional(HookInputSchema),
  transformEmbeds: Schema.optional(HookInputSchema),
  indexContent: Schema.optional(HookInputSchema),
  emitArtifacts: Schema.optional(HookInputSchema),
});

const KNOWN_KEYS = new Set<string>([
  "id",
  "contractVersion",
  "disabled",
  "server",
  "permissions",
  "fieldKinds",
  "forVault",
  "options",
  "reads",
  ...STAGE_NAMES,
  "handleChange",
]);

/**
 * Validate a plugin against the Effect Schema.
 * On failure, inspects the raw input to throw PluginValidationError
 * with message parity to the legacy manual validation path.
 */
function validatePluginShape(
  input: unknown,
): asserts input is SvartzPlugin {
  const result = Either.getOrUndefined(
    Schema.decodeUnknownEither(PluginSchema)(input),
  );

  if (result !== undefined) return;

  const raw = input as Record<string, unknown> | null;

  if (!raw || !raw.id || typeof raw.id !== "string") {
    throw new PluginValidationError({
      pluginId: String(
        (raw as Record<string, unknown> | null)?.id ?? "<missing>",
      ),
      message: "Plugin id must be a non-empty string",
    });
  }

  const pluginId = raw.id as string;
  const allHookKeys = [...STAGE_NAMES, "handleChange"] as const;

  for (const key of allHookKeys) {
    const hook = raw[key];
    if (hook == null) continue;

    if (
      typeof hook !== "function" &&
      !(
        typeof hook === "object" &&
        typeof (hook as Record<string, unknown>).run === "function"
      )
    ) {
      throw new PluginValidationError({
        pluginId,
        message: `Hook "${key}" must be a function or { run, options? }`,
      });
    }

    if (typeof hook === "object" && hook !== null) {
      const opts = (hook as Record<string, unknown>).options as
        | Record<string, unknown>
        | undefined;
      if (opts) {
        if (
          opts.enforce !== undefined &&
          opts.enforce !== "pre" &&
          opts.enforce !== "post"
        ) {
          throw new PluginValidationError({
            pluginId,
            message: `Hook "${key}" has invalid enforce value "${String(opts.enforce)}"; expected "pre", "post", or undefined`,
          });
        }
        if (
          opts.parallel !== undefined &&
          typeof opts.parallel !== "boolean"
        ) {
          throw new PluginValidationError({
            pluginId,
            message: `Hook "${key}" has invalid parallel value; expected boolean`,
          });
        }
      }
    }
  }

  if (raw.server !== undefined && Either.isLeft(Schema.decodeUnknownEither(ServerModuleSchema)(raw.server))) {
    throw new PluginValidationError({
      pluginId,
      message: `"server" must be { module: string, options? }`,
    });
  }

  if (raw.fieldKinds !== undefined && Either.isLeft(Schema.decodeUnknownEither(Schema.Array(FieldKindFilesSchema))(raw.fieldKinds))) {
    throw new PluginValidationError({
      pluginId,
      message: `"fieldKinds" must list { kind: string, component: string, input?: string }, the paths of each kind's files`,
    });
  }

  throw new PluginValidationError({
    pluginId,
    message: "Plugin validation failed",
  });
}

/**
 * Scan a plugin for unknown keys and emit console.warn for each.
 */
function warnUnknownPluginKeys(
  plugin: Record<string, unknown>,
  pluginId: string,
): void {
  for (const key of Object.keys(plugin)) {
    if (!KNOWN_KEYS.has(key)) {
      console.warn(
        `[svartz:plugin] plugin "${pluginId}" has unknown key "${key}"`,
      );
    }
  }
}

export {
  PluginSchema,
  HookInputSchema,
  HookOptionsSchema,
  HookObjectSchema,
  FnSchema,
  validatePluginShape,
  warnUnknownPluginKeys,
  KNOWN_KEYS as KNOWN_PLUGIN_KEYS,
};
