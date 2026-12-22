---
"@svartz/plugin-submissions": patch
---

In Rich text, taking a callout out of another one no longer pulls the next line of the page into the outer callout. The editor also remembers which blank lines it added around a callout after a switch to another mode, and after undo and redo, so removing the callout takes them out again.
