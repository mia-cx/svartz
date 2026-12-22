/**
 * The blank lines that wrapping text put beside a callout, so that taking the callout apart removes them again, and not
 * a blank line the author wrote: in the text they look alike. The editor keeps them whatever mode shows, and undo and
 * redo bring them back along with the text.
 */
import { invertedEffects } from "@codemirror/commands";
import { MapMode, StateEffect, StateField, type ChangeDesc, type Extension, type Text } from "@codemirror/state";

/** A blank line that wrapping put above or below a callout: a position in it, and its side of that callout. */
export interface Separator {
  readonly pos: number;
  readonly side: "above" | "below";
}

const moved = (separators: readonly Separator[], changes: ChangeDesc) => separators.map(({ pos, side }) => ({ pos: changes.mapPos(pos), side }));

/**
 * Whether the line at `pos` in `doc` still stands by itself after `changes`: the line breaks around it are there. Else
 * it is gone, and its position would point to another line, which may be the author's.
 */
function stands(doc: Text, pos: number, changes: ChangeDesc): boolean {
  const { from, to } = doc.lineAt(pos);
  const kept = (lineBreak: number) => changes.mapPos(lineBreak, 1, MapMode.TrackAfter) !== null;
  return (from === 0 || kept(from - 1)) && (to === doc.length || kept(to));
}

export const separatorsAdded = StateEffect.define<readonly Separator[]>({ map: moved });
/** Every one there was before a change, for undoing it. */
const separatorsRestored = StateEffect.define<readonly Separator[]>({ map: moved });

export const separators = StateField.define<readonly Separator[]>({
  create: () => [],
  update: (value, tr) => tr.effects.reduce(
    (all, effect) => (effect.is(separatorsRestored) ? effect.value : effect.is(separatorsAdded) ? [...all, ...effect.value] : all),
    tr.docChanged ? moved(value.filter(({ pos }) => stands(tr.startState.doc, pos, tr.changes)), tr.changes) : value,
  ),
});

/** Keeps {@link separators}, through undo and redo too. */
export const keepSeparators: Extension = [
  separators,
  invertedEffects.of((tr) => {
    const before = tr.startState.field(separators);
    const added = tr.effects.some((effect) => effect.is(separatorsAdded) || effect.is(separatorsRestored));
    return added || (tr.docChanged && before.length > 0) ? [separatorsRestored.of(before)] : [];
  }),
];
