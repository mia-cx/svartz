<!-- The list of a notice Svartz ships, at `/notices/<id>/`, until the vault gives the notice a note of its own there. -->
<script lang="ts">
	import type { ThemePageProps } from '@svartz/ui';
	import PageTitle from '../components/PageTitle.svelte';
	import NoticeList from '../notices/NoticeList.svelte';
	import { noticeOfRoute, siteNotices } from '../notices/notices.js';

	let { vault, match }: ThemePageProps = $props();

	const notice = $derived(siteNotices(vault.entries).get(noticeOfRoute(match?.route.id) ?? ''));
</script>

{#if notice}
	<PageTitle title="Notice: {notice.title}" />
	<NoticeList {notice} {vault} />
{/if}
