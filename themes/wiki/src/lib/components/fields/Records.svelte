<!-- Records: a block for each, with its fields as labelled lines of their own kinds. An entry that is no record shows as text. -->
<script lang="ts">
	import type { FieldRecord } from '../../page-types/index.js';
	import { fieldValues, infoboxRow } from '../../wiki.js';
	import InfoboxRows from '../InfoboxRows.svelte';
	import type { FieldProps } from './props.js';

	let { value, entry, vault }: FieldProps<readonly FieldRecord[]> = $props();
</script>

<!-- Safari drops a list's role along with its markers. -->
<ul role="list">
	{#each value as { position, values } (position)}
		<li>{#if values[0]?.name}<InfoboxRows rows={values.map(infoboxRow)} values={fieldValues(values)} {entry} {vault} />{:else}{values[0]?.text}{/if}</li>
	{/each}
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
