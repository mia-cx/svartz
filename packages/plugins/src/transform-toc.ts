/**
 * core:transform-toc — Table of Contents extraction.
 *
 * Extracts heading structure from source notes only. Embedded content does not
 * contribute headings to the parent note's TOC.
 */

import { definePlugin } from "@svartz/core";
import { embedStandIn, isNote, targetFinder } from "./internal/embeds";
import { extractHeadings } from "./internal/parse";

export const transformToc = definePlugin(() => ({
  id: "core:transform-toc",

  transformToc: {
    run(ctx) {
      const find = targetFinder(ctx);
      for (const file of ctx.files) {
        if (!isNote(file)) continue;

        file.toc = extractHeadings(file.content, (inner) => embedStandIn(find.embed(inner, file)));
      }
    },
    options: { fatal: true },
  },
}));

export const TRANSFORM_TOC_ID = "core:transform-toc" as const;
