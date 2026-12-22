/**
 * What a page's properties say about who may see it. Everything that asks reads it here: the build, page history, the
 * on-site editor's server and the themes. Read directly, `private: yes` is text and not `true`, and the page is public.
 */

/** The properties read here, spelled as documented. */
const KEYS = ["private", "draft", "publish", "hidden", "encrypted", "hide_locked", "password_group"] as const;
type AccessKey = (typeof KEYS)[number];

const YES = new Set(["true", "yes", "on", "1"]);
const NO = new Set(["false", "no", "off", "0"]);

/** `Private`, `hide-locked` and `passwordGroup` mean what their documented spellings do, as in Obsidian. */
const plain = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]+/g, "");
const DOCUMENTED: ReadonlyMap<string, AccessKey> = new Map(KEYS.map((key) => [plain(key), key]));

/** The property `name` means, as documented, when it says who may see a page, however it is spelled. */
export const accessKeyOf = (name: string): AccessKey | undefined => DOCUMENTED.get(plain(name));

/** Whether a property called `name` says who may see a page, however it is spelled. */
export const isAccessKey = (name: string): boolean => accessKeyOf(name) !== undefined;

/** A yes or no as people write it, quoted or not. `undefined` when blank, `"unclear"` for anything else. */
export function yesOrNo(value: unknown): boolean | "unclear" | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "object") return "unclear";
  const word = String(value).trim().toLowerCase();
  if (!word) return undefined;
  return YES.has(word) || (NO.has(word) ? false : "unclear");
}

/** A property that is neither a yes nor a no. It is read as the answer that shows the page to fewer people. */
export interface UnclearAccess {
  /** As documented. */
  readonly key: Exclude<AccessKey, "password_group">;
  /** As the page spells it. */
  readonly name: string;
  readonly value: unknown;
}

export interface PageAccess {
  /** Never published: `private`, or a `publish` that isn't a yes. */
  readonly private: boolean;
  /** Held back until a publication date releases it. */
  readonly draft: boolean;
  /** Published, but left out of feeds, sitemaps and `llms.txt`: `hidden` or `encrypted`. */
  readonly unlisted: boolean;
  /** Says it is `encrypted`, which protects nothing: only a password group does. */
  readonly encrypted: boolean;
  /** Asks for a password, whether or not it names a group the site has. */
  readonly protected: boolean;
  /** What `password_group` holds, once for each spelling the page has of it. */
  readonly groups: readonly unknown[];
  /** Whether public lists leave the protected page out: `hide_locked`. */
  readonly hideLocked: boolean;
  readonly unclear: readonly UnclearAccess[];
}

/**
 * Reads who may see a page from its frontmatter. When in doubt, fewer people may. `publishedField` is the field a vault
 * takes publication dates from: called `publish`, only its no is an answer here.
 */
export function pageAccess(properties: Readonly<Record<string, unknown>> | undefined, publishedField?: string): PageAccess {
  const said = new Set<string>();
  const unclear: UnclearAccess[] = [];
  const groups: unknown[] = [];
  for (const [name, value] of Object.entries(properties ?? {})) {
    const key = accessKeyOf(name);
    if (!key || value === undefined) continue;
    if (key === "password_group") {
      groups.push(value);
      continue;
    }
    const answer = yesOrNo(value);
    if (key === "publish" && name === publishedField && answer !== false) continue;
    if (answer === "unclear") unclear.push({ key, name, value });
    // `publish` is the one where a no keeps the page out.
    if (answer === "unclear" || answer === (key !== "publish")) said.add(key);
  }
  return {
    private: said.has("private") || said.has("publish"),
    draft: said.has("draft"),
    unlisted: said.has("hidden") || said.has("encrypted"),
    encrypted: said.has("encrypted"),
    protected: groups.length > 0 || said.has("hide_locked"),
    groups,
    hideLocked: said.has("hide_locked"),
    unclear,
  };
}
