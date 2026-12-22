<!-- A notice as readers see it, then every page that carries it, on the page or on a section. -->
<script lang="ts">
	import type { VaultView } from '@svartz/core';
	import { count } from '@svartz/ui';
	import AzList from '../components/AzList.svelte';
	import Notices from './Notices.svelte';
	import { pagesCarrying, siteNotices, type Notice } from './notices.js';

	let { notice, vault }: { notice: Notice; vault: VaultView } = $props();

	const pages = $derived(pagesCarrying(notice, vault.entries, siteNotices(vault.entries), vault.metadataFields));
</script>

<Notices notices={[notice]} entries={vault.entries} />
<p class="summary">{count(pages.length, 'page')} {pages.length === 1 ? 'carries' : 'carry'} this notice.</p>
<AzList notes={pages} />

<style>
	.summary {
		margin: 0 0 var(--sv-space-5);
		color: var(--sv-text);
	}
</style>
