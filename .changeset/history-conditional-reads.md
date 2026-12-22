---
"@svartz/plugin-submissions": minor
"@svartz/plugin-history": patch
---

Opening a page's history no longer costs one of GitHub's hourly requests when nothing changed: the site keeps the list with GitHub's ETag and asks whether it still holds.
