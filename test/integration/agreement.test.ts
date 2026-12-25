/**
 * GitRay's answers against git's own, on a lot of random edits.
 *
 * This is the test to believe. Hundreds of files get random edits from everybody at once:
 * yours, a pull request's, what had landed before you branched, and what has landed since.
 * GitRay says which of them conflict, git really merges them, and the two have to agree on
 * every file. A miss is a conflict nobody was warned about; a false alarm teaches people to
 * stop looking.
 *
 * The edits are the same on every run. `GITRAY_SEED=7 npm test` tries others.
 */

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { git, World, type Files } from '../world.js';
import { Analyzer } from '../../src/model/analyzer.js';
import { Git } from '../../src/providers/git.js';
import type { Region } from '../../src/core/types.js';

const SEED = Number(process.env.GITRAY_SEED ?? 1);
const FILES = 120;

let state = SEED * 104_729;
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
}
const below = (limit: number) => Math.floor(random() * limit);

/** Code is full of lines that look alike, and those are what make a diff ambiguous. */
const COMMON = ['', '', '', '}', '}', '  }', '  }', '  return;', '  } else {', '/**', ' */', '    break;'];
const line = () => (random() < 0.4 ? COMMON[below(COMMON.length)] : `  const v${below(400)} = f(${below(50)});`);
const some = (most: number) => Array.from({ length: 1 + below(most) }, line);

/** Replace, insert, delete, duplicate, or move a few lines, a few times over. */
function edited(content: string, times: number): string {
  const lines = content.split('\n');
  for (let i = 0; i < times; i++) {
    const at = below(lines.length + 1);
    const kind = random();
    if (kind < 0.4) lines.splice(at, 1 + below(3), ...some(3));
    else if (kind < 0.65) lines.splice(at, 0, ...some(3));
    else if (kind < 0.85) lines.splice(at, 1 + below(3));
    else if (kind < 0.93) lines.splice(at, 0, ...lines.slice(at, at + 1 + below(5)));
    else {
      const block = lines.splice(at, 1 + below(4));
      lines.splice(below(lines.length + 1), 0, ...block);
    }
  }
  return lines.join('\n');
}

let world: World;
let api: Git;
let analyzer: Analyzer;
let theirs: string;
let landed: string;
let mine: Files;
/** Files nobody upstream touched, where only your edits can have moved anything. */
let untouched: string[];
/** Where the pull request and the mainline already conflict, which is not yours to fix. */
let already: Set<string>;

before(async () => {
  const names = Array.from({ length: FILES }, (_, index) => `src/file${index}.ts`);
  const each = (content: (name: string) => string): Files =>
    Object.fromEntries(names.map((name) => [name, content(name)]));
  const original = each(() => [...Array.from({ length: 12 + below(45) }, line), ''].join('\n'));
  const from = (files: Files) => (name: string) => files[name] as string;

  world = await World.create({ after: () => {} }, original);
  // An edit made by both sides, the way a cherry-pick is, goes in first and conflicts with nobody.
  const shared = each((name) => (random() < 0.15 ? edited(from(original)(name), 1) : from(original)(name)));
  await world.propose(1, each((name) => edited(from(shared)(name), 1 + below(3))));
  const upstream = each((name) => edited(from(shared)(name), random() < 0.4 ? 1 + below(2) : 0));
  const started = await world.land(upstream);
  untouched = names.filter((name) => upstream[name] === original[name]);

  await world.git('reset', '-q', '--hard', started);

  // Half of your work is committed and half is not, and some files you leave alone.
  mine = each((name) => edited(from(upstream)(name), below(4)));
  names.slice(0, FILES / 2).forEach((name) => world.write(name, from(mine)(name)));
  await world.save();
  names.slice(FILES / 2).forEach((name) => world.write(name, from(mine)(name)));

  landed = await world.land(each((name) => edited(from(upstream)(name), random() < 0.4 ? 1 + below(3) : 0)));
  theirs = world.tips.get('refs/pull/1/head') as string;
  world.deliver();

  const merge = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', started, theirs];
  already = new Set((await git(world.root, merge, { ok: [0, 1] })).split('\0').slice(1).filter(Boolean));

  const head = (await world.git('rev-parse', 'HEAD')).trim();
  const pr = { number: 1, title: '', author: 'ada', headRefName: 'b', headRefOid: theirs, baseRefName: 'main', isDraft: false, isCrossRepository: false, updatedAt: '', url: '' };
  api = new Git(world.root);
  analyzer = new Analyzer(api);
  await analyzer.refresh(head, [{ tip: landed }, { pr, tip: theirs }]);
});

after(() => {
  api.dispose();
  return world.dispose();
});

const collisions = (found: ReadonlyMap<string, Region[]>, pr: number | undefined): string[] =>
  [...found]
    .filter(([, regions]) => regions.some(({ source, severity }) => severity === 'collision' && source.pr?.number === pr))
    .map(([file]) => file)
    .sort();

test('agrees with git about every file, for a pull request and for the mainline', async () => {
  const found = await analyzer.analyze(new Map(Object.keys(mine).map((file) => [file, undefined])));

  const landing = await world.conflictsWith(landed);
  assert.ok(landing.length > 10, `expected plenty of conflicts to find, got ${landing.length}`);
  assert.deepEqual(collisions(found, undefined), landing, 'with what has landed');

  const merging = (await world.conflictsWith(theirs)).filter((file) => !already.has(file));
  assert.ok(merging.length > 5, `expected plenty of conflicts to find, got ${merging.length}`);
  const said = collisions(found, 1).filter((file) => !already.has(file));
  assert.deepEqual(said, merging, 'with the pull request');
});

test('gives the same answer for text that has not been saved', async () => {
  const files = Object.keys(mine).filter((_, index) => index % 6 === 0);
  const saved = await analyzer.analyze(new Map(files.map((file) => [file, undefined])));
  // Windows line endings in the editor are not a difference worth reporting either.
  const typed = await analyzer.analyze(new Map(files.map((file) => [file, (mine[file] as string).replace(/\n/g, '\r\n')])));

  const summary = (found: ReadonlyMap<string, Region[]>) =>
    [...found].map(([file, regions]) => [file, ...regions.map(({ source, severity, line, end }) => `${source.pr?.number} ${severity} ${line}-${end}`)]);
  assert.deepEqual(summary(typed), summary(saved));
});

test('draws what is clear of your edits on the very lines it is about', async () => {
  const found = await analyzer.analyze(new Map(untouched.map((file) => [file, undefined])));
  let checked = 0;
  for (const [file, regions] of found) {
    const lines = (mine[file] as string).split('\n');
    for (const { hunk, severity, line, end } of regions) {
      // Where the two of you changed the same lines, there is no one place for them to be.
      if (severity === 'collision') continue;
      assert.deepEqual(lines.slice(line, end), hunk.removed, `${file}:${line + 1}`);
      checked++;
    }
  }
  assert.ok(checked > 20, `expected plenty of marks to check, got ${checked}`);
});
