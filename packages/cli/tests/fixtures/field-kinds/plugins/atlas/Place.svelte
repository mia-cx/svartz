<script lang="ts">
  import type { FieldKindProps } from "@svartz/theme-wiki/page-types";
  import type { Place, PlaceSettings } from "./place.ts";

  let { value, settings, title, fields }: FieldKindProps<Place, PlaceSettings> = $props();

  let shown = $state(false);
  const opened = $derived(settings.since && fields.get(settings.since));
  const map = $derived.by(() => {
    const reach = 180 / 2 ** value.zoom;
    const box = [value.longitude - reach, value.latitude - reach, value.longitude + reach, value.latitude + reach];
    return `https://www.openstreetmap.org/export/embed.html?bbox=${box.join(",")}`;
  });
</script>

{#if shown}
  <iframe src={map} title="Map of {title}"></iframe>
{:else}
  <button type="button" onclick={() => (shown = true)}>Show on a map</button>
{/if}
{#if opened}<p>Open since {opened}</p>{/if}

<style>
  iframe {
    inline-size: 100%;
    border: 0;
  }
</style>
