import { expect, it } from "vitest";
import { wasPublic } from "../src/render";

it("shows a revision only when the build would have published it unprotected", () => {
  const note = (...fields: string[]) => ["---", ...fields, "---", "Body."].join("\n");

  for (const markdown of ["Body.", note("title: Plans"), note("# only a comment")]) expect(wasPublic(markdown)).toBe(true);
  for (const field of ["draft: true", "private: true", "private: yes", "draft: maybe", "publish: no", "password_group: team", "Password-Group: team"]) expect(wasPublic(note(field))).toBe(false);
  // The build refuses these, so nothing says the author meant them to be public.
  for (const markdown of [note("title: [unclosed", "private: true"), note("title: Plans", "----", "private: true"), "---\nprivate: true\nBody."]) {
    expect(wasPublic(markdown)).toBe(false);
  }
});
