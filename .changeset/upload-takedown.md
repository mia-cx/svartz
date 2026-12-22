---
"@svartz/core": minor
"@svartz/plugin-moderation": minor
---

Readers can report an uploaded image, video or PDF from **Report** on the page that shows it, on a vault with `@svartz/plugin-media`, which ships in a later release. Moderators see who uploaded it and which pages use it, look at it only if they choose to, and remove it from the whole site at once. A removed file can be allowed again from the same report.

A server plugin can offer functions to the vault's other plugins as `provides`, which they read with `context.provided(id)`, so neither has to depend on the other. `sameSitePath` in `@svartz/core` checks a form's `returnTo`.
