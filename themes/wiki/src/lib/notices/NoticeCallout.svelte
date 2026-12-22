<!--
	`> [!stub]`: a notice on one section. The author's own title and text replace
	the notice's. The pipeline puts the callout's title in a paragraph of its own,
	which runs on into the first line of text here, as the page's notices do.
-->
<script lang="ts">
	import { getContentPage, type ContentComponentProps } from '@svartz/ui';
	import NoticeRow from './NoticeRow.svelte';
	import NoticeText from './NoticeText.svelte';
	import { noticeId, type Notice } from './notices.js';

	let { notice, title = '', text, children }: ContentComponentProps & { notice: Notice } = $props();

	const page = getContentPage();
	/** The pipeline titles a callout with its type's name when the author wrote no title. */
	const untitled = $derived(noticeId(title) === notice.id);
	const bare = $derived(text.trim() === title.trim());
</script>

<NoticeRow {notice}>
	<div class="section-notice" class:untitled>
		{#if untitled}<strong>{notice.title}</strong>{/if}
		{@render children?.()}
		{#if bare}<NoticeText {notice} pageTitle={page()?.title} entries={page()?.vault.entries ?? []} />{/if}
	</div>
</NoticeRow>

<style>
	.section-notice > :global(p:has(> .callout-marker)),
	.section-notice > :global(p:has(> .callout-marker) + p) {
		display: inline;
	}

	.untitled > :global(p:has(> .callout-marker)) {
		display: none;
	}

	.section-notice > :global(*) {
		margin-block: 0;
	}

	.section-notice > :global(* + *) {
		margin-block-start: 0.5em;
	}
</style>
