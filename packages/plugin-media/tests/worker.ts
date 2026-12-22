/** The Worker the server tests run: the media plugin behind Svartz's real router, beside the real `auth` plugin. */
import { createServerHandle } from "@svartz/core";
import { DEFAULT_LIMITS } from "../src/limits";
import { PERMISSIONS } from "../src/permissions";
import type { MediaServerOptions } from "../src/server";

const handle = createServerHandle({
  basePath: "/wiki",
  vault: { id: "wiki", mountPath: "/wiki", site: { title: "Wiki" } },
  servers: [
    {
      // As config resolution registers it: eager, with the catalogue collected from this vault's plugins.
      id: "auth",
      eager: true,
      load: () => import("@svartz/auth/server"),
      options: { providers: { github: { clientId: "fake-client-id", clientSecret: { env: "PRIVATE_GITHUB_SECRET" } } }, permissions: PERMISSIONS },
    },
    { id: "media", load: () => import("../src/server"), options: { bucket: { env: "MEDIA" }, limits: DEFAULT_LIMITS, uploadsPerHour: 20 } satisfies MediaServerOptions },
  ],
}, { privateEnv: {}, building: false, dev: false });

export default {
  fetch: (request: Request, env: Record<string, unknown>) =>
    handle({ event: { request, url: new URL(request.url), getClientAddress: () => "203.0.113.7", platform: { env } }, resolve: async () => new Response("page") }),
};
