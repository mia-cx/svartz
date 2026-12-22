<!--
	`> [!timeline]` over a list: each item is a dot on a line, its date above its
	text. The pipeline marks up the ISO date an item starts with; an item without
	one keeps its place, and anything that isn't a list renders as written.
-->
<script lang="ts">
	import type { ContentComponentProps } from '@svartz/ui';
	import { isUntitled } from './callouts.js';

	let { calloutType = 'timeline', title, children }: ContentComponentProps = $props();
</script>

<div class="wiki-timeline" class:untitled={isUntitled(calloutType, title)}>{@render children?.()}</div>

<style>
	.wiki-timeline {
		--dot: 0.6rem;
		margin-block: 0 1.2em;
	}

	.untitled > :global(p:has(> .callout-marker)) {
		display: none;
	}

	.wiki-timeline > :global(:is(ul, ol)) {
		margin-block: 0;
		padding: 0;
		list-style: none;
	}

	.wiki-timeline > :global(:is(ul, ol) > li) {
		position: relative;
		margin: 0;
		padding: 0 0 var(--sv-space-4) calc(var(--dot) + var(--sv-space-4));
	}

	.wiki-timeline > :global(:is(ul, ol) > li:last-child) {
		padding-block-end: 0;
	}

	/* The dot sits on the first line's middle, and the line runs from it to the next item's dot. */
	.wiki-timeline > :global(:is(ul, ol) > li)::before,
	.wiki-timeline > :global(:is(ul, ol) > li:not(:last-child))::after {
		content: '';
		position: absolute;
		inset-inline-start: 0;
		inset-block-start: calc((1lh - var(--dot)) / 2);
	}

	.wiki-timeline > :global(:is(ul, ol) > li)::before {
		box-sizing: border-box;
		inline-size: var(--dot);
		block-size: var(--dot);
		border: 2px solid var(--sv-muted);
		border-radius: 50%;
	}

	.wiki-timeline > :global(:is(ul, ol) > li:not(:last-child))::after {
		inset-block: calc((1lh + var(--dot)) / 2) calc((var(--dot) - 1lh) / 2);
		inset-inline-start: calc((var(--dot) - var(--sv-rule-width)) / 2);
		inline-size: var(--sv-rule-width);
		background: var(--sv-rule-strong);
	}

	.wiki-timeline > :global(:is(ul, ol) > li > p) {
		margin-block: 0 0.5em;
	}

	.wiki-timeline > :global(:is(ul, ol) > li > p:last-child) {
		margin-block-end: 0;
	}

	.wiki-timeline > :global(:is(ul, ol) > li > .callout-date),
	.wiki-timeline > :global(:is(ul, ol) > li > p > .callout-date) {
		display: block;
		color: var(--sv-muted);
		font-size: var(--sv-step--1);
		font-variant-numeric: tabular-nums;
		/* The dot centres on this line. */
		line-height: calc(var(--sv-leading) * var(--sv-step-0));
	}

	.wiki-timeline > :global(:is(ul, ol) > li > .callout-date-separator),
	.wiki-timeline > :global(:is(ul, ol) > li > p > .callout-date-separator) {
		display: none;
	}
</style>
