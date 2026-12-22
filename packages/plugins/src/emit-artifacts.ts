/**
 * core:emit-artifacts — write build artifacts to disk.
 *
 * Compiles note pages to `.svelte` modules and emits the eager runtime index
 * module consumed by the Vite runtime bridge.
 *
 * Precondition: ctx.index is populated by core:index.
 */

import { compile } from "mdsvex";
import { Effect } from "effect";
import MiniSearch from "minisearch";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { definePlugin, getCompilerContributions, SEARCH_INDEX_OPTIONS, type Artifact, type Index, type PluginContext, type ProcessedFile } from "@svartz/core";
import { renderMarkdownTree } from "./internal/render-markdown";
import { compileContent } from "./internal/compile-content";
import { rehypeHeadingIds } from "./internal/heading-ids";

type MdsvexOptions = NonNullable<Parameters<typeof compile>[1]>;

const BASE_REHYPE_PLUGINS = [
  rehypeHeadingIds,
  [
    rehypeAutolinkHeadings,
    {
      behavior: "append",
      properties: {
        ariaHidden: true,
        tabIndex: -1,
        className: ["heading-anchor"],
      },
    },
  ] as unknown,
] as MdsvexOptions["rehypePlugins"];

/**
 * The vault attachments the site publishes, each at `<mount>/<path>`: the files public notes reference, as
 * `core:filter-unpublished` settles them. Attachments only protected notes reference stay in their encrypted payload.
 */
export function publishedAttachments(ctx: PluginContext): ProcessedFile[] {
  const publicPaths = ctx.meta.get("svartz:publicAssetPaths") as ReadonlySet<string> | undefined;
  return ctx.files.filter((file) =>
    (!file.extension || ![".md", ".mdx", ".svx"].includes(file.extension)) &&
    file.sourcePath &&
    (!publicPaths || publicPaths.has(file.path)));
}

/**
 * File names of published attachments that another attachment in the vault shares. The build resolves those by path
 * only, so a resolver that sees only {@link publishedAttachments} needs them to resolve the same; their names are
 * already public, and the other files' paths stay in the build.
 */
