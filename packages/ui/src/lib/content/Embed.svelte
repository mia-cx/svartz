<!--
	Transcluded notes (`div.svartz-embed`) and media (audio, video, PDF iframes).
	Note embeds keep the pipeline's source link and body; prose.css frames them.
	What's inside one belongs to the note it came from, so that is the page its
	content components are on.
-->
<script lang="ts">
	import { getContentPage, setContentPage } from '../content-page.js';
	import type { ContentComponentProps } from '../runtime/content-components.js';

	let { tag, attributes, target, children }: ContentComponentProps = $props();

	const around = getContentPage();
	setContentPage(() => {
		const page = around();
		return page && target ? { vault: page.vault, title: page.vault.note(target)?.entry.title } : page;
	});

	const className = $derived([attributes.class, 'sv-embed'].filter(Boolean).join(' '));
</script>

{#if tag === 'div'}
	<div {...attributes} class={className}>{@render children?.()}</div>
{:else}
	<svelte:element this={tag} {...attributes} class={className}>{@render children?.()}</svelte:element>
{/if}
