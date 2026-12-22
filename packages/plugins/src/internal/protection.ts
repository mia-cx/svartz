/** How a note's frontmatter asks for password protection, for the build and for a server about to write a note. */
import { pageAccess, type ProcessedFile } from "@svartz/core";

/**
 * The protection `frontmatter` asks for from one of the site's `groups`, or none. Throws what is wrong with it, as the
 * rest of a sentence about the page: publishing the page without the protection it asks for would show it to everyone.
 */
export function requestedProtection(
  frontmatter: Readonly<Record<string, unknown>> | undefined,
  groups: readonly string[],
): ProcessedFile["protection"] {
  const access = pageAccess(frontmatter);
  if (!access.protected) return undefined;
  const { groups: [group, ...others], hideLocked: hidden } = access;
  if (group === undefined) throw new Error("sets hide_locked without a password_group");
  if (typeof group !== "string" || group.trim() !== group || group.length === 0) {
    throw new Error("needs the name of a password group in password_group");
  }
  if (others.some((other) => other !== group)) throw new Error("names two password groups");
  if (!groups.includes(group)) throw new Error(`names the password group "${group}", which this site doesn't have`);
  return { group, hidden };
}
