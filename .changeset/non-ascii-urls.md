---
"@svartz/plugins": patch
"@svartz/vite": patch
"@svartz/ui": patch
"svartz": patch
---

Vaults with non-ASCII titles and bare URLs in Chinese or Japanese prose now build. An alias of a page such as `常青笔记` redirects to its encoded URL instead of failing the build. A bare URL followed by full-width punctuation, as in `http://localhost:9090，然后`, links to the URL alone.
