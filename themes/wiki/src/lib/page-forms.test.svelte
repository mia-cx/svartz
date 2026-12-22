<!-- A plugin's input, for the tests of an editor's forms. -->
<script lang="ts">
	import type { FieldInputProps } from './page-types/index.js';

	let { id, value, settings, label, invalid, disabled, onchange }: FieldInputProps<string> = $props();
</script>

<input {id} value={String(value ?? '')} title="{label} near {settings}" aria-invalid={invalid} {disabled} oninput={(event) => onchange(event.currentTarget.value)} />
