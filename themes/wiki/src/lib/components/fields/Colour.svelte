<!-- A colour: a swatch beside its hex code. -->
<script lang="ts">
	import type { FieldProps } from './props.js';

	let { value }: FieldProps<string> = $props();
</script>

<span class="colour"><span class="swatch" style:background-color={value} aria-hidden="true"></span><code>{value}</code></span>

<style>
	.colour {
		display: inline-flex;
		align-items: center;
		gap: var(--sv-space-2);
	}

	.swatch {
		inline-size: 1.1em;
		block-size: 1.1em;
		/* Keeps a swatch the colour of the box visible. */
		border: var(--sv-rule-width) solid var(--sv-rule-strong);
		border-radius: var(--sv-radius-s);
	}

	code {
		color: var(--sv-ink);
		font-family: var(--sv-font-mono);
		font-size: 0.92em;
	}
</style>
