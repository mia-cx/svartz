---
"@svartz/plugins": patch
"@svartz/plugin-submissions": patch
---

A stray line such as `----` in a note's frontmatter now stops the build and names the note. Svartz used to ignore every field below it, so a note with `private: true` there was published. Page history no longer shows a revision whose frontmatter can't be read.
