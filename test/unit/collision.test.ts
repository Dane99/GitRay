/**
 * The conflict rule on its own. Whether it is the right rule is for the agreement test to say.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, without } from '../../src/model/collision.js';
import type { Hunk } from '../../src/core/types.js';

/** Replace lines `start` to `end` with these, `shift` lines further down in the new version. */
const edit = (start: number, end: number, added: string[], shift = 0): Hunk => ({
  start, end, at: start + shift, to: start + shift + added.length, removed: Array(end - start).fill('old'), added
});
const judge = (theirs: Hunk, yours: Hunk[], mine = yours) => {
  const [placed] = compare([theirs], yours, mine);
  return placed && `${placed.severity} ${placed.line}-${placed.end}`;
};

test('edits that overlap or touch collide, and close ones are near', () => {
  const yours = [edit(10, 12, ['a', 'b'])];
  assert.equal(judge(edit(11, 14, ['x', 'y', 'z']), yours), 'collision 11-14'.replace('11', '10'));
  assert.equal(judge(edit(12, 13, ['x']), yours), 'collision 12-13', 'with nothing in between, git stops and asks');
  assert.equal(judge(edit(8, 10, ['x', 'y']), yours), 'collision 8-10');
  assert.equal(judge(edit(13, 14, ['x']), yours), 'near 13-14');
  assert.equal(judge(edit(15, 16, ['x']), yours), 'near 15-16');
  assert.equal(judge(edit(16, 17, ['x']), yours), 'ambient 16-17');
  assert.equal(judge(edit(6, 7, ['x']), yours), 'near 6-7');
  assert.equal(judge(edit(5, 6, ['x']), yours), 'ambient 5-6');
  assert.equal(judge(edit(5, 6, ['x']), []), 'ambient 5-6');
});

test('the nearest of several edits decides', () => {
  const yours = [edit(2, 3, ['a']), edit(20, 21, ['b']), edit(40, 41, ['c'])];
  assert.equal(compare([edit(22, 23, ['x'])], yours, yours)[0].distance, 1);
  assert.equal(compare([edit(37, 38, ['x'])], yours, yours)[0].distance, 2);
  assert.equal(compare([edit(30, 31, ['x'])], yours, yours)[0].distance, 9);
});

test('two insertions at one place collide, and are drawn on the lines you inserted', () => {
  assert.equal(judge(edit(5, 5, ['theirs']), [edit(5, 5, ['one', 'two'])]), 'collision 5-7');
});

test('an insertion of theirs is a place between lines, wherever yours has moved it', () => {
  assert.equal(judge(edit(9, 9, ['theirs']), [edit(1, 1, ['one', 'two'])]), 'ambient 11-11');
});

test('lines keep their place through everything you did above them', () => {
  const yours = [edit(0, 0, ['a', 'b', 'c']), edit(5, 7, [], 3), edit(12, 13, ['d', 'e'], 1)];
  assert.equal(judge(edit(30, 32, ['x', 'y']), yours), 'ambient 32-34');
  assert.equal(judge(edit(3, 4, ['x']), yours), 'near 6-7');
});

test('the same edit on both sides is not a conflict, or worth a mark', () => {
  const same = edit(10, 12, ['x']);
  assert.equal(judge(same, [edit(10, 12, ['x'])]), undefined);
  assert.equal(judge({ ...same, unterminated: true }, [edit(10, 12, ['x'])]), 'collision 10-11');
  assert.deepEqual(without([same, edit(20, 21, ['y'])], [same]), [edit(20, 21, ['y'])]);
});

test('work that landed upstream moves things but collides with nothing', () => {
  const upstream = edit(10, 12, ['u', 'v', 'w']);
  const own = edit(30, 31, ['mine'], 1);
  assert.equal(judge(edit(11, 12, ['x']), [upstream, own], [own]), 'ambient 10-13');
  assert.equal(judge(edit(31, 32, ['x']), [upstream, own], [own]), 'collision 32-33');
});
