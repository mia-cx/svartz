<!-- The chosen option as a badge in its hue. -->
<script lang="ts">
	import { Badge } from '@svartz/ui';
	import type { ChoiceSettings } from '../../page-types/index.js';
	import type { FieldProps } from './props.js';

	let { value, settings }: FieldProps<string, ChoiceSettings> = $props();
</script>

<Badge badge={{ label: value, hue: settings.options.get(value) ?? 'neutral' }} />
