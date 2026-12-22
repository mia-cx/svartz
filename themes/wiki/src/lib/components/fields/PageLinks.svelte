<!--
	Links to pages. The build resolved each one with the links in the body, so a
	link here leads where the same link in the text does; one to a page the site
	doesn't publish reads as text, as it does there.
-->
<script lang="ts">
	import type { PageLink } from '../../page-types/index.js';
	import type { FieldProps } from './props.js';

	let { value, entry }: FieldProps<PageLink | readonly PageLink[]> = $props();

	const links = $derived(
		[value].flat().map(({ raw, target, label }) => ({ text: label ?? target, href: entry.links.find((link) => link.raw === raw)?.href }))
	);
</script>

{#each links as { text, href }, index (index)}{#if index > 0}{', '}{/if}{#if href}<a {href} data-sv-internal>{text}</a>{:else}<span
			class="svartz-unresolved-link"
			role="link"
			aria-disabled="true">{text}</span
		>{/if}{/each}
