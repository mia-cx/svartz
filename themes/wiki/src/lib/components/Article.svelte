<!--
	The article renderer's body, for a note with a page type, an `infobox` or a
	`hatnote`: the article head with the page actions beside the title, the
	hatnote, then the note with its infobox floated beside it. Narrow columns put
	the infobox first. A page type's own page lists its fields below its body.
-->
<script lang="ts">
	import '../article.css';
	import type { RendererProps } from '@svartz/theme-minimal/runtime';
	import { assetHref, DescText } from '@svartz/ui';
	import { infoboxContent, type Article } from '../wiki.js';
	import ArticleHead from './ArticleHead.svelte';
	import FieldTable from './FieldTable.svelte';
	import Infobox from './Infobox.svelte';

	let { shell, data, entry, summary, actions, content }: RendererProps<Article> = $props();

	const infobox = $derived(infoboxContent(data, entry, (name) => assetHref(shell.vault, entry, name)));
</script>

<div class="article wiki-prose">
	<ArticleHead title={entry.title} site={shell.site.title}>{@render actions()}</ArticleHead>
	{#if data.hatnote}<p class="hatnote"><DescText value={data.hatnote} entries={shell.vault.entries} /></p>{/if}
	{#if infobox}<Infobox {infobox} {entry} vault={shell.vault} />{/if}
	{@render summary()}
	{@render content()}
	{#if data.defines}<FieldTable type={data.defines} vault={shell.vault} />{/if}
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
