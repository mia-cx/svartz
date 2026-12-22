/** How large a file of each kind an account may upload, by the roles it holds. */
import { ADMIN_ROLE } from "@svartz/auth/server";
import type { Limited } from "./refusals";

/**
 * The largest file of each kind, in megabytes of 1,048,576 bytes. A kind left out can't be uploaded. `video` is MP4;
 * `webm` is for WebM videos, which the editor doesn't clean of where and with what they were filmed.
 */
export type KindLimits = { readonly [Kind in Limited]?: number };

/** {@link KindLimits} by role name; `signed-in` is every account. */
export type RoleLimits = Readonly<Record<string, KindLimits>>;

/** What each role may upload unless the `limits` option says otherwise: everyone images and GIFs, editors MP4s and PDFs too. */
export const DEFAULT_LIMITS: RoleLimits = { "signed-in": { image: 10 }, editors: { video: 50, file: 20 } };

/** An account gets the largest limit any of its roles gives; `admin` gets the largest any role has. */
export function limitsFor(roles: readonly string[], limits: RoleLimits): KindLimits {
  const held = roles.includes(ADMIN_ROLE)
    ? Object.values(limits)
    : ["signed-in", ...roles].flatMap((role) => (Object.hasOwn(limits, role) ? [limits[role]!] : []));
  const largest: { -readonly [Kind in Limited]?: number } = {};
  for (const [kind, limit] of held.flatMap((each) => Object.entries(each) as [Limited, number][])) {
    largest[kind] = Math.max(largest[kind] ?? 0, limit);
  }
  return largest;
}