export function sharedAttachmentNames(ctx: PluginContext): string[] {
  const counts = new Map<string, number>();
  for (const file of ctx.files) {
    if (file.extension && [".md", ".mdx", ".svx"].includes(file.extension)) continue;
    const name = basename(file.path).toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const published = new Set(publishedAttachments(ctx).map((file) => basename(file.path).toLowerCase()));
  return [...published].filter((name) => counts.get(name)! > 1);
}

function getArtifactsRoot(outDir: string): string {
  return resolve(outDir, "..", "artifacts");
}

function serializeValue(value: unknown): string {
  if (value instanceof Date) {
    return `new Date(${JSON.stringify(value.toISOString())})`;
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => serializeValue(entry)).join(", ")}]`;
  }

  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, entry]) => `${JSON.stringify(key)}: ${serializeValue(entry)}`,
    );
    return `{ ${entries.join(", ")} }`;
  }

  return JSON.stringify(value);
}

async function compileNoteComponent(
  ctx: PluginContext,
  file: ProcessedFile,
  remarkPlugins: MdsvexOptions["remarkPlugins"],
  rehypePlugins: MdsvexOptions["rehypePlugins"],
): Promise<string> {
  const header = [
    "<script module lang=\"ts\">",
    `export const svartz = ${serializeValue({
      slug: file.slug,
      path: file.path,
      frontmatter: file.frontmatter ?? {},
    })};`,
    "</script>",
  ].join("\n");

  if (file.extension !== ".svx") {
    const markup = compileContent(await renderMarkdownTree(ctx, file.content));
    return `${header}\n\n<script lang="ts">\nimport type { ContentComponents } from "@svartz/ui/runtime";\nlet { contentComponents }: { contentComponents: ContentComponents } = $props();\n</script>\n\n${markup}`;
  }

  const transformed = getCompilerContributions(ctx).svxSourceTransforms.reduce(
    (source, transform) => transform(source), file.content,
  );
  const source = `${header}\n\n${transformed}`;

  const result = await compile(source, {
    extension: ".svx",
    highlight: false,
    remarkPlugins,
    rehypePlugins,
  });
  return result?.code ?? source;
}

/** Compile a protected note in memory for the separate encrypted bundle. */
export async function compileProtectedNoteSource(ctx: PluginContext, file: ProcessedFile): Promise<string> {
  if (!file.protection) throw new Error(`Note "${file.path}" is not protected`);
  const compiler = getCompilerContributions(ctx);
  return compileNoteComponent(
    ctx,
    file,
    compiler.remarkPlugins as MdsvexOptions["remarkPlugins"],
    [...(BASE_REHYPE_PLUGINS ?? []), ...compiler.rehypePlugins] as MdsvexOptions["rehypePlugins"],
  );
}

function buildSearchModuleSource(index: Index): string {
  const searchDocuments = Array.isArray(index.search) ? index.search : [];
  const miniSearch = new MiniSearch(SEARCH_INDEX_OPTIONS);

  miniSearch.addAll(searchDocuments);

  return [
    `export const searchDocuments = ${serializeValue(searchDocuments)};`,
    `export const searchIndex = ${JSON.stringify(miniSearch.toJSON())};`,
  ].join("\n");
}

function buildIndexModuleSource(index: Index): string {
  return [
    `export const index = ${serializeValue(index)};`,
    "export const graph = index.graph;",
    "export const backlinks = index.backlinks;",
    "export const search = index.search;",
    "export const tags = index.tags;",
    "export const folders = index.folders;",
    "export const routes = index.routes;",
    "export const assets = index.assets;",
  ].join("\n");
}

export const emitArtifacts = definePlugin(() => ({
  id: "core:emit-artifacts",

  emitArtifacts: {
    async run(ctx) {
      if (!ctx.index) return;

      const artifactsRoot = getArtifactsRoot(ctx.config.outDir);
      const compiler = getCompilerContributions(ctx);
      const remarkPlugins = compiler.remarkPlugins as MdsvexOptions["remarkPlugins"];
      const rehypePlugins = [
        ...(BASE_REHYPE_PLUGINS ?? []),
        ...compiler.rehypePlugins,
      ] as MdsvexOptions["rehypePlugins"];
      const noteFiles = ctx.files.filter((file) =>
        file.extension && [".md", ".mdx", ".svx"].includes(file.extension),
      );
      const pageArtifacts = await Promise.all(
        noteFiles.map(async (file) => {
          const key = `pages/${file.slug}.svelte`;
          const path = join(artifactsRoot, key);
          // The public Vite graph may import this page. Protected source is compiled separately.
          let contents: string;
          if (file.protection) {
            const token = (ctx.meta.get("svartz:protectedGroupTokens") as ReadonlyMap<string, string> | undefined)
              ?.get(file.protection.group);
            if (!token) throw new Error(`Protected note "${file.path}" has no encrypted group token`);
            const payloadPath = `${ctx.config.mountPath ?? ""}/__svartz/protected/${token}.json`;
            const payloadId = `vault:${ctx.config.id}:group:${token}`;
            contents = `<script module>export const svartzProtected = ${JSON.stringify({ slug: file.slug, payloadId, payloadPath })};</script>\n<div data-svartz-protected-note></div>`;
          } else {
            contents = await compileNoteComponent(ctx, file, remarkPlugins, rehypePlugins);
          }

          const artifact: Artifact = {
            key,
            path,
            type: "svelte",
            pluginId: "core:emit-artifacts",
            noteSlug: file.slug,
            contents,
          };

          return artifact;
        }),
      );
      const assetArtifacts = await Promise.all(
        publishedAttachments(ctx)
          .map(async (file) => {
            const key = `assets/${file.path}`;
            const path = join(artifactsRoot, key);
            const contents = await readFile(file.sourcePath!);

            const artifact: Artifact = {
              key,
              path,
              type: "asset",
              pluginId: "core:emit-artifacts",
              contents,
            };

            return artifact;
          }),
      );

      for (const artifact of pageArtifacts) {
        ctx.artifacts.set(artifact.key, artifact);
      }
      for (const artifact of assetArtifacts) {
        ctx.artifacts.set(artifact.key, artifact);
      }

      const indexKey = "index.ts";
      ctx.artifacts.set(indexKey, {
        key: indexKey,
        path: join(artifactsRoot, indexKey),
        type: "ts",
        pluginId: "core:emit-artifacts",
        contents: buildIndexModuleSource(ctx.index),
      });
      ctx.artifacts.set("search.ts", {
        key: "search.ts",
        path: join(artifactsRoot, "search.ts"),
        type: "ts",
        pluginId: "core:emit-artifacts",
        contents: buildSearchModuleSource(ctx.index),
      });

      await rm(artifactsRoot, { recursive: true, force: true });

      const sortedArtifacts = [...ctx.artifacts.values()].sort((left, right) =>
        left.key.localeCompare(right.key),
      );

      await Effect.runPromise(
        Effect.forEach(
          sortedArtifacts,
          (artifact) =>
            Effect.promise(async () => {
              await mkdir(dirname(artifact.path), { recursive: true });
              await writeFile(artifact.path, artifact.contents);
            }),
          { concurrency: "unbounded" },
        ),
      );
    },
    options: { fatal: true, enforce: "post" },
  },
}));

export const EMIT_ARTIFACTS_ID = "core:emit-artifacts" as const;
