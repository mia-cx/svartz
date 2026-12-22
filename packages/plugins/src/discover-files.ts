/**
 * core:discover-files — traverse vault directory, read file contents, assign slugs.
 *
 * Postcondition: every ProcessedFile in ctx.files has a required `slug: string`
 * (vault-relative, extensionless, case-normalized via fileToSlug). A page that is nested too deeply to build keeps
 * only its properties, and `core:filter-unpublished` leaves it out.
 */

import { readdir, readFile, lstat, realpath, stat } from "node:fs/promises";
import { join, extname, relative } from "node:path";
import { definePlugin } from "@svartz/core";
import { fileToSlug } from "./internal/slug";
import { shouldIgnore } from "./internal/ignore";
import { fileNestsTooDeeply, propertiesOnly, TOO_DEEP } from "./internal/nesting";
import { readGitDates } from "./internal/git-dates";

const MAX_SYMLINK_DEPTH = 4;
const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx", ".svx"]);

function isMarkdownFile(path: string): boolean {
  return MARKDOWN_EXTENSIONS.has(extname(path).toLowerCase());
}

export const discoverFiles = definePlugin(() => ({
  id: "core:discover-files",

  discoverFiles: {
    async run(ctx) {
      const vaultPath = ctx.config.path;

      const visitedInodes = new Set<number>();
      const filePaths: string[] = [];

      const walk = async (dir: string, symlinkDepth: number): Promise<void> => {
        const entries = await readdir(dir, { withFileTypes: true });

        for (const entry of entries) {
          if (shouldIgnore(entry.name)) continue;

          const fullPath = join(dir, entry.name);
          const entryLstat = await lstat(fullPath);

          if (entryLstat.isSymbolicLink()) {
            if (symlinkDepth >= MAX_SYMLINK_DEPTH) continue;

            const resolved = await realpath(fullPath);
            const resolvedStat = await stat(resolved);

            if (visitedInodes.has(resolvedStat.ino)) continue;
            visitedInodes.add(resolvedStat.ino);

            if (resolvedStat.isDirectory()) {
              await walk(resolved, symlinkDepth + 1);
              continue;
            }

            if (resolvedStat.isFile()) {
              const relPath = relative(vaultPath, fullPath);
              filePaths.push(relPath);
            }
            continue;
          }

          if (entry.isDirectory()) {
            const dirStat = await stat(fullPath);
            visitedInodes.add(dirStat.ino);
            await walk(fullPath, symlinkDepth);
            continue;
          }

          if (entry.isFile()) {
            const relPath = relative(vaultPath, fullPath);
            filePaths.push(relPath);
          }
        }
      };

      await walk(vaultPath, 0);
      filePaths.sort((a, b) => a.localeCompare(b));
      const gitDates = ctx.config.discovery?.dateSources.includes("git")
        ? await readGitDates(vaultPath) : new Map();

      // One of these keeps only its properties, which say whether it is published, so that no step reads the rest.
      const tooDeep = new Set<string>();
      ctx.meta.set(TOO_DEEP, tooDeep);
      ctx.files = await Promise.all(
        filePaths.map(async (relPath) => {
          const fullPath = join(vaultPath, relPath);
          const fileStat = await stat(fullPath);
          const extension = extname(relPath).toLowerCase();
          let content = isMarkdownFile(relPath)
            ? await readFile(fullPath, "utf-8")
            : "";
          if (extension !== ".svx" && fileNestsTooDeeply(content)) {
            tooDeep.add(relPath);
            content = propertiesOnly(content);
          }
          return {
            path: relPath,
            slug: fileToSlug(relPath),
            sourcePath: fullPath,
            extension,
            content,
            createdAt: fileStat.birthtime,
            modifiedAt: fileStat.mtime,
            gitCreatedAt: gitDates.get(relPath)?.createdAt,
            gitModifiedAt: gitDates.get(relPath)?.modifiedAt,
          };
        }),
      );
    },
    options: { fatal: true },
  },
}));

export const DISCOVER_FILES_ID = "core:discover-files" as const;
