<!-- What a notice tells readers, about the page titled `pageTitle`. The title shows as written: nothing in it becomes a link or code. -->
<script lang="ts">
	import type { IndexEntry } from '@svartz/core';
	import { DescText } from '@svartz/ui';
	import { noticeText, type Notice } from './notices.js';

	let { notice, pageTitle, entries }: { notice: Notice; pageTitle?: string; entries: readonly IndexEntry[] } = $props();
</script>

{#if notice.text}{#each noticeText(notice.text, pageTitle) as { text, literal }, index (index)}{#if literal}{text}{:else}<DescText value={text} {entries} />{/if}{/each}{/if}
