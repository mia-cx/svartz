<!--
	`> [!gallery]` over embedded images: a grid of captioned tiles, and a lightbox
	that steps through them. `Image.svelte` renders each tile where the image is in
	the note, so anything else in the callout stays in place, on a row of its own.
-->
<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import X from '@lucide/svelte/icons/x';
	import type { ContentComponentProps } from '@svartz/ui';
	import { flushSync } from 'svelte';
	import { isUntitled, provideGallery } from './callouts.js';

	let { calloutType = 'gallery', title, children }: ContentComponentProps = $props();

	let grid: HTMLElement;
	let dialog: HTMLDialogElement;
	/** The buttons of the tiles that show, in reading order, collected as the lightbox opens. */
	let tiles = $state.raw<readonly HTMLButtonElement[]>([]);
	let index = $state(0);

	const untitled = $derived(isUntitled(calloutType, title));
	const image = $derived(tiles[index]?.querySelector('img'));

	provideGallery((tile) => {
		// Not those in a closed spoiler or fold, nor a nested gallery's own.
		tiles = [...grid.querySelectorAll<HTMLButtonElement>('.wiki-gallery-item > button')].filter(
			(button) => !button.closest('details:not([open])') && button.closest('.wiki-gallery') === grid
		);
		index = tiles.indexOf(tile);
		// Drawn before it opens, so focus goes to its first button.
		flushSync();
		dialog.showModal();
	});

	function show(next: number) {
		index = (next + tiles.length) % tiles.length;
	}

	function onKeydown(event: KeyboardEvent) {
		// The page's own shortcuts, and an editor showing this as a preview, stay out of it.
		event.stopPropagation();
		const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tiles.length - 1 }[event.key];
		if (next === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
		event.preventDefault();
		show(next);
	}
</script>

<div class="wiki-gallery" class:untitled bind:this={grid}>{@render children?.()}</div>

<!-- Captured, so it runs before any listener between here and the page: Svelte delegates the bubbling one. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<dialog
	class="wiki-lightbox"
	bind:this={dialog}
	aria-label={untitled ? 'Gallery' : title}
	onkeydowncapture={onKeydown}
	onclick={(event) => event.target === dialog && dialog.close()}
	onclose={() => tiles[index]?.focus()}
>
	{#if image}
		<button class="sv-icon-button close" type="button" aria-label="Close" onclick={() => dialog.close()}><X aria-hidden="true" /></button>
		<img src={image.currentSrc || image.src} alt={image.alt} />
		<div class="bar">
			{#if tiles.length > 1}
				<button class="sv-icon-button" type="button" aria-label="Previous image" onclick={() => show(index - 1)}><ChevronLeft aria-hidden="true" /></button>
			{/if}
			<p aria-live="polite" aria-atomic="true">
				{#if image.alt}<span class="caption">{image.alt}</span>{/if}
				{#if tiles.length > 1}<span class="count">{index + 1} of {tiles.length}</span>{/if}
			</p>
			{#if tiles.length > 1}
				<button class="sv-icon-button" type="button" aria-label="Next image" onclick={() => show(index + 1)}><ChevronRight aria-hidden="true" /></button>
			{/if}
		</div>
	{/if}
</dialog>

<style>
	/* Two across on a phone, so a before and an after sit together, and at most four on a wide page. */
	.wiki-gallery {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(max(9rem, 22%), 1fr));
		gap: var(--sv-space-4);
		margin-block: 0 1.2em;
	}

	.wiki-gallery > :global(*) {
		grid-column: 1 / -1;
		margin-block: 0;
	}

	/* A paragraph or list holding images gives its place in the grid to them. */
	.wiki-gallery > :global(:is(p, ul, ol):has(.wiki-gallery-item)),
	.wiki-gallery > :global(:is(ul, ol) > li:has(.wiki-gallery-item)) {
		display: contents;
	}

	.untitled > :global(p:has(> .callout-marker)) {
		display: none;
	}

	.wiki-lightbox {
		box-sizing: border-box;
		inline-size: 100vw;
		block-size: 100dvh;
		max-inline-size: none;
		max-block-size: none;
		margin: 0;
		padding: var(--sv-space-3);
		border: 0;
		background: var(--sv-paper);
		color: var(--sv-text);
	}

	.wiki-lightbox[open] {
		display: grid;
		grid-template-rows: auto minmax(0, 1fr) auto;
		gap: var(--sv-space-3);
		animation: lightbox-in var(--sv-duration) var(--sv-ease);
	}

	@keyframes lightbox-in {
		from {
			opacity: 0;
			scale: 0.98;
		}
	}

	:global(:root:has(.wiki-lightbox[open])) {
		overflow: hidden;
	}

	.wiki-lightbox > img {
		place-self: center;
		max-inline-size: 100%;
		max-block-size: 100%;
		object-fit: contain;
	}

	.wiki-lightbox .sv-icon-button {
		inline-size: 2.75rem;
		block-size: 2.75rem;
	}

	.close {
		justify-self: end;
	}

	.bar {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--sv-space-3);
		min-block-size: 3.5rem;
	}

	.bar p {
		display: grid;
		flex: 0 1 32rem;
		margin: 0;
		text-align: center;
		line-height: 1.4;
	}

	.caption {
		color: var(--sv-ink);
	}

	.count {
		color: var(--sv-muted);
		font-size: var(--sv-step--1);
		font-variant-numeric: tabular-nums;
	}
</style>
