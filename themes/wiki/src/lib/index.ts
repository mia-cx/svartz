import { defineTheme } from '@svartz/core';
import { composeThemes, type ThemeBuildExtension } from '@svartz/theme-minimal';
import { wikiIdentity, type WikiThemeConfig } from './manifest.js';
import { pageTypes } from './page-types/plugin.js';

/** The wiki's Node-safe extension, whose build plugin checks typed pages and links them up. */
export const extensions: readonly ThemeBuildExtension[] = [{ ...wikiIdentity, plugins: [pageTypes()] }];

export type { WikiThemeConfig } from './manifest.js';
export type { Infobox, InfoboxSection } from './wiki.js';

/** Node-safe manifest used by the build pipeline. */
export default defineTheme((config?: WikiThemeConfig) => composeThemes(extensions, config));
