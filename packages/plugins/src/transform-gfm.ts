/**
 * core:transform-gfm — register GitHub Flavored Markdown compilation.
 *
 * GFM is an mdsvex/remark concern rather than a safe text rewrite. This stage
 * contributes remark-gfm, with bare URLs that end at full-width punctuation, to
 * the compiler options consumed by emit-artifacts.
 */

import { definePlugin, getCompilerContributions } from "@svartz/core";
import type { Options as GfmOptions } from "remark-gfm";
import remarkGfm from "./internal/gfm";

/** Register GFM parsing only while this plugin is active. */
export const transformGfm = (options: (GfmOptions & { disabled?: boolean }) = {}) => {
  const { disabled, ...gfmOptions } = options;
  return definePlugin(() => ({
    id: "core:transform-gfm",
    options: gfmOptions,

    transformGfm: {
      run(ctx) {
        getCompilerContributions(ctx).remarkPlugins.push(Object.keys(gfmOptions).length ? [remarkGfm, gfmOptions] : remarkGfm);
      },
      options: { fatal: true },
    },
  }))({ disabled });
};

export const TRANSFORM_GFM_ID = "core:transform-gfm" as const;
