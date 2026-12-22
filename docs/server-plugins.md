# Server plugins

A plugin can answer requests at runtime. Give it a `server` module, and Svartz routes every request under `/_svartz/<plugin-id>/` to that module's handler. It can also render [plugin pages](#plugin-pages) under `/-/`, inside the theme's shell. Notes stay prerendered. The platform also negotiates their [Markdown copies](discovery.md#markdown-for-llm-agents) before serving static HTML.

```ts
import { fileURLToPath } from "node:url";
import { defineConfig } from "@svartz/config";

export default defineConfig({
  version: "1.0.0",
  vaults: [{
    id: "wiki",
    path: "vault",
    target: { type: "cloudflare-workers" },
    plugins: [{
      id: "hello",
      server: {
        module: fileURLToPath(new URL("./server/hello.ts", import.meta.url)),
        options: { greeting: "Hi", token: { env: "PRIVATE_HELLO_TOKEN" } },
      },
    }],
  }],
});
```

## The module

The module's default export is a factory. Svartz calls it once, with the plugin's `options`, on the plugin's first request. It returns the handler, which takes a standard `Request` and returns a `Response`. Returning `undefined` answers 404.

A plugin whose factory sets up something other code reads sets `server: { module, eager: true }`. Its factory then runs before the site answers its first request at runtime, whether that request is for a page, a plugin or one of the app's own routes. It never runs while prerendering. `@svartz/auth` does this, so accounts are always read with the deployed config.

```ts
import type { ServerModuleFactory } from "@svartz/core";

type Options = { greeting: string; token: { env: string } };

const hello: ServerModuleFactory<Options> = (options) => (request, context) => {
  const path = new URL(request.url).pathname.slice(context.base.length);
  if (path !== "/") return undefined;
  const token = context.env[options.token.env];
  if (typeof token !== "string" || !token) {
    return Response.json({ error: "misconfigured", message: "The server has no token." }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${token}`) {
    return Response.json({ error: "unauthorized", message: "Send the token." }, { status: 401 });
  }
  return Response.json({ message: `${options.greeting} from ${context.vault.site.title}` });
};

export default hello;
```

`module` is an absolute path, a `file:` URL, or a package specifier such as `@acme/svartz-hello/server`. Relative paths are refused because they have no fixed base. A plugin package can export its server entry or pass `fileURLToPath(new URL("./server.js", import.meta.url))`.

The handler receives a `context`:

| Field | Value |
| --- | --- |
| `env` | The Worker's env on Cloudflare (vars, secrets and bindings); the server's environment variables on Node, which SvelteKit 2 gives without `PUBLIC_` ones. Under `svartz dev`, the dev server's environment variables and `.env`, plus the project's Wrangler bindings on Cloudflare (see [bindings under `svartz dev`](#bindings-under-svartz-dev)). |
| `clientAddress` | The client's IP address, or `undefined` when the adapter can't tell. |
| `vault` | The vault's `id`, `mountPath` and public `site` settings. |
| `base` | The path the plugin answers under, without a trailing slash, such as `/_svartz/hello`. |
| `waitUntil(promise)` | Keeps work running after the response. On Cloudflare it is the Worker's `waitUntil`; on Node the promise runs on and a failure is logged. |
| `dashboard()` | Every [dashboard panel](#dashboard-panels) the vault's plugins contribute. |
| `provided(id)` | What the vault's plugin `id` [provides](#working-with-another-plugin), or `undefined`. |

Errors the handler throws reach SvelteKit's `handleError` and answer 500.

## Plugin pages

A plugin page is a page a server plugin renders on every request, inside the theme's shell: the site's header, explorer and search stay put, and the plugin supplies the body. `@svartz/auth`'s [`/-/account/`](auth.md#the-account-page) is one.

Claim page names with `server.pages`. Each name owns `<base><mount>/-/<name>/` and every path below it, so `history` covers `/-/history/notes/intro/` too. A name follows the plugin id rules, and no two plugins on a vault may claim the same one; the build fails naming both. A vault may not publish a note under a name one of its plugins claims, such as `-/account/settings.md` beside `account`; the build fails naming the note. Every other note under `<mount>/-/`, such as `-/guide.md`, stays a note.

A theme finds the pages a vault's plugins claim in `vault.routes.pluginPages`, with the deployment base and mount applied. The wiki theme's **Recent changes** link goes to `/-/changes/` when it is there.

```ts
plugins: [{
  id: "greeter",
  server: { module: "@acme/svartz-greeter/server", pages: ["greet"] },
}],
```

The factory then returns `{ handle, page }` instead of a bare handler. `handle` answers `/_svartz/<id>/` as before and may be left out. `page` renders each GET of a claimed path:

```ts
import type { ServerModuleFactory } from "@svartz/core";

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const greeter: ServerModuleFactory = () => ({
  page: (request, context) => {
    if (context.path !== "greet/") return undefined;
    const name = new URL(request.url).searchParams.get("name") ?? "reader";
    return { title: "Greetings", html: `<h1>Hello, ${escape(name)}</h1>` };
  },
});

