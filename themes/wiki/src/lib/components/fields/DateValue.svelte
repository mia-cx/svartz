<!-- A calendar day. -->
<script lang="ts">
	import { formatDate } from '@svartz/ui';
	import type { FieldProps } from './props.js';

	let { value }: FieldProps<string> = $props();
</script>

<time datetime={value}>{formatDate(value)}</time>
