import { Facet } from "@codemirror/state";
import type { PageForms } from "@svartz/core";

/** The forms the site's theme has for its page types, and where the editor asks for the site's pages. */
export interface SiteForms {
  readonly forms: PageForms;
  readonly endpoint: string;
  /** Whether the panel offers the page's type. A new page's is picked beside its title. */
  readonly picksType: boolean;
}

/** {@link SiteForms} for the properties panel; none on a site without page types. */
export const siteForms = Facet.define<SiteForms, SiteForms | undefined>({ combine: (values) => values[0] });

/** Tells a field the reader tried to save, so that it says what it lacks. */
export const ASK = "svartz-submissions-ask";
