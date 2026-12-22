import { atlas } from "./plugins/atlas/index.ts";

export default {
  version: "1.0.0",
  vaults: [
    {
      id: "wiki",
      path: "vault",
      target: { type: "node" },
      theme: { base: "@svartz/theme-wiki" },
      site: { title: "Atlas wiki" },
      plugins: [atlas()],
    },
  ],
};
