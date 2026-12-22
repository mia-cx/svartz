import type { PermissionDeclaration } from "@svartz/core";

/** Upload files to the site. Every signed-in account may, within its limits, unless a grant says otherwise. */
export const WRITE_UPLOADS = "media:uploads:write";

/** Take a file down everywhere, and allow one that was taken down to be uploaded again. */
export const DELETE_UPLOADS = "media:uploads:delete";

/** What the plugin declares to `auth`, which collects it at build time and checks it with `can()`. */
export const PERMISSIONS = [
  {
    slug: WRITE_UPLOADS,
    name: "Upload files",
    description: "Upload images and other files, of the types and sizes the site allows the account's roles.",
    defaults: { "signed-in": "allow" },
  },
  {
    slug: DELETE_UPLOADS,
    name: "Remove uploaded files",
    description: "Remove uploaded files from the whole site, and allow removed files to be uploaded again.",
    administrative: true,
  },
] as const satisfies readonly PermissionDeclaration[];
