import { defineTheme } from '@svartz/core';
import type { Component } from 'svelte';
import { composeThemes, definePageRenderer, type ThemeExtension } from '@svartz/theme-minimal/runtime';
import Callout from './callouts/Callout.svelte';
import Image from './callouts/Image.svelte';
import Article from './components/Article.svelte';
import { wikiIdentity, type WikiThemeConfig } from './manifest.js';
import { noticeRoutes } from './notices/notices.js';
import AllPagesPage from './pages/AllPagesPage.svelte';
import CategoryIndexPage from './pages/CategoryIndexPage.svelte';
import CategoryPage from './pages/CategoryPage.svelte';
import FolderPage from './pages/FolderPage.svelte';
import MainPage from './pages/MainPage.svelte';
import NoticePage from './pages/NoticePage.svelte';
import RecentChangesPage from './pages/RecentChangesPage.svelte';
import ArticleFoot from './shell/ArticleFoot.svelte';
import PageHead from './shell/PageHead.svelte';
import Rail from './shell/Rail.svelte';
import WikiFrame from './shell/WikiFrame.svelte';
import WikiHeader from './shell/WikiHeader.svelte';
import { ARTICLE_RENDERER, pageRole, readArticle } from './wiki.js';

/** A note with a page type, an `infobox`, a `hatnote`, `notices` or `navboxes` renders as a wiki article, in any composed site. */
const infobox = definePageRenderer({
	id: ARTICLE_RENDERER,
	detect: (properties, entry, site) => readArticle(properties, pageRole({ path: entry.path, properties }, site)),
	body: Article
});

/** The wiki on theme-minimal's shell: its header, rail, article head and foot, article renderer, and list pages. */
export const extensions: readonly ThemeExtension[] = [
	{
		...wikiIdentity,
		frame: WikiFrame,
		regions: { header: WikiHeader, navigation: Rail, pageHead: PageHead, pageFoot: ArticleFoot },
		renderers: [infobox],
		pages: {
			home: MainPage,
			tags: CategoryIndexPage,
			tag: CategoryPage,
			feed: RecentChangesPage,
			folders: AllPagesPage,
			folder: FolderPage
		},
		routes: noticeRoutes({ default: NoticePage }),
		// Only an editor asks, so readers never load it.
		pageForms: async (site) => (await import('./page-forms.svelte.js')).pageForms(site),
		components: { callout: Callout as Component, image: Image as Component },
		// The rail's contents and the article foot's "What links here" stand in for these.
		chrome: { breadcrumbs: false, graph: false, backlinks: false, dates: false, readerMode: false, pageNav: false }
	}
];

/** Vite-bundled runtime manifest. */
const theme = defineTheme((config?: WikiThemeConfig) => composeThemes(extensions, config));

export { theme };
export default theme;
