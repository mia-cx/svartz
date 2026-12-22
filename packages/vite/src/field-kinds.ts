import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { FieldKindFiles, NormalizedSvartzPlugin, RegisteredFieldKind } from "@svartz/core";
import { normalizePath, runnerImport } from "vite";

/** A plugin's field kind, its files as absolute paths. */
export interface FieldKindSource extends FieldKindFiles {
  readonly plugin: string;
}

/** The field kinds the vault's plugins register, in plugin order. */
export function fieldKindSources(plugins: readonly NormalizedSvartzPlugin[]): FieldKindSource[] {
  return plugins.flatMap(({ id: plugin, fieldKinds = [] }) => fieldKinds.map((files) => {
    const absolute = (part: keyof FieldKindFiles, given: string) => {
      const file = given.startsWith("file:") ? fileURLToPath(given) : given;
      if (isAbsolute(file)) return file;
      throw new Error(`Plugin "${plugin}" has a field kind whose ${part} is "${file}"; use an absolute path or a file: URL, such as new URL("${file}", import.meta.url).href.`);
    };
    return {
      plugin,
      kind: absolute("kind", files.kind),
      component: absolute("component", files.component),
      ...(files.input === undefined ? {} : { input: absolute("input", files.input) }),
    };
  }));
}

/** The kinds themselves, for the build, and every local file they were loaded from, their own imports included. */
export interface LoadedFieldKinds {
  readonly kinds: readonly RegisteredFieldKind[];
  readonly files: readonly string[];
}

/**
 * Loads each kind afresh, through Vite: a site's own plugin may write it in TypeScript, and Vite also says which local
 * files it imports. Only the kind is loaded, since Node can't import a Svelte component. The theme checks what loaded.
 */
export async function loadFieldKinds(sources: readonly FieldKindSource[], root: string): Promise<LoadedFieldKinds> {
  const loaded = await Promise.all(sources.map(async ({ plugin, kind }) => {
    try {
      const { module, dependencies } = await runnerImport<{ readonly default?: unknown }>(kind, { root, logLevel: "error" });
      return { plugin, kind: module.default, files: [normalizePath(kind), ...dependencies] };
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      const commonJs = /\b(?:module|exports|require) is not defined/.test(reason)
        ? ". It looks like CommonJS, but a field kind is an ES module: use `import` and `export default`"
        : "";
      throw new Error(`Plugin "${plugin}" has a field kind that can't load from ${kind}: ${reason}${commonJs}`, { cause });
    }
  }));
  return { kinds: loaded.map(({ plugin, kind }) => ({ plugin, kind })), files: [...new Set(loaded.flatMap(({ files }) => files))] };
}

/** Source lines that import each kind with its component, as `fieldKinds`. Its input waits for an editor to ask. */
export function fieldKindsSource(sources: readonly FieldKindSource[]): string {
  return [
    ...sources.flatMap(({ kind, component }, index) => [
      `import fieldKind${index} from ${JSON.stringify(kind)};`,
      `import FieldComponent${index} from ${JSON.stringify(component)};`,
    ]),
    `const fieldKinds = [${sources.map(({ plugin, input }, index) =>
      `{ plugin: ${JSON.stringify(plugin)}, kind: fieldKind${index}, component: FieldComponent${index}${input === undefined ? "" : `, input: () => import(${JSON.stringify(input)})`} }`).join(", ")}];`,
  ].join("\n");
}
