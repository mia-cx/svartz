---
"@svartz/plugins": patch
"@svartz/plugin-submissions": patch
"@svartz/plugin-history": patch
---

A stray line such as `----` in a note's frontmatter now stops the build, which names the note and the line. Svartz used to ignore every field below it, so a note with `private: true` there was published. Page history no longer shows a revision whose frontmatter can't be read, and saving such a note opens a pull request instead of breaking the site's build.

`extractFrontmatter` from `@svartz/plugins/routes` throws when a note's frontmatter can't be read, where it used to answer without fields.
