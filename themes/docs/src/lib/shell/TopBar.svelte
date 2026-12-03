<!-- The docs header: the phone menu button, package name and version, search, project links, and colour mode. DocsFrame places the three groups on its columns. -->
<script lang="ts">
	import Menu from '@lucide/svelte/icons/menu';
	import X from '@lucide/svelte/icons/x';
	import { ColorModeToggle, SearchDialog, SiteLogo, themeSettings } from '@svartz/ui';
	import type { RegionProps } from '@svartz/theme-minimal/runtime';

	let { shell }: RegionProps = $props();

	const settings = $derived(themeSettings(shell.themeConfig));
	const links = $derived(settings.navLinks);
	const version = $derived(typeof shell.themeConfig?.version === 'string' ? shell.themeConfig.version : undefined);
</script>

<div class="brand">
	<button
		class="sv-icon-button menu"
		type="button"
		aria-expanded={shell.drawer}
		aria-controls="explorer-panel"
		aria-label={shell.drawer ? 'Close the reference' : 'Open the reference'}
		onclick={shell.toggleDrawer}
	>
		{#if shell.drawer}<X aria-hidden="true" />{:else}<Menu aria-hidden="true" />{/if}
	</button>
	<a class="sv-wordmark" href={shell.homeHref}><SiteLogo logo={settings.logo} />{shell.site.title}</a>
	{#if version}<span class="sv-badge version" data-sv-signal style:--sv-hue="var(--sv-hue-green)">v{version}</span>{/if}
</div>
<div class="search"><SearchDialog documents={shell.vault.search} searchIndex={shell.searchIndex} searchOptions={shell.searchOptions} /></div>
<div class="end">
	{#if links.length > 0}
		<nav class="top-links" aria-label="Project">
			{#each links as link (link.label)}<a href={link.href}>{link.label}</a>{/each}
		</nav>
	{/if}
	<ColorModeToggle />
</div>

<style>
	.brand,
	.end {
		display: flex;
		align-items: center;
		gap: var(--sv-space-3);
	}

	/* A long title may borrow half the gap before it pushes search off the page column. */
	.brand {
		margin-inline-end: calc(-0.5 * var(--sv-space-7));
	}

	.end {
		justify-content: end;
	}

	.sv-wordmark {
		font-size: var(--sv-step-1);
		white-space: nowrap;
	}

	/* Spans the page's reading width, like the page below it. */
	.search {
		min-inline-size: 0;
		max-inline-size: var(--sv-measure);
	}

	.search :global(.sv-search-trigger) {
		inline-size: 100%;
	}

	.top-links {
		display: flex;
		gap: var(--sv-space-4);
		font-size: var(--sv-step--1);
	}

	.top-links a {
		color: var(--sv-text);
		font-weight: 600;
		text-decoration: none;
	}

	.top-links a:hover {
		color: var(--sv-accent-text);
	}

	.menu {
		display: none;
	}

	@media (max-width: 50rem) {
		.menu {
			display: inline-grid;
		}

		.version,
		.top-links {
			display: none;
		}

		.search {
			flex: none;
			margin-inline-start: auto;
		}

		.search :global(.sv-search-trigger) {
			inline-size: 2.25rem;
			padding: 0;
			justify-content: center;
		}

		.search :global(.sv-search-trigger-label),
		.search :global(.sv-search-trigger-keys) {
			display: none;
		}
	}
</style>
