/**
 * The last look at everything an import writes down, right before it's written. What the converter does with titles,
 * links and summaries reads better, but it can miss a spelling, and git keeps what it's given. This knows exactly which
 * addresses may not get through, so it needs to know nothing about where in a commit or note it's looking.
 */
import { ORIGIN_FIELD } from "./frontmatter";
import { dropAddresses } from "./links";
import type { NewCommit } from "./repository";

/** Something the gate took out, for the report. */
export interface Caught {
  /** The address of someone who edited without an account, or a link that has to go. */
  readonly kind: "address" | "link";
  readonly place: "text" | "name" | "message" | "author";
  /** The note it was in, when that says where. */
  readonly file?: string;
}

export interface GateRules {
  /** Takes the addresses of the wiki's anonymous editors out of a text. */
  readonly withoutKnown: (text: string) => string;
  /** Whether an address has to go. */
  readonly refuses: (url: string) => boolean;
  /** The files the vault has, whose names are taken. */
  readonly files: Iterable<string>;
}

export class LastGate {
  readonly caught: Caught[] = [];
  /** The name each file got in place of its own. */
  private readonly renamed = new Map<string, string>();
  private readonly taken: Set<string>;

  constructor(private readonly rules: GateRules) {
    this.taken = new Set([...rules.files].map((file) => file.toLowerCase()));
  }

  /** The name a file may have. It's the same one each time, and no other file's. */
  file(file: string): string {
    const known = this.renamed.get(file);
    if (known !== undefined) return known;
    const clean = this.rules.withoutKnown(file);
    if (clean === file) return file;
    this.caught.push({ kind: "address", place: "name" });
    let free = clean;
    for (let copy = 2; this.taken.has(free.toLowerCase()); copy++) free = clean.replace(/(\.[^./]+)?$/, (ending) => ` (${copy})${ending}`);
    this.taken.add(free.toLowerCase());
    this.renamed.set(file, free);
    return free;
  }

  content(content: string, file: string): string {
    const anonymous = this.rules.withoutKnown(content);
    if (anonymous !== content) this.caught.push({ kind: "address", place: "text", file: this.file(file) });
    // The edit a note comes from is an address the importer wrote itself.
    const [, start = "", origin = "", rest = anonymous] = new RegExp(`^(---\\n(?:(?!---\\n).*\\n)*?)(${ORIGIN_FIELD}: .*\\n)([\\s\\S]*)$`).exec(anonymous) ?? [];
    const clean = dropAddresses(start, this.rules.refuses) + origin + dropAddresses(rest, this.rules.refuses);
    if (clean !== anonymous) this.caught.push({ kind: "link", place: "text", file: this.file(file) });
    return clean;
  }

  commit(commit: NewCommit): NewCommit {
    const { withoutKnown, refuses } = this.rules;
    const person = ({ name, email }: NewCommit["author"]) => {
      const clean = withoutKnown(name);
      if (clean === name && withoutKnown(email) === email) return { name, email };
      this.caught.push({ kind: "address", place: "author" });
      // The mailbox spells the name too, without its dots.
      return { name: clean, email: withoutKnown(email.replace(/\+[^@]*(?=@)/, "")) };
    };
    const [subject = "", ...trailers] = commit.message.split("\n");
    const kind = withoutKnown(subject) !== subject ? "address" : dropAddresses(subject, refuses) !== subject ? "link" : undefined;
    if (kind) this.caught.push({ kind, place: "message" });
    return {
      ...commit, author: person(commit.author), committer: person(commit.committer),
      message: [kind ? "Edit an article" : subject, ...trailers.map((line) => {
        const file = commit.changes.find((change) => line.endsWith(` ${change.file}`))?.file;
        return withoutKnown(file === undefined ? line : line.slice(0, -file.length) + this.file(file));
      })].join("\n"),
      changes: commit.changes.map(({ file, content }) =>
        ({ file: this.file(file), content: content === undefined ? undefined : this.content(content, file) })),
    };
  }
}
