<!--
	A tag as the category it is, by its title. One that only protected pages are in has no page, even after a reader
	unlocks them, so it shows as text.
-->
<script lang="ts">
	import type { VaultView } from '@svartz/core';

	let { tag, vault, class: className }: { tag: string; vault: VaultView; class?: string } = $props();

	const category = $derived(vault.tags.find(({ slug }) => slug === tag));
</script>

{#if category}<a class={className} href={category.href}>{category.title}</a>{:else}<span class={className}>{tag}</span>{/if}
