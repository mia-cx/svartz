import type { IncomingMessage } from "node:http";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, type Plugin } from "vitest/config";
import { MEDIA, ORIGIN, photo, startSite } from "./tests/harness";

/**
 * The site behind the browser tests: the deployed Worker with its D1 and R2, started on the first request. A page
 * asks as an account by the base it uses, `/as/<handle>` or `/as/guest`; below `/as/offline` every request breaks off.
 * `/made/photo.jpg` is a photo with its location in it.
 */
let site: ReturnType<typeof startSite> | undefined;
const cookies = new Map<string, Promise<string>>();
const body = async (request: IncomingMessage) => Buffer.concat(await Array.fromAsync(request as AsyncIterable<Buffer>));
const wiki: Plugin = {
  name: "media:site",
  configureServer({ middlewares }) {
    middlewares.use(async (request, response, next) => {
      if (request.url === "/made/photo.jpg") return response.end(await photo());
      const [, handle, path] = /^\/as\/([a-z]+)(\/.*)$/.exec(request.url ?? "") ?? [];
      if (!handle || !path?.startsWith(MEDIA)) return next();
      if (handle === "offline") return request.socket.destroy();
      const { fetch, signIn } = await (site ??= startSite());
      if (handle !== "guest" && !cookies.has(handle)) cookies.set(handle, signIn(handle, handle === "grace" ? ["editors"] : []));
      const cookie = await cookies.get(handle);
      const sent = request.method === "PUT" ? await body(request) : undefined;
      const answer = await fetch(path, {
        method: request.method!, body: sent,
        // The Worker lives at an address of its own, where the browser's is this server's.
        headers: { ...cookie && { cookie }, ...sent && { origin: request.headers.origin === `http://${request.headers.host}` ? ORIGIN : "https://elsewhere.test", "content-length": request.headers["content-length"]! } },
      });
      response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "" });
      response.end(Buffer.from(await answer.arrayBuffer()));
    });
  },
  async closeBundle() {
    await (await site)?.dispose();
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          // A real Worker, D1 and R2 start for each file. CI runs every workspace's tests at once on one small runner,
          // where the same test takes several times as long.
          testTimeout: process.env.CI ? 60_000 : 15_000,
          hookTimeout: process.env.CI ? 60_000 : 15_000,
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/**/*.browser.test.ts"],
        },
      },
      {
        plugins: [wiki],
        test: {
          name: "browser",
          testTimeout: process.env.CI ? 60_000 : 15_000,
          include: ["tests/**/*.browser.test.ts"],
          browser: { enabled: true, provider: playwright(), instances: [{ browser: "chromium", headless: true }] },
        },
      },
    ],
  },
});
