---
"@svartz/plugin-history": minor
"@svartz/plugin-submissions": minor
---

A moderator can revert a page to any of the 1,000 changes its history lists, up from the latest 100. Each account's reverts are now limited by the submissions plugin's `guard.rateLimit` (10 an hour by default), counted apart from its saves and reviews; raise it if moderators clean up more than that. Reverted edits lose the reputation they earned even when the site's database fails right after the revert lands.
