import { readFileSync } from "node:fs";
import { definePlugin } from "@svartz/core";

export const atlas = definePlugin(() => ({
  id: "atlas",
  server: { module: new URL("./server.ts", import.meta.url).href },
  fieldKinds: [
    {
      kind: new URL("./place.ts", import.meta.url).href,
      component: new URL("./Place.svelte", import.meta.url).href,
      input: new URL("./PlaceInput.svelte", import.meta.url).href,
    },
  ],
  buildEnd() {
    // A build hook, whose code stays out of the browser too.
    readFileSync(new URL("./index.ts", import.meta.url));
    console.log("atlas-build-hook-marker");
  },
}));
