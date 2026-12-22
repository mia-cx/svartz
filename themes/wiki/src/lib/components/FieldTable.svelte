<!--
	What a page of this type sets in its frontmatter: `type` itself, then each field, under its infobox section. A
	record's fields follow the field that holds them, and a type that extends another says so.
-->
<script lang="ts">
	import type { VaultView } from '@svartz/core';
	import { bySection, type FieldDefinition, type PageType } from '../page-types/index.js';

	let { type, vault }: { type: PageType; vault: VaultView } = $props();

	const sections = $derived(bySection(type.fields, (field) => field.section));
	const parent = $derived(type.parent && { label: type.parent.label, href: vault.entries.find(({ path }) => path === type.parent!.path)?.href });
</script>

{#snippet row({ name, label, required, kind, settings }: FieldDefinition, inRecord = false)}
	<tr>
		<td class="name" class:in-record={inRecord}>{label}</td>
		<td><code>{name}</code></td>
		<td>{#if required}<strong>Required.</strong>{' '}{/if}{kind.describe(settings)}</td>
	</tr>
	{#each kind.fields?.(settings) ?? [] as field (field.name)}{@render row(field, true)}{/each}
{/snippet}

<div class="sv-prose">
	<h2 id="page-type-fields">Fields</h2>
	{#if parent}<p>This page type extends <a href={parent.href} data-sv-internal>{parent.label}</a>.</p>{/if}
	<table>
		<thead>
			<tr><th scope="col">Field</th><th scope="col">Frontmatter</th><th scope="col">Value</th></tr>
		</thead>
		<tbody>
			<tr><td class="name">Page type</td><td><code>type</code></td><td><code>{type.name}</code></td></tr>
		</tbody>
		{#each sections as { heading, items }, index (index)}
			<tbody>
				{#if heading}<tr><th class="section sv-label" scope="rowgroup" colspan="3">{heading}</th></tr>{/if}
				{#each items as field (field.name)}{@render row(field)}{/each}
			</tbody>
		{/each}
	</table>
</div>

<style>
	.name {
		color: var(--sv-ink);
		font-weight: 600;
	}

	.in-record {
		padding-inline-start: var(--sv-space-5);
		font-weight: 400;
	}

	.section {
		padding-block-start: var(--sv-space-4);
	}
</style>
