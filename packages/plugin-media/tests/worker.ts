/**
 * The Worker the server tests run: the media plugin behind Svartz's real router, beside the real `auth` plugin. Two
 * vaults, `/wiki` and `/blog`, share the accounts database as host vaults do, each with its own bucket.
 */
import { createServerHandle } from "@svartz/core";
import { DEFAULT_LIMITS } from "../src/limits";
import { PERMISSIONS } from "../src/permissions";
import type { MediaServerOptions } from "../src/server";

const vault = (id: string, bucket: string) => createServerHandle({
  basePath: `/${id}`,
  vault: { id, mountPath: `/${id}`, site: { title: id } },
  servers: [
    {
      // As config resolution registers it: eager, with the catalogue collected from this vault's plugins.
      id: "auth",
      eager: true,
      load: () => import("@svartz/auth/server"),
      options: { providers: { github: { clientId: "fake-client-id", clientSecret: { env: "PRIVATE_GITHUB_SECRET" } } }, permissions: PERMISSIONS },
    },
    { id: "media", load: () => import("../src/server"), options: { bucket: { env: bucket }, buckets: ["MEDIA", "BLOG_MEDIA"], limits: DEFAULT_LIMITS, uploadsPerHour: 60 } satisfies MediaServerOptions },
  ],
}, { privateEnv: {}, building: false, dev: false });
const wiki = vault("wiki", "MEDIA");
const blog = vault("blog", "BLOG_MEDIA");

export default {
  fetch: (request: Request, env: Record<string, unknown>, ctx: unknown) =>
    (new URL(request.url).pathname.startsWith("/blog/") ? blog : wiki)({ event: { request, url: new URL(request.url), getClientAddress: () => "203.0.113.7", platform: { env, ctx } }, resolve: async () => new Response("page") }),
};
