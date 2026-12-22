<!--
	The article renderer's body, for a note with a page type, an `infobox`, a
	`hatnote`, `notices` or `navboxes`: the article head with the page actions
	beside the title, the hatnote, the notices, then the note with its infobox
	floated beside it. Narrow columns put the infobox first. A page type's own page
	lists its fields below its body, and a notice's own page the pages that carry
	it. The lists that fill themselves come last.
-->
<script lang="ts">
	import '../article.css';
	import type { RendererProps } from '@svartz/theme-minimal/runtime';
	import { assetHref, DescText } from '@svartz/ui';
	import { articleLists, infoboxContent, type Article } from '../wiki.js';
	import ArticleHead from './ArticleHead.svelte';
	import FieldTable from './FieldTable.svelte';
	import Infobox from './Infobox.svelte';
	import NoticeList from '../notices/NoticeList.svelte';
	import Notices from '../notices/Notices.svelte';
	import PageLists from './PageLists.svelte';

	let { shell, data, entry, summary, actions, content }: RendererProps<Article> = $props();

	const infobox = $derived(infoboxContent(data, entry, (name) => assetHref(shell.vault, entry, name)));
	/** With only notices or lists of its own, it reads as the plain note it was, which shows no description. */
	const plain = $derived(!data.fields && !data.infobox && !data.hatnote && !data.defines);
	/** The build makes a description from the first paragraph, which follows anyway. Only a written one is among the properties. */
	const hasWrittenSummary = $derived(entry.description !== undefined && Object.values(entry.properties).includes(entry.description));
	const lists = $derived(articleLists(entry, shell.vault, shell.themeConfig));
</script>

<div class="article wiki-prose">
	<ArticleHead title={entry.title} site={shell.site.title}>{@render actions()}</ArticleHead>
	{#if data.hatnote}<p class="hatnote"><DescText value={data.hatnote} entries={shell.vault.entries} /></p>{/if}
	{#if data.notices?.length}<Notices notices={data.notices} pageTitle={entry.title} entries={shell.vault.entries} />{/if}
	{#if infobox}<Infobox {infobox} {entry} vault={shell.vault} />{/if}
	{#if !plain && hasWrittenSummary}{@render summary()}{/if}
	{@render content()}
	{#if data.defines}<FieldTable type={data.defines} vault={shell.vault} />{/if}
	{#if data.definesNotice}<NoticeList notice={data.definesNotice} vault={shell.vault} />{/if}
	{#if lists.length > 0}<PageLists {lists} current={entry.href} />{/if}
</div>

<style>
	.article {
		container: wiki-article / inline-size;
	}

	.hatnote {
		margin: 0 0 var(--sv-space-4);
		padding-inline-start: var(--sv-space-5);
		color: var(--sv-text);
		font-style: italic;
	}
</style>
