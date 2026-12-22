<!-- Labelled values: an infobox section's lines, and each record's within one. -->
<script lang="ts">
	import type { IndexEntry, VaultView } from '@svartz/core';
	import type { InfoboxRow } from '../wiki.js';
	import { fieldRenderers } from './fields/index.js';

	let { rows, entry, vault }: { rows: readonly InfoboxRow[]; entry: IndexEntry; vault: VaultView } = $props();
</script>

<dl>
	{#each rows as { label, text, kind }, index (index)}
		{@const Value = kind && fieldRenderers[kind.name]}
		{@const wide = kind?.name === 'records'}
		<dt class:wide>{label}</dt>
		<dd class:wide>
			{#if kind && Value}<Value value={kind.value} settings={kind.settings} {label} {entry} {vault} />{:else}{text}{/if}
		</dd>
	{/each}
</dl>

<style>
	dl {
		display: grid;
		grid-template-columns: minmax(5rem, auto) 1fr;
		gap: var(--sv-space-1) var(--sv-space-3);
		margin: 0;
	}

	dt {
		color: var(--sv-ink);
		font-weight: 600;
	}

	dd {
		min-inline-size: 0;
		margin: 0;
		overflow-wrap: anywhere;
	}

	.wide {
		grid-column: 1 / -1;
	}

	/* Prose links, since the infobox sits outside the prose. */
	dd :global(a) {
		color: var(--sv-ink);
		text-decoration-line: underline;
		text-decoration-color: var(--sv-accent);
		text-decoration-thickness: 1.5px;
		text-underline-offset: 0.2em;
	}
</style>
