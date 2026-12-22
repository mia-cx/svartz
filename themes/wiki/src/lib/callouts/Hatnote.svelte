<!-- `> [!main] [[Page]]` and `> [!see] [[A]], [[B]]`: a line under a heading that points to other pages, styled as the article's own hatnote. -->
<script lang="ts">
	import type { ContentComponentProps } from '@svartz/ui';
	import { isUntitled } from './callouts.js';

	const LABELS: Record<string, string> = { main: 'Main article:', see: 'See also:' };

	let { calloutType = 'see', title, children }: ContentComponentProps = $props();
</script>

<div class="wiki-hatnote" class:untitled={isUntitled(calloutType, title)} role="note">
	{LABELS[calloutType]}
	{@render children?.()}
</div>

<style>
	/* Matches `.hatnote` in Article.svelte. */
	.wiki-hatnote {
		margin: 0 0 var(--sv-space-4);
		padding-inline-start: var(--sv-space-5);
		color: var(--sv-text);
		font-style: italic;
	}

	/* The links run on from the label, whether they are the callout's title or its body. */
	.wiki-hatnote > :global(p) {
		display: inline;
	}

	.wiki-hatnote > :global(p > .callout-marker + strong) {
		color: inherit;
		font-weight: inherit;
	}

	/* A link means the author wrote this title, even to a page named "Main". */
	.untitled > :global(p > .callout-marker + strong:not(:has(*))) {
		display: none;
	}
</style>
