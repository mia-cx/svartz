<!-- What a page of this type sets in its frontmatter: `type` itself, then each field, under its infobox section. -->
<script lang="ts">
	import { bySection, type PageType } from '../page-types/index.js';

	let { type }: { type: PageType } = $props();

	const sections = $derived(bySection(type.fields, (field) => field.section));
</script>

<div class="sv-prose">
	<h2 id="page-type-fields">Fields</h2>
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
				{#each items as { name, label, kind, settings } (name)}
					<tr><td class="name">{label}</td><td><code>{name}</code></td><td>{kind.describe(settings)}</td></tr>
				{/each}
			</tbody>
		{/each}
	</table>
</div>

<style>
	.name {
		color: var(--sv-ink);
		font-weight: 600;
	}

	.section {
		padding-block-start: var(--sv-space-4);
	}
</style>
