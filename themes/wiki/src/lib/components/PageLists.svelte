<!--
	The lists at an article's foot. Each one, and each group in it, is a native disclosure: it opens and closes by
	keyboard and without scripts. A long list starts closed, groups included, so it takes one Tab to pass and a reader
	opens only the group they want.
-->
<script lang="ts" module>
	const LONG = 50;
</script>

<script lang="ts">
	import { count } from '@svartz/ui';
	import type { ArticleList } from '../wiki.js';

	let { lists, current }: { lists: readonly ArticleList[]; current: string } = $props();
</script>

{#snippet links(pages: ArticleList['groups'][number]['pages'])}
	<ul>
		{#each pages as { slug, href, title } (slug)}
			<li><a {href} data-sv-internal aria-current={href === current ? 'page' : undefined}>{title}</a></li>
		{/each}
	</ul>
{/snippet}

<!-- Afresh for each page, or a list opened on one would start open on the next. -->
{#key current}
	<div class="lists">
		{#each lists as list (list.title)}
			{@const open = list.count <= LONG}
			<details {open}>
				<summary><h2 class="sv-section-title">{list.title}</h2> <span class="sv-label">{count(list.count, 'page')}</span></summary>
				{#each list.groups as { heading, pages }, index (index)}
					{#if heading}
						<details class="group" {open}>
							<summary><h3>{heading}</h3> <span class="sv-label">{pages.length}</span></summary>
							{@render links(pages)}
						</details>
					{:else}
						{@render links(pages)}
					{/if}
				{/each}
			</details>
		{/each}
	</div>
{/key}

<style>
	.lists {
		display: grid;
		gap: var(--sv-space-4);
		margin-block-start: var(--sv-space-6);
		clear: both;
	}

	.lists > details {
		min-inline-size: 0;
		padding-block-start: var(--sv-space-3);
		border-block-start: var(--sv-rule-width) solid var(--sv-rule);
	}

	summary {
		padding-block: var(--sv-space-1);
		cursor: pointer;
	}

	/* The browser draws the marker beside the first line, so the heading stays on it. */
	summary :is(h2, h3) {
		display: inline;
		margin: 0;
	}

	h3 {
		color: var(--sv-ink);
		font-size: var(--sv-step--1);
		font-weight: 600;
	}

	.group {
		padding-inline-start: var(--sv-space-4);
	}

	ul {
		columns: 14rem;
		column-gap: var(--sv-space-5);
		margin: var(--sv-space-1) 0 var(--sv-space-2);
		padding: 0 0 0 var(--sv-space-4);
		list-style: none;
		font-size: var(--sv-step--1);
	}

	li {
		break-inside: avoid;
		padding-block: var(--sv-space-1);
		overflow-wrap: anywhere;
	}

	a {
		color: var(--sv-ink);
		text-decoration: none;
	}

	a:hover {
		color: var(--sv-accent-text);
	}

	a[aria-current] {
		font-weight: 600;
	}
</style>
