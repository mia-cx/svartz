/** Refuses what would stop the site's next build, and so keep everyone's edits from being published. */
import { extractFrontmatter, requestedProtection } from "@svartz/plugins/routes";
import { SubmissionError } from "./errors";

/**
 * Throws what to change in `markdown` when the build would fail on its properties. It fails on those that decide who may
 * read a page, since a guess could publish a private one; other mistakes only give a warning there. `passwordGroups`
 * are the names of the site's.
 */
export function assertBuildable(markdown: string, passwordGroups: readonly string[]): void {
  let frontmatter: Record<string, unknown> | undefined;
  try {
    ({ frontmatter } = extractFrontmatter(markdown));
  } catch {
    throw new SubmissionError("unreadable_properties", 400, "The page's properties can't be read. Check the lines between the two ---.");
  }
  try {
    requestedProtection(frontmatter, passwordGroups);
  } catch (error) {
    throw new SubmissionError("invalid_protection", 400, `This page ${(error as Error).message}. Change that in its properties.`);
  }
}
