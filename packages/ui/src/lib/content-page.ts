import type { VaultView } from '@svartz/core';
import { getContext, setContext } from 'svelte';

const key = Symbol('svartz.content-page');

/** The site and page a content component is on, for one that shows more than its own Markdown, as a wiki's notices do. */
export interface ContentPage {
	readonly vault: VaultView;
	/** The page's title, in an embed the embedded note's; absent on a page that isn't a published note. */
	readonly title?: string;
	/** The title of the note at `slug`, a hidden one's too once its group is unlocked. */
	readonly titleOf: (slug: string) => string | undefined;
}

type ReadPage = () => ContentPage | undefined;

/** Called by a Svartz runtime page for every content component on it, and by an embed for those inside it. */
export function setContentPage(read: ReadPage): void {
	setContext(key, read);
}

/** Reads the page this content component is on; `undefined` outside a Svartz page. Call it during component init. */
export const getContentPage = (): ReadPage => getContext<ReadPage | undefined>(key) ?? (() => undefined);

/** The context for content mounted on its own, such as an editor's preview, on the page `read` answers. */
export const contentPageContext = (read: ReadPage) => new Map<unknown, unknown>([[key, read]]);
