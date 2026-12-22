---
"@svartz/auth": minor
---

Moderators can delete a group, and admins a role, from the dashboard. Each first lists what goes with it (members, invitations, links, grants, the reputation threshold) and asks. The audit log and everyone's reputation stay. Deleting a group takes `auth:group-links:write` on the whole site, and `auth:grants:write` there too when the group holds grants. Deleting a role takes `auth:grants:write` on the whole site, and a role someone earned through reputation only an admin can delete.
