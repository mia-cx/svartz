/**
 * core:parse-frontmatter — extract frontmatter and raw links from each file.
 *
 * Postcondition: markdown files have `rawLinks` populated.
 * Malformed frontmatter stops the build so a private note cannot publish after
 * losing its privacy flag.
 */

import { definePlugin, type ProcessedFile } from "@svartz/core";
import { extname } from "node:path";
import { extractFrontmatter, extractRawLinks } from "./internal/parse";

function readFrontmatter({ path, content }: ProcessedFile) {
  try {
    return extractFrontmatter(content);
  } catch (cause) {
    throw new Error(`Invalid frontmatter in ${path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

export const parseFrontmatter = definePlugin(() => ({
  id: "core:parse-frontmatter",

  parseFrontmatter: {
    run(ctx) {
      const sourceBodies = new Map<string, string>();

      for (const file of ctx.files) {
        const extension = file.extension ?? extname(file.path).toLowerCase();
        if (![".md", ".mdx", ".svx"].includes(extension)) continue;

        const { frontmatter, bodyMarkdown } = readFrontmatter(file);
        file.frontmatter = frontmatter;
        file.content = bodyMarkdown;
        file.rawLinks = extractRawLinks(bodyMarkdown);
        sourceBodies.set(file.path, bodyMarkdown);
      }

      ctx.meta.set("sourceBodies", sourceBodies);
    },
    options: { fatal: true },
  },
}));

export const PARSE_FRONTMATTER_ID = "core:parse-frontmatter" as const;
