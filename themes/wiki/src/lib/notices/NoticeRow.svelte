<!-- A notice as one compact row: its icon in its tone's colour, then what it says. The words carry the meaning; the colour repeats it. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import NoticeIcon from './NoticeIcon.svelte';
	import type { Notice, NoticeTone } from './notices.js';

	let { notice, children }: { notice: Notice; children: Snippet } = $props();

	const HUES: Readonly<Record<NoticeTone, string>> = { info: 'blue', caution: 'amber', critical: 'red' };
</script>

<div class="wiki-notice" role="note" data-notice={notice.id} data-sv-signal style:--sv-hue="var(--sv-hue-{HUES[notice.tone]})">
	<span class="icon" aria-hidden="true"><NoticeIcon icon={notice.icon} /></span>
	<div class="says">{@render children()}</div>
</div>

<style>
	.wiki-notice {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		column-gap: var(--sv-space-3);
		margin-block: 0 1.2em;
		padding: var(--sv-space-2) var(--sv-space-3);
		border-radius: var(--sv-radius-m);
		/* Tint over paper, so a notice inside a callout keeps its own colour. */
		background: linear-gradient(var(--sv-signal-soft), var(--sv-signal-soft)) var(--sv-paper);
		color: var(--sv-text);
		line-height: var(--sv-leading);
	}

	/* As tall as the first line, so the icon centres on it at any text size. */
	.icon {
		display: grid;
		align-items: center;
		block-size: calc(1em * var(--sv-leading));
		color: var(--sv-signal);
	}

	.icon > :global(svg) {
		inline-size: 1.15em;
		block-size: 1.15em;
	}

	.says {
		overflow-wrap: anywhere;
	}

	.says :global(strong) {
		color: var(--sv-ink);
		font-weight: 600;
	}

	/* Sets the title apart from the sentence after it. */
	.says > :global(strong:first-child),
	.says > :global(* > strong:first-child),
	.says :global(.callout-marker + strong) {
		margin-inline-end: 0.25em;
	}
</style>
