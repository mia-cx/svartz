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

/** Says where a note goes wrong, and never what: the parsers' errors quote the line, and build logs may be public. */
function readFrontmatter({ path, content }: ProcessedFile) {
  try {
    return extractFrontmatter(content);
  } catch (error) {
    // YAML's error counts lines from 0, TOML's from 1, both below the opening fence.
    const { mark, line = mark && mark.line + 1 } = error as { readonly mark?: { readonly line: number }; readonly line?: number };
    throw new Error(`Invalid frontmatter in ${path}${line === undefined ? "" : `, near line ${line + 1}`}`);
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
