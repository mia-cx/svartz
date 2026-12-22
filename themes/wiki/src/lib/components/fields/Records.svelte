<!-- Records: a block for each, with its fields as labelled lines of their own kinds. -->
<script lang="ts">
	import type { FieldValue } from '../../page-types/index.js';
	import { infoboxRow } from '../../wiki.js';
	import InfoboxRows from '../InfoboxRows.svelte';
	import type { FieldProps } from './props.js';

	let { value, entry, vault }: FieldProps<readonly (readonly FieldValue[])[]> = $props();
</script>

<!-- Safari drops a list's role along with its markers. -->
<ul role="list">
	{#each value as record, index (index)}<li><InfoboxRows rows={record.map(infoboxRow)} {entry} {vault} /></li>{/each}
</ul>

<style>
	ul {
		display: grid;
		gap: var(--sv-space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		padding-block-start: var(--sv-space-2);
		border-block-start: var(--sv-rule-width) solid var(--sv-rule);
	}

	/* Lighter than the label over the whole list. */
	li :global(dt) {
		color: var(--sv-muted);
		font-weight: 400;
	}
</style>
