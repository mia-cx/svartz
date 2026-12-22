<!-- Text, with any `[[wikilinks]]` in it linked. -->
<script lang="ts">
	import { wikilinkSegments } from '@svartz/ui';
	import type { FieldProps } from './props.js';

	let { value, vault }: FieldProps<string> = $props();
</script>

{#each wikilinkSegments(value, vault.entries) as segment, index (index)}{#if segment.href}<a href={segment.href} data-sv-internal>{segment.text}</a
		>{:else}{segment.text}{/if}{/each}
