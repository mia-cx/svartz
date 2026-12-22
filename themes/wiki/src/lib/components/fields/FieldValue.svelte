<!-- One field's value, shown by its kind: a built-in kind's component, or a plugin's. Without either, its text. -->
<script lang="ts">
	import type { IndexEntry, VaultView } from '@svartz/core';
	import type { InfoboxRow } from '../../wiki.js';
	import { fieldRenderers, pluginRenderer } from './index.js';

	let {
		kind,
		text,
		label,
		values,
		entry,
		vault
	}: Pick<InfoboxRow, 'kind' | 'text' | 'label'> & { values: ReadonlyMap<string, unknown>; entry: IndexEntry; vault: VaultView } = $props();

	const Plugin = $derived(kind && pluginRenderer(kind.name, vault));
	const BuiltIn = $derived(kind && fieldRenderers[kind.name]);
</script>

<!-- A plugin's component gets what kinds have read and never the page itself, whose frontmatter anyone may have written. -->
{#if kind && Plugin}<Plugin value={kind.value} settings={kind.settings} {label} title={entry.title} fields={values} />{:else if kind && BuiltIn}<BuiltIn
		value={kind.value}
		settings={kind.settings}
		{label}
		{entry}
		{vault}
	/>{:else}{text}{/if}
