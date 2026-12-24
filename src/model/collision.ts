/**
 * The conflict rule, and where to draw the result.
 *
 * Git merges by diffing each side against their common ancestor. Two edits conflict when
 * the ancestor lines they replace overlap *or touch*, unless both sides made exactly the
 * same edit. Nothing here guesses at that: the hunks come from git's own diff, run the way
 * its merge runs it, and the test suite holds the answers to real merges by the thousand.
 */

import type { Hunk, Severity } from '../core/types.js';

/** How close somebody's edit can come to yours before it is worth pointing out. */
const NEAR_LINES = 3;

export interface Placed {
  hunk: Hunk;
  severity: Severity;
  distance: number;
  /** Where it falls in your copy. */
  line: number;
  end: number;
}

/**
 * Judge and place somebody else's edits to a file.
 *
 * `theirs` and `yours` are both measured from the ancestor the two of you share. `mine` is
 * the part of `yours` that you wrote. The rest landed upstream after their branch started: it
 * is in your copy and moves things around in it, but its conflicts are not yours to resolve.
 *
 * Edits you already have are left out, because there is nothing to say about them.
 */
export function compare(
  theirs: readonly Hunk[],
  yours: readonly Hunk[],
  mine: readonly Hunk[]
): Placed[] {
  return without(theirs, yours).map((hunk) => {
    // Hunks are in order and never touch each other, so the nearest is one of these two.
    const next = search(mine, (own) => own.end >= hunk.start);
    const rivals = [mine[next], mine[next - 1]].filter((rival) => rival !== undefined);
    const distance = Math.min(...rivals.map((rival) => gap(hunk, rival)));
    const severity = distance === 0 ? 'collision' : distance <= NEAR_LINES ? 'near' : 'ambient';

    let { line, end } = place(hunk, yours);
    if (severity === 'collision' && line === end) {
      // They inserted lines, or changed ones you deleted, so nothing of theirs has a line
      // here. What collides with it does.
      const rival = rivals.find((candidate) => gap(hunk, candidate) === 0) as Hunk;
      ({ at: line, to: end } = rival);
    }
    return { hunk, severity, distance, line, end };
  });
}

/** The edits in one list that are not in the other as well. */
export function without(edits: readonly Hunk[], others: readonly Hunk[]): Hunk[] {
  const byStart = new Map(others.map((edit) => [edit.start, edit]));
  return edits.filter((edit) => {
    const twin = byStart.get(edit.start);
    return !twin || !sameEdit(edit, twin);
  });
}

/** Lines between two edits in the ancestor; 0 when they overlap or touch. */
function gap(a: Hunk, b: Hunk): number {
  return Math.max(0, b.start - a.end, a.start - b.end);
}

/** Did both sides make exactly this edit? Git takes it once and moves on. */
function sameEdit(a: Hunk, b: Hunk): boolean {
  return (
    a.start === b.start &&
    a.end === b.end &&
    a.unterminated === b.unterminated &&
    a.added.length === b.added.length &&
    a.added.every((line, index) => line === b.added[index])
  );
}

/** Index of the first hunk to pass, given that every hunk after it passes too. */
function search(hunks: readonly Hunk[], passes: (hunk: Hunk) => boolean): number {
  let low = 0;
  let high = hunks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (passes(hunks[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** Where an edit made to the ancestor falls in your copy. */
function place(hunk: Hunk, yours: readonly Hunk[]): { line: number; end: number } {
  const line = position(hunk.start, yours, 'at');
  if (hunk.start === hunk.end) return { line, end: line };
  return { line, end: Math.max(line, position(hunk.end - 1, yours, 'to')) };
}

/**
 * Where an ancestor line is in your copy: its first line for `at`, just past it for `to`.
 * A line you replaced resolves to the matching edge of whatever replaced it.
 */
function position(line: number, yours: readonly Hunk[], edge: 'at' | 'to'): number {
  const index = search(yours, (hunk) => hunk.end > line);
  const covering = yours[index];
  if (covering && covering.start <= line) return covering[edge];
  const before = yours[index - 1];
  const moved = before ? before.to - before.end : 0;
  return line + moved + (edge === 'to' ? 1 : 0);
}
