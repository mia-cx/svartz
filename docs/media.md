# Uploads

`@svartz/plugin-media` stores the images, GIFs, videos and PDFs people upload in a Cloudflare R2 bucket and serves them from the site. They stay out of git, so they never bloat the repository, and taking one down never means rewriting history.

The package is private until its npm release; it ships in this repository's workspace.

```ts
import { defineConfig } from "@svartz/config";
import { auth } from "@svartz/auth";
import { media } from "@svartz/plugin-media";

export default defineConfig({
  version: "1.0.0",
  vaults: [{
    id: "wiki",
    path: "vault",
    target: {
      type: "cloudflare-workers",
      d1_databases: [{ binding: "SVARTZ_DB", database_name: "wiki", database_id: "<id>" }],
      r2_buckets: [{ binding: "MEDIA", bucket_name: "wiki-media" }],
    },
    plugins: [
      auth({ providers: { github: { clientId: "Iv23liExample", clientSecret: { env: "PRIVATE_GITHUB_CLIENT_SECRET" } } } }),
      media({ bucket: { env: "MEDIA" } }),
    ],
  }],
});
```

Create the bucket with `wrangler r2 bucket create wiki-media`. Keep it private: a public bucket or a custom domain on it would serve files the site has taken down.

The vault needs `auth` with the [accounts database](auth.md#the-accounts-database) bound as `SVARTZ_DB`, and a Cloudflare target. The build fails, naming the vault, without `auth` or on a `node` target; without either binding, requests answer 503 and name the one that's missing. The plugin creates its tables in the accounts database on first use, all starting with `media_`.

A file is recorded once in the accounts database, so taking it down reaches every vault that shares it, in one app or several. Vaults can share a bucket or have one each, whatever their bindings are called. With a bucket each, a file has to be uploaded to every vault that shows it.

The plugin writes one small object of its own to each bucket, `svartz-bucket-id`, which is how the database tells buckets apart. Leave it there: without it the bucket counts as a new one, and its files answer 404 until they're uploaded again. Copying a whole bucket to a new one takes it along, so the files keep working when you move. Retire the old bucket then: both have the same id, so a takedown deletes a file from only one of them. A second site that shares the accounts database needs an empty bucket of its own, not a copy.

| Option | Value |
| --- | --- |
| `bucket` | The R2 binding, such as `{ env: "MEDIA" }`. Required. |
| `limits` | The largest file of each kind an account may upload, by role. See [limits](#limits). |
| `uploadsPerHour` | Uploads each account may send per clock hour. Default 60. Every attempt counts, refused ones included. |

## In a note

| Written | Shows |
| --- | --- |
| `![A mural](media:<hash>.png#1200x800)` | The image. |
| `![[media:<hash>.png#1200x800\|A mural]]` | The same, as an Obsidian embed. |
| `![The making of](media:<hash>.mp4)` | A video that plays in the page. |
| `![The report](media:<hash>.pdf)` | A link that downloads the file. |
| `[Full size](media:<hash>.png)` | A link to the file. |
| `[![The report](media:<hash>.pdf)](https://example.com)` | The words, as the link around them. |

`<hash>` is the file's SHA-256 in lowercase hex. `#1200x800` is an image's size in pixels, which the page reserves so nothing moves when the image loads. An upload's answer includes the size in its `reference`, so whatever inserts that reference gets it. A reference without the size works too, but reserves no space: pages are built ahead of time, with no database to ask.

The build, the editor's Split preview, Live Preview and Rich text all show references alike. In a page's [Markdown copy](discovery.md#markdown-for-llm-agents), videos and PDFs are links. An embed in code, in raw HTML or behind a backslash stays as written.

A note's `socialImage`, `image` and `cover` take `media:<hash>.png` as well, and so do the wiki theme's infobox `image` and a page type's `media` fields, which show images only. In a `.svx` note, only the Markdown forms work, not raw HTML.

A theme or plugin that takes a file in its own field reads it with `parseMediaReference` from `@svartz/plugins/media`, which gives the file's kind and size, and `assetHref` from `@svartz/ui`, which gives its URL.

## File types

A file's type is read from its bytes. Its name and the `Content-Type` it was sent with don't count.

| Type | Kind | Served |
| --- | --- | --- |
| PNG, JPEG, GIF, WebP, AVIF | `image` | In the page |
| MP4, WebM | `video` | In the page, by range, so players can seek |
| PDF | `file` | As a download |
| SVG, HTML, everything else | | Refused |

SVG and HTML can run scripts, and uploads are served from the site's own origin, where a script could act as whoever opens it. QuickTime (`.mov`) and HEIC are refused because not every browser shows them. An image over 16,384 pixels on a side is refused too, and so is one whose size isn't in its first 16 MB.

Every file is served with `X-Content-Type-Options: nosniff` and a `Content-Security-Policy` that allows no scripts, so a file with HTML hidden inside stays an image.

Files are stored exactly as they were sent. A photo keeps its camera data, which can include the GPS position it was taken at. The editor's upload removes it before sending ([#485](https://github.com/mia-cx/svartz/issues/485), not built yet); a file sent any other way keeps it.

## Limits

`limits` maps a role to the largest file of each kind it may upload, in megabytes. `signed-in` is every account. The default:

```ts
media({
  bucket: { env: "MEDIA" },
  limits: {
    "signed-in": { image: 10 },
    editors: { video: 50, file: 20 },
  },
});
```

A kind a role doesn't list, it can't upload. An account gets the largest limit any of its roles gives, and an admin the largest any role has. Naming a role replaces that role's default and leaves the others. Create roles such as `editors` in [People & permissions](auth.md#people--permissions).

Cloudflare caps a request's body by plan, at 100 MB on Free and Pro, whatever the limits here say.

## Permission

| Permission | Allows | Default |
| --- | --- | --- |
| `media:uploads:write` | Uploading files, within the account's limits | `signed-in` |
| `media:uploads:delete` | Taking files down, and allowing them again | Nobody but admins |

Both are checked on the vault. Guests can't upload, since a file belongs to an account. Taking files down is [administrative](auth.md#grants), so owning a page never gives it. A file has one record for the whole site, so host vaults that share accounts share its takedown: someone who may take files down on one takes them down on all.

## Taking a file down

With [`@svartz/plugin-moderation`](moderation.md) on the vault, readers report a file from **Report** on the page that shows it, and a moderator removes it from the report. From the next request on:

- Its address answers 410, wherever it was cached, with no deploy.
- Pages show **Image removed** or **Video removed** in the space it had, in the text and in an infobox alike.
- Uploading the same file is refused. Changing a single byte makes another file, so this stops a repeat, not a determined person.
- The audit log has `media:file:remove` on `media:<hash>.<extension>`, with no picture and no link to one.

The database is changed first, in one transaction with the audit entry, and then the bytes are deleted from every bucket the app's vaults keep uploads in. Another Worker that shares the accounts database deletes the copies in its own buckets, the next time it answers for uploads. When that fails, the takedown stands and the report says the stored copy is still being deleted. The site tries again on requests for uploads, at most once a minute, and whenever the removed file itself is asked for. Until then the copy sits in a private bucket that nothing serves.

A takedown can't be undone, since the bytes are gone. **Allow image again** on the report, open or closed, lifts the refusal: the file can be uploaded again, and its address answers 404 until it is. A vault with a bucket of its own shows it once it's uploaded there. The audit log records it as `media:file:allow`.

Suspending an account leaves its uploads up.

## Caching

Files are served with `Cache-Control: private, no-cache` and an `ETag`. A browser keeps the bytes but asks the site before each use, and the site answers 304 from one database read, without touching R2. No shared cache keeps a copy.

They aren't `immutable`, though a file's bytes never change, because whether the site still shows it can. An immutable file taken down would stay in every browser that had seen it, and in Cloudflare's cache on SvelteKit 2 sites, for as long as a year. Asking each time is what makes a takedown work on the next request, wherever the file was cached. Don't add a Cloudflare cache rule that overrides these headers for `/_svartz/media/`.

A file is served only while the database says so, which is what a [takedown](#taking-a-file-down) changes.

## Routes

Under `<base><mount>/_svartz/media/`. Failures answer `{ error, message }`, where `message` is written for the reader.

| Route | Does |
| --- | --- |
| `PUT <hash>/` | Stores the request's body and answers `{ media }`: 201, or 200 when the site already knew the file. |
| `GET <hash>.<extension>/` | Serves the file, whole or by range. For one taken down, a 410: a picture that says so where a page shows it, words where a reader opens it, JSON otherwise. |
| `POST <hash>.<extension>/remove/` | A form post: takes the file down and redirects to `returnTo`, or to `pendingTo` when its bytes couldn't be deleted yet. |
| `POST <hash>.<extension>/allow/` | A form post: lets a file taken down be uploaded again, and redirects to `returnTo`. |

`<hash>` is the SHA-256 of the file being sent. Naming it first lets the site answer for a file it already has without reading it, and lets R2 check the bytes as they stream in, so a large video never sits in the Worker's memory. In a browser:

```ts
const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const response = await fetch(`${base}${mountPath}/_svartz/media/${hash}/`, { method: "PUT", body: file });
const { media } = await response.json();
// media: { reference, name, type, bytes, width?, height? }
```

| Status | `error` | When |
| --- | --- | --- |
| 400 | `wrong_hash`, `empty` | The bytes aren't the file the address names, or there are none. |
| 401 | `signed_out` | Nobody is signed in, or their account is suspended. |
| 403 | `cross_origin` | The `Origin` header is missing or names another site. |
| 403 | `forbidden`, `type_not_allowed` | The account lacks the permission, or none of its roles may upload this kind. |
| 404 | `not_found` | A file the site doesn't have. |
| 410 | `removed` | The file was taken down. |
| 411 | `length_required` | No `Content-Length`. |
| 413 | `too_large` | The file is over the account's limit, which `message` names. |
| 415 | `unsupported_type` | Not one of the types above, or an image whose size can't be read. |
| 429 | `rate_limited` | The account has spent its uploads for the hour. `Retry-After` says when to try again. |
| 503 | `misconfigured` | A binding is missing. |

## From a script

A script has no browser session, so it stores files with the site's bindings instead of through the route. `storeUpload` makes every check the route makes on the file itself:

```ts
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { storeUpload } from "@svartz/plugin-media/server";
import { getPlatformProxy } from "wrangler";

const { env, dispose } = await getPlatformProxy({ configPath: "wrangler.json" });
const file = await readFile("mural.png");
const result = await storeUpload({ database: env.SVARTZ_DB, bucket: env.MEDIA }, {
  hash: createHash("sha256").update(file).digest("hex"),
  bytes: file.byteLength,
  body: new Blob([file]).stream(),
  uploader: "<account id>",
  limits: { image: 10, video: 50, file: 20 },
});
if (result.refused) console.warn(result.refused, result.message);
else console.log(result.media.reference, result.created ? "stored" : "already there");
await dispose();
```

The bindings are local unless the Wrangler config marks them `remote: true`.

## From an imported wiki

`svartz import <wiki> --files site` stores a MediaWiki wiki's files here, as [Import a wiki](https://svartz.dev/guides/import-wiki/) describes. It opens the vault's bucket and accounts database through Wrangler, in a config of its own that marks those two `remote: true` and holds nothing else, so nobody copies a token or a bucket's name. `--files local` opens the ones `svartz dev` keeps on the computer.

An imported file has no account: its uploader is `import:` and the wiki's host, and a report about it names nobody. Moderators take it down like any other. It may be as large as the largest file any role may upload.

The importer asks for this storage through `importStorage(storage, limits)` from `@svartz/plugin-media/server`.
