<!-- An image in a row of its own field. A file the site doesn't publish shows its name. -->
<script lang="ts">
	import { assetHref } from '@svartz/ui';
	import type { FieldProps } from './props.js';

	let { value, label, entry, vault }: FieldProps<string> = $props();

	const src = $derived(assetHref(vault, entry, value));
</script>

{#if src}<img {src} alt="{entry.title}: {label}" />{:else}{value}{/if}

<style>
	img {
		display: block;
		max-inline-size: 100%;
		block-size: auto;
		border-radius: var(--sv-radius-s);
	}
</style>
