import type { IncomingMessage } from "node:http";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, type Plugin } from "vitest/config";
import { MEDIA, ORIGIN, photo, startSite } from "./tests/harness";

async function startBrowserSite() {
  const { fetch, signIn, dispose } = await startSite();
  try {
    const cookies = new Map([
      ["ada", await signIn("ada")],
      ["grace", await signIn("grace", ["editors"])],
    ]);
    return { fetch, cookies, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/**
 * The site behind the browser tests: the deployed Worker with its D1 and R2. A page asks as an account by the base
 * it uses, `/as/<handle>` or `/as/guest`; below `/as/offline` every request breaks off.
 * `/made/photo.<format>` is a photo with its location in it, held as `?orientation=` says.
 */
let site: ReturnType<typeof startBrowserSite> | undefined;
const body = async (request: IncomingMessage) => Buffer.concat(await Array.fromAsync(request as AsyncIterable<Buffer>));
const wiki: Plugin = {
  name: "media:site",
  async configureServer({ middlewares }) {
    // Start the Worker and sign in first: on a small machine that takes longer than an assertion waits.
    const { fetch, cookies } = await (site ??= startBrowserSite());
    middlewares.use(async (request, response, next) => {
      const made = /^\/made\/photo\.(\w+)(?:\?orientation=(\d))?$/.exec(request.url ?? "");
      if (made) return response.end(await photo(made[1] as Parameters<typeof photo>[0], made[2] ? Number(made[2]) : undefined));
      const [, handle, path] = /^\/as\/([a-z]+)(\/.*)$/.exec(request.url ?? "") ?? [];
      if (!handle || !path?.startsWith(MEDIA)) return next();
      if (handle === "offline") return request.socket.destroy();
      const cookie = cookies.get(handle);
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
    const started = site;
    site = undefined;
    await (await started)?.dispose();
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
