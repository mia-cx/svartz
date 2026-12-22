import { defineTheme } from '@svartz/core';
import { composeThemes, type ThemeBuildExtension } from '@svartz/theme-minimal';
import { wikiIdentity, type WikiThemeConfig } from './manifest.js';
import { noticeRoutes } from './notices/notices.js';
import { noticeLists } from './notices/plugin.js';
import { pageTypes } from './page-types/plugin.js';

/** The wiki's Node-safe extension, whose build plugins check typed pages and notices, and list the pages that carry one. */
export const extensions: readonly ThemeBuildExtension[] = [
	{ ...wikiIdentity, plugins: [pageTypes(), noticeLists()], routes: noticeRoutes(() => import('./pages/NoticePage.svelte')) }
];

export type { WikiThemeConfig } from './manifest.js';
export type { Infobox, InfoboxSection } from './wiki.js';

/** Node-safe manifest used by the build pipeline. */
export default defineTheme((config?: WikiThemeConfig) => composeThemes(extensions, config));
