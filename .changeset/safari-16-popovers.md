---
"@svartz/auth": minor
"@svartz/plugin-annotations": patch
"@svartz/plugin-moderation": patch
---

Signing in, commenting on a passage and reporting work in Safari 16. Comments didn't load there at all, and the sign-in and report dialogs could fail to open. Cards, the toolbar and the comment form look and behave the same as in newer browsers, from the keyboard too.

Plugin authors: `keepPopovers(opener)` from `@svartz/auth/browser` remembers the popovers a control sits in before a modal dialog hides them, and returns a function that opens them again. An open comment card, toolbar or form now has `data-open`; style that instead of `:popover-open`, which makes Safari 16 drop the rule.
