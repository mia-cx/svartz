# `@svartz/plugin-media`

Images, GIFs, videos and PDFs people upload to the site, stored in Cloudflare R2 instead of git. A file is stored once under its own SHA-256, checked against its real type, and served from the site. Needs `@svartz/auth` with accounts on the same vault.

```ts
import { auth } from "@svartz/auth";
import { media } from "@svartz/plugin-media";

plugins: [auth({ providers: { … } }), media({ bucket: { env: "MEDIA" } })]
```

A note shows an upload with `![A mural](media:<hash>.png#1200x800)`.

Setup, limits, permissions, file types and caching: [docs/media.md](../../docs/media.md).
