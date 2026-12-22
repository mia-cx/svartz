import { describe, expect, it } from "vitest";
import { isAccessKey, pageAccess } from "../src";

const YES = [true, "true", "True", " TRUE ", "yes", "Yes", "on", 1, "1"];
const NO = [false, "false", "FALSE", "no", "No", "off", 0, "0"];
const BLANK = [undefined, null, "", "  "];
const UNCLEAR = ["maybe", "y", 2, [true], [], {}, new Date(0), "yes, for now"];

describe("who may see a page", () => {
  it.each([["private", "private"], ["draft", "draft"], ["hidden", "unlisted"], ["encrypted", "unlisted"], ["hide_locked", "hideLocked"]] as const)(
    "takes only a no or a blank in `%s` for a no, and names what is neither",
    (key, asked) => {
      for (const value of YES) expect([value, pageAccess({ [key]: value })[asked]]).toEqual([value, true]);
      for (const value of [...NO, ...BLANK]) expect([value, pageAccess({ [key]: value })[asked]]).toEqual([value, false]);
      for (const value of UNCLEAR) expect(pageAccess({ [key]: value })).toMatchObject({ [asked]: true, unclear: [{ key, name: key, value }] });
      expect([...YES, ...NO, ...BLANK].flatMap((value) => pageAccess({ [key]: value }).unclear)).toEqual([]);
    },
  );

  it("keeps a page private when `publish` is anything but a yes or blank", () => {
    for (const value of [...NO, ...UNCLEAR]) expect([value, pageAccess({ publish: value }).private]).toEqual([value, true]);
    for (const value of [...YES, ...BLANK]) expect([value, pageAccess({ publish: value }).private]).toEqual([value, false]);
  });

  it("asks for a password as soon as the page names a group, even a blank one, or hides itself while locked", () => {
    expect(pageAccess({ password_group: "staff" })).toMatchObject({ protected: true, groups: ["staff"] });
    expect(pageAccess({ password_group: null })).toMatchObject({ protected: true, groups: [null] });
    expect(pageAccess({ hide_locked: "yes" })).toMatchObject({ protected: true, groups: [] });
    expect(pageAccess({ hide_locked: "no" }).protected).toBe(false);
  });

  it("reads a property however its name is spelled, and the strictest of two", () => {
    expect(pageAccess({ Private: true, "Password-Group": "staff", hideLocked: true })).toMatchObject({ private: true, groups: ["staff"], hideLocked: true });
    expect(pageAccess({ passwordGroup: "a", password_group: "b" }).groups).toEqual(["a", "b"]);
    expect(pageAccess({ private: false, PRIVATE: "yes" }).private).toBe(true);
    expect(pageAccess({ published: false, "private room": true, drafts: true })).toEqual(pageAccess(undefined));
    expect(["Hidden", "hide locked", "published_at", "status"].map(isAccessKey)).toEqual([true, true, false, false]);
  });
});
