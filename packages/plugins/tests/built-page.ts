/** Builds notes as the site does, to read what a test needs from the page itself. */
import { runStages, STAGE_NAMES, type PluginContext, type ProcessedFile, type ResolvedConfig } from "@svartz/core";
import type { Element, ElementContent } from "hast";
import { visit } from "unist-util-visit";
import { createCorePlugins } from "../src/index";
import { renderMarkdownTree } from "../src/internal/render-markdown";

export const toText = (node: ElementContent): string => (node.type === "text" ? node.value : "children" in node ? node.children.map(toText).join("") : "");
export const note = (path: string, content: string): ProcessedFile => ({ path, slug: path.replace(/\.md$/, "").toLowerCase(), extension: ".md", content });

export async function build(files: ProcessedFile[]) {
  const ctx = {
    config: {
      id: "notes", mountPath: "", include: [], exclude: [], publicationMode: "exclusion", linkResolution: "closest",
      theme: { base: "minimal" }, frontmatter: { titleField: "title", aliasesField: "aliases", tagsField: "tags" },
    } as unknown as ResolvedConfig,
    files, artifacts: new Map(), meta: new Map(),
  } as unknown as PluginContext;
  await runStages(createCorePlugins(), ctx, STAGE_NAMES.slice(STAGE_NAMES.indexOf("parseFrontmatter"), STAGE_NAMES.indexOf("transformEmbeds") + 1));
  /** The elements on the built page of `path`, in order. */
  const elements = async (path: string) => {
    const found: Element[] = [];
    visit(await renderMarkdownTree(ctx, ctx.files.find((file) => file.path === path)!.content), "element", (element: Element) => void found.push(element));
    return found;
  };
  return { ctx, elements };
}

export const asset = (path: string): ProcessedFile => ({ path, slug: path, extension: `.${path.split(".").at(-1)}`, content: "", sourcePath: `/vault/${path}` });
