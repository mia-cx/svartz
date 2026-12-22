<!-- The notices a page carries, above its article. -->
<script lang="ts">
	import type { IndexEntry } from '@svartz/core';
	import NoticeRow from './NoticeRow.svelte';
	import NoticeText from './NoticeText.svelte';
	import type { Notice } from './notices.js';

	let { notices, pageTitle, entries }: { notices: readonly Notice[]; pageTitle?: string; entries: readonly IndexEntry[] } = $props();
</script>

<div class="wiki-notices">
	{#each notices as notice (notice.id)}
		<NoticeRow {notice}><strong>{notice.title}</strong> <NoticeText {notice} {pageTitle} {entries} /></NoticeRow>
	{/each}
</div>

<style>
	.wiki-notices {
		display: grid;
		gap: var(--sv-space-1);
		margin-block-end: var(--sv-space-4);
	}

	.wiki-notices > :global(.wiki-notice) {
		margin-block: 0;
	}
</style>
