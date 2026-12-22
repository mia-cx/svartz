<!--
	The wiki's callouts: a notice's id as that notice, `main` and `see` as
	hatnotes, `timeline`, `gallery` and `spoiler`. Every other type is the shared
	boxed callout, as is each of these in a theme without them.
-->
<script lang="ts">
	import { Callout, getContentPage, type ContentComponentProps } from '@svartz/ui';
	import NoticeCallout from '../notices/NoticeCallout.svelte';
	import { builtInNotices, siteNotices } from '../notices/notices.js';
	import Gallery from './Gallery.svelte';
	import Hatnote from './Hatnote.svelte';
	import Spoiler from './Spoiler.svelte';
	import Timeline from './Timeline.svelte';

	const WIKI_CALLOUTS = { main: Hatnote, see: Hatnote, timeline: Timeline, gallery: Gallery, spoiler: Spoiler };
	const isWikiCallout = (type: string | undefined): type is keyof typeof WIKI_CALLOUTS =>
		type !== undefined && Object.hasOwn(WIKI_CALLOUTS, type);

	let props: ContentComponentProps = $props();

	const page = getContentPage();
	const entries = $derived(page()?.vault.entries);
	const notice = $derived((entries ? siteNotices(entries) : builtInNotices).get(props.calloutType ?? ''));
	const Rendered = $derived(isWikiCallout(props.calloutType) ? WIKI_CALLOUTS[props.calloutType] : Callout);
</script>

{#if notice}<NoticeCallout {...props} {notice} />{:else}<Rendered {...props} />{/if}
