<!-- A link off the site. It shows its domain and path, so it needs no arrow, which a narrow box would wrap alone. -->
<script lang="ts">
	import type { FieldProps } from './props.js';

	let { value }: FieldProps<string> = $props();
</script>

<a href={value} rel="noopener">{value.replace(/^https?:\/\/(?:www\.)?|\/$/g, '')}</a>
