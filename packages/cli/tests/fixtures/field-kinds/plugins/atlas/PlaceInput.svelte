<script lang="ts">
  import type { FieldInputProps } from "@svartz/theme-wiki/page-types";

  let { id, value, describedBy, invalid, disabled, onchange }: FieldInputProps = $props();

  /** The place in a link copied from the map, without the markers and layers that come with it. */
  function clean(text: string) {
    const place = /#map=[\d./-]+/.exec(text)?.[0];
    return place ? `https://www.openstreetmap.org/${place}` : text.trim();
  }
</script>

<input
  {id}
  type="text"
  inputmode="url"
  value={String(value ?? "")}
  aria-describedby={describedBy}
  aria-invalid={invalid}
  {disabled}
  oninput={(event) => onchange(clean(event.currentTarget.value) || undefined)}
/>
<a href="https://www.openstreetmap.org/" target="_blank" rel="noopener">Find it on the map</a>