export default greeter;
```

`page` receives the request and the handler's [`context`](#the-module), plus `context.path`: the decoded path below `/-/`, ending in a slash, such as `greet/` or `history/notes/intro/`. `context.base` is still the plugin's `/_svartz/<id>` prefix, which is where the page's forms post. It answers one of:

| Answer | The reader gets |
| --- | --- |
| `{ title, html }` | The page: `html` as the body of the theme's default layout, and `<title>` reading `<title> \| <site title>`. `html` brings its own heading. Escape everything a reader or a provider supplied. |
| `{ redirect }` | A 303 to that same-site path, which includes the deployment base. |
| `undefined` | The theme's 404 page. |

Plugin pages are never prerendered, never cached (`Cache-Control: private, no-store`), and carry `<meta name="robots" content="noindex">`. They work without JavaScript: put plain HTML forms in `html` and point them at the plugin's own routes under `context.base`, which do the work and redirect back with a 303. SvelteKit's [CSRF check](#routing) covers those form posts as it covers every plugin route. Client-side navigation to a plugin page fetches it from the server like any SvelteKit page, so readers move between notes and plugin pages without a full reload.

Style plugin pages with a [browser resource](../vaults/docs/guides/create-plugin.md) of `kind: "css"`, using the theme's `--sv-*` tokens so they follow the site's colours in both modes.

The standalone shell renders plugin pages through its `src/routes/[...mount=svartzMount]/-/[...page=svartzPage]/` route, whose param matchers send it only the names the plugins of the vault at that mount claim. A host app needs the same route and matchers: `npx svartz init` adds it, and [host vaults](host-vaults.md#plugin-pages) shows it. A host build whose vault claims pages fails when no route renders them.

## Dashboard panels

A plugin adds tools and settings to the site's [dashboard](auth.md#the-dashboard), `/-/dashboard/`, as **panels**. `@svartz/auth` serves the dashboard, so a vault needs auth for panels to show. The factory returns `dashboard` beside `handle`:

```ts
import type { ServerModuleFactory } from "@svartz/core";
import { can, readAccount } from "@svartz/auth/server";

