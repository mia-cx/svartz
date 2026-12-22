<!--
	`> [!spoiler]`: closed behind a blur until the reader opens it. The preview is
	drawn, not the text blurred, so nothing hidden is on the page. Browsers search
	a closed `<details>` and open it at a match, so its body is `display: none`
	as well.
-->
<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import type { ContentComponentProps } from '@svartz/ui';

	/** The drawn preview's word lengths, in characters: two or three lines at most widths. */
	const WORDS = [4, 9, 3, 7, 5, 11, 2, 6, 8, 4, 10, 3, 7, 5, 9, 2, 6, 12, 4, 8, 3, 5, 9, 6, 2, 7, 10, 4];

	let { title, children }: ContentComponentProps = $props();
</script>

<details class="sv-callout wiki-spoiler" data-callout="spoiler" data-neutral>
	<summary class="sv-callout-title">
		<span class="sv-callout-icon" aria-hidden="true"><EyeOff size="1em" strokeWidth={1.75} /></span>
		<span class="sv-callout-title-text">{title}</span>
		<ChevronDown class="sv-callout-fold" aria-hidden="true" />
		<span class="veil" aria-hidden="true">
			{#each WORDS as length, index (index)}<span style:inline-size="{length}ch"></span>{/each}
		</span>
	</summary>
	<div class="sv-callout-body">{@render children?.()}</div>
</details>

<style>
	.wiki-spoiler > summary {
		flex-wrap: wrap;
	}

	.wiki-spoiler:not([open]) > .sv-callout-body {
		display: none;
	}

	.wiki-spoiler[open] > .sv-callout-body {
		animation: unveil var(--sv-duration-slow) var(--sv-ease);
	}

	@keyframes unveil {
		from {
			filter: blur(6px);
			opacity: 0.4;
		}
	}

	.veil {
		--line: calc(var(--sv-leading) * var(--sv-step-0));
		display: flex;
		flex: 1 0 100%;
		flex-wrap: wrap;
		column-gap: 0.6ch;
		block-size: calc(2 * var(--line));
		overflow: hidden;
		color: var(--sv-muted);
		font-size: var(--sv-step-0);
		filter: blur(5px);
		opacity: 0.55;
		transition: opacity var(--sv-duration-fast) var(--sv-ease);
	}

	.veil > span {
		block-size: 0.7em;
		margin-block: calc((var(--line) - 0.7em) / 2);
		border-radius: var(--sv-radius-s);
		background: currentColor;
	}

	summary:hover > .veil {
		opacity: 0.8;
	}

	.wiki-spoiler[open] > summary > .veil {
		display: none;
	}
</style>
