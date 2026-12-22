---
"svartz": minor
---

`svartz import <wiki> --files site` brings the files that articles show or link to into the site's own storage, so pages and their older versions keep their pictures when the wiki closes. It finds the storage in the site's config, says how many files there are, how large and which don't fit before it uploads any, and goes on after an interruption. A File credits note names who uploaded each one. `--files local` tries it with the storage `svartz dev` uses.
