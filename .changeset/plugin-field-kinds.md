---
"@svartz/core": minor
"@svartz/vite": minor
"@svartz/theme-minimal": minor
"@svartz/theme-wiki": minor
---

Plugins can add field kinds to the wiki's page types. A plugin's `fieldKinds` names a file that reads the value and a Svelte component that shows it, and both can live in the site's own repository. Two plugins that register one kind, or one that takes a built-in kind's name, fail the build by name.

A build that fails in a plugin now prints each plugin's error, not only the stage it failed in. A build also fails when browser code imports a plugin's server module.