const moderation: ServerModuleFactory = () => ({
  dashboard: {
    title: "Moderation",
    panels: [{
      id: "reports",
      title: "Reports",
      permission: "moderation:reports:read",
      render: async (request, context) => {
        if (context.path !== "") return undefined;
        return { title: "Reports", html: `<h1>Reports</h1><form method="post" action="${context.base}/resolve/">…</form>` };
      },
    }],
  },
  handle: async (request, context) => {
    const reader = await readAccount(request, context.env);
    if (!await can(reader, "moderation:reports:write", { vault: context.vault.id }, context.env)) {
      return Response.json({ error: "forbidden", message: "You can't resolve reports." }, { status: 403 });
    }
    // …resolve the report, then go back to the panel.
    return new Response(null, { status: 303, headers: { location: "/-/dashboard/moderation/reports/" } });
  },
});
```

| Field | Value |
| --- | --- |
| `dashboard.title` | Names the plugin on the dashboard, above its panels. |
| `id` | The panel's path segment: it renders at `/-/dashboard/<plugin id>/<panel id>/` and every path below. Lowercase letters, digits and hyphens, unique within the plugin. |
| `title` | The panel's link on the dashboard. |
| `permission` | What a viewer must hold, on the vault or the whole site, to see the panel and open it. The plugin [declares](auth.md#declaring-permissions) it. |
| `render(request, context)` | Renders the panel as a [page renderer](#plugin-pages) does, in the plugin's own context, so `context.base` is where its forms post. `context.path` is the path below the panel: `""` for the panel, or such as `open/` for `/-/dashboard/moderation/reports/open/`. |

The dashboard lists a plugin only when the viewer may open one of its panels, and checks the panel's permission before every render, so `render` runs only for viewers who hold it. That is the gate for showing the panel, not for changing anything: every route its forms post to checks with `can()` itself, as above. A malformed `dashboard` fails the plugin's first request, naming the plugin and the panel.

Any server code can list the vault's panels with `context.dashboard()`, which answers each plugin's `{ plugin, title, panels }` in registry order, every panel with a `render(request, path)` bound to its own plugin. It checks no permission; auth's dashboard does.

## Working with another plugin

A server plugin can offer functions to the vault's other plugins. Its factory returns them as `provides`:

```ts
const clock: ServerModuleFactory = () => ({
  handle: () => undefined,
  provides: { now: (context: ServerContext) => new Date().toISOString() },
});
```

Another plugin asks for them by id, and states the type it expects:

```ts
const clock = await context.provided<{ now(context: ServerContext): string }>("clock");
const time = clock?.now(context);
```

Neither package depends on the other, so a plugin can work with one that may not be installed: `provided` answers `undefined` then. The moderation plugin reads what an uploaded file is this way. A provided function checks no permission. Whoever calls it decides who may.

Browser scripts work with each other the same way. A script module exports `provides(options, context)` beside `mount`, and another script asks for what it returns with `context.provided(id)`, by the script's id. The editor uploads files through the media plugin's script this way.

## Options and secrets

Options must be JSON: strings, finite numbers, booleans, `null`, arrays and plain objects. They are written into the server bundle and never into the browser bundle.

Never put a secret in options. Name its environment variable with `{ env: "NAME" }` and read it per request from `context.env[name]`. An object with an `env` key must have no other keys. Names with the browser-public `PUBLIC_` or `VITE_` prefixes fail the build, as they do for [password groups](encrypted-notes.md). Set the value on the server: `wrangler secret put PRIVATE_HELLO_TOKEN` for Workers, or the process environment for Node.

## Bindings under `svartz dev`

A vault that deploys to Cloudflare reads its bindings in dev from its Wrangler config. A `cloudflare-workers` vault's target is that config, so the bindings it deploys with are the ones `svartz dev` hands plugins:

```ts
// svartz.config.ts
target: {
  type: "cloudflare-workers",
  vars: { GREETING: "Hi" },
  d1_databases: [{ binding: "DB", database_name: "wiki", database_id: "<id>" }],
},
```

A `cloudflare-pages` vault, or a `host` vault in an app on `@sveltejs/adapter-cloudflare`, reads the Wrangler config beside `svartz.config.ts` instead: `wrangler.json`, `wrangler.jsonc` or `wrangler.toml`.

On the first plugin request, `svartz dev` starts Wrangler's local platform and adds its bindings, `vars` and `.dev.vars` secrets to `context.env`, over the dev server's environment variables of the same name. Keep `.dev.vars` beside `svartz.config.ts` in every case. A plugin then reads `context.env.DB` as it would in production. To use a Wrangler environment's bindings, set `CLOUDFLARE_ENV` to its name, as you would for `wrangler dev`; plugins then read `.dev.vars.<name>` when it exists. A host app that picks an environment in its adapter options sets `CLOUDFLARE_ENV` too, so its routes and its plugins read the same bindings.

Local data lives in `.wrangler/state` beside the Wrangler config and survives restarts: `.svartz/vaults/<id>/.wrangler/state` for a `cloudflare-workers` vault. Inspect or seed it through the same config:

```sh
npx wrangler d1 execute DB --local --config .svartz/vaults/<id>/wrangler.json --command "SELECT * FROM entries"
```

The project needs `wrangler` installed. Without a Wrangler config, `context.env` holds only the dev server's environment variables.

## Build data

Options come from config. For what only the build knows, such as which notes it published, a plugin hook sets JSON for its own server module, keyed by its plugin id:

```ts
emitArtifacts(ctx) {
  const pages = ctx.index?.entries.map((entry) => entry.href) ?? [];
  getCompilerContributions(ctx).serverData.set("hello", { pages });
},
```

The factory receives it as its second argument, or `undefined` when the hooks set none: `const hello: ServerModuleFactory<Options, { pages: string[] }> = (options, data) => …`. Like options, it is written into the server bundle only.

## Calling the server from the browser

A plugin's [browser script](../vaults/docs/guides/create-plugin.md) gets the deployment base as `context.base` in `mount(pathname, options, context)`. Its server answers at `${context.base}${mountPath}/_svartz/<id>/`; pass the vault's `mountPath` (`ctx.config.mountPath`) in the script's options.

## Routing

- A request reaches plugin `<id>` only when its path starts with `<base><mountPath>/_svartz/<id>/`, where `<base>` is the deployment base (`target.basePath` or SvelteKit's `paths.base`). The id must match a whole path segment.
- Every other path renders as usual and never reaches a plugin.
- An unknown id, or a handler that returns `undefined`, answers 404 with `{ "error": "not_found", "message": "…" }`.
- Svartz URLs end in a slash, and the handler always sees one. A request without one, such as `/_svartz/hello/ping`, is redirected with a 308 to `/_svartz/hello/ping/`; clients resend the method and body, and the query is kept. When a SvelteKit route in the app matches the path, SvelteKit applies that route's `trailingSlash` first, so a host app's default `'never'` serves `/_svartz/hello/ping` without a redirect and hands the handler `/_svartz/hello/ping/`.
- SvelteKit's CSRF check runs first: a cross-origin `POST`, `PUT`, `PATCH` or `DELETE` with a form content type (`application/x-www-form-urlencoded`, `multipart/form-data` or `text/plain`) answers 403, as does one without a content type on SvelteKit 3, unless its origin is in the app's `csrf.trustedOrigins`. A browser's same-origin `fetch` passes. On Node, tell SvelteKit the site's public origin with the `ORIGIN` environment variable, or `paths.origin`, which wins over it on SvelteKit 3.
- While prerendering, plugin paths answer 404 without running the plugin, so build-time env never reaches a handler. Notes may link to plugin URLs: the crawler skips them instead of failing the build, and writes no static page for them. Links to plugin pages under `/-/` are skipped too.

A plugin id that serves requests may hold only lowercase letters, digits and hyphens.

## Targets

A vault with an active server plugin needs a server target:

| `target.type` | Adapter | Output |
| --- | --- | --- |
| `cloudflare-workers` | `@sveltejs/adapter-cloudflare` | `.svartz/vaults/<id>/.svelte-kit/cloudflare/` |
| `cloudflare-pages` | `@sveltejs/adapter-cloudflare` | `.svartz/vaults/<id>/.svelte-kit/cloudflare/` |
| `node` | `@sveltejs/adapter-node` | `<outDir>/index.js`; run it with `node` |

Notes, lists and theme pages are still prerendered and served as static files. A `static` vault with a server plugin, or with a plugin page, fails the build, naming the vault and the plugin. A plugin that is `disabled`, or replaced by a same-id plugin without `server`, doesn't count.

A `host` vault uses the host app's adapter, which must not be `@sveltejs/adapter-static`, and the app adds `svartzHandle` to its hooks. See [server plugins in a host app](host-vaults.md#server-plugins).

`svartzHandle`, from the server-only module `virtual:svartz/server`, is the SvelteKit `handle` that routes plugin requests. The app Svartz ships uses it as its `handle`. The same module exports `svartzPage`, which the plugin page route's server `load` calls. Each vault's pair is built with `createServer` from `@svartz/core`; a host app's runs every host vault's in turn.

### Deploying to Cloudflare

A Cloudflare build writes its worker and static files to `.svartz/vaults/<id>/.svelte-kit/cloudflare/`. A `cloudflare-workers` build also writes the Worker's Wrangler config to `.svartz/vaults/<id>/wrangler.json`, from the vault's target: its `name` (the vault's id when unset), `routes`, bindings, `vars` and every other key but `type`. Its `main` and `assets.directory` point at the build's output, so a target can't set `main`. Relative paths in it resolve from the vault's directory. Each `cloudflare-workers` vault is its own Worker, so vaults in one config deploy to their own domains.

Deploy with the project's Wrangler:

```sh
npx wrangler deploy --config .svartz/vaults/<id>/wrangler.json                                   # cloudflare-workers
npx wrangler pages deploy .svartz/vaults/<id>/.svelte-kit/cloudflare --project-name <name>       # cloudflare-pages
```

Set secrets the same way, such as `npx wrangler secret put PRIVATE_HELLO_TOKEN --config .svartz/vaults/<id>/wrangler.json`.

## Signed-in readers

To know who sent a request or opened a page, add `@svartz/auth` to the vault and call `readAccount(request, context.env)` from `@svartz/auth/server`. See [Reader sign-in](auth.md).
