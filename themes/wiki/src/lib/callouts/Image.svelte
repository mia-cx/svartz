<!--
	An image in a note. In a gallery it is a captioned tile that opens the
	lightbox; elsewhere it is the plain element. Markdown puts images in a
	paragraph, so the tile is made of elements a paragraph may hold.

	Each `<img>` is a dynamic element: on an `<img>` with spread attributes the
	server render adds inline load handlers, which a Content Security Policy blocks.
-->
<script lang="ts">
	import type { ContentComponentProps } from '@svartz/ui';
	import { galleryAround } from './callouts.js';

	/** `![[photo.png|300]]` gives Obsidian's display size where others give a caption. */
	const SIZE = /^\d+(?:x\d+)?$/;

	let { tag, attributes, alt }: ContentComponentProps = $props();

	const open = galleryAround();
	const caption = $derived(alt && !SIZE.test(alt.trim()) ? alt : undefined);
</script>

{#if open}
	<span class="wiki-gallery-item">
		<button
			type="button"
			aria-haspopup="dialog"
			aria-label={caption ? undefined : 'View image'}
			onclick={(event) => {
				// An image that is also a link opens here instead of leaving the page.
				event.preventDefault();
				open(event.currentTarget);
			}}><svelte:element this={tag} {...{ ...attributes, alt: caption ?? '' }} /></button
		>
		<!-- The button is named by the same text. -->
		{#if caption}<span class="caption" aria-hidden="true">{caption}</span>{/if}
	</span>
{:else}
	<svelte:element this={tag} {...attributes} />
{/if}

<style>
	.wiki-gallery-item {
		display: grid;
		align-content: start;
		gap: var(--sv-space-2);
		min-inline-size: 0;
	}

	button {
		display: grid;
		aspect-ratio: 4 / 3;
		inline-size: 100%;
		max-block-size: 22rem;
		padding: 0;
		overflow: hidden;
		border: 0;
		border-radius: var(--sv-radius-m);
		background: var(--sv-surface);
		cursor: zoom-in;
	}

	/* The whole image, never a crop: artwork and before-and-after shots are compared to their edges. */
	button > :global(img) {
		inline-size: 100%;
		block-size: 100%;
		min-block-size: 0;
		object-fit: contain;
		border-radius: 0;
	}

	.caption {
		color: var(--sv-muted);
		font-size: var(--sv-step--1);
		line-height: 1.4;
	}
</style>
