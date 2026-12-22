<!-- A number. Grouped from five digits, so 40,000 reads easily and the year 2024 stays a year. -->
<script lang="ts" module>
	const NUMBER = new Intl.NumberFormat('en-US', { useGrouping: 'min2', maximumFractionDigits: 20 });
</script>

<script lang="ts">
	import type { FieldProps } from './props.js';

	let { value }: FieldProps<number> = $props();
</script>

{NUMBER.format(value)}
