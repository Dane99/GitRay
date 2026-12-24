/**
 * The ways a merge can go that are not just two edits in a file.
 *
 * Each of these is set up for real and then really merged, and GitRay has to have said the
 * same thing beforehand.
 */

import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { text, World, type Files } from '../world.js';
import { Analyzer, type Tip } from '../../src/model/analyzer.js';
import { Git } from '../../src/providers/git.js';
import type { Region } from '../../src/core/types.js';

const pull = (number: number, details = {}) => ({
  number, title: `Change ${number}`, author: 'ada', headRefName: `branch-${number}`, headRefOid: '', baseRefName: 'main',
  isDraft: false, isCrossRepository: false, updatedAt: '', url: '', ...details
});

/** Fetch what the server has and look at it, the way a session does. */
async function look(world: World, stacked: Record<number, string> = {}, unsaved = new Map<string, string>()) {
  world.deliver();
  const api = new Git(world.root);
  const refs = await api.refs();
  const tips: Tip[] = [{ tip: refs.get('refs/gitray/mainline/main') as string }];
  for (const { number } of world.pullRequests) {
    const pr = pull(number, stacked[number] ? { baseRefName: stacked[number] } : {});
    tips.push({ pr, tip: refs.get(`refs/gitray/pr/${number}`) as string });
  }
  const analyzer = new Analyzer(api);
  const changed = await analyzer.refresh((await api.head()).sha as string, tips);
  const files = new Set([...changed, ...unsaved.keys()]);
  const found = await analyzer.analyze(
    new Map([...files].filter((file) => analyzer.isTouched(file)).map((file) => [file, unsaved.get(file)]))
  );
  api.dispose();
  return { analyzer, found };
}

const collisions = (found: ReadonlyMap<string, Region[]>): string[] =>
  [...found].filter(([, regions]) => regions.some(({ severity }) => severity === 'collision')).map(([file]) => file).sort();

/** Somebody proposes one thing, you do another, and GitRay and git each say what they think. */
async function meet(t: TestContext, start: Files, theirs: Files, yours: (world: World) => unknown) {
  const world = await World.create(t, start);
  await world.propose(1, theirs);
  await yours(world);
  const { found } = await look(world);
  const real = await world.conflictsWith('refs/gitray/pr/1');
  return { found, said: collisions(found), real };
}

const LONG = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
const long = (changes: Record<number, string> = {}) => `${LONG.map((line, index) => changes[index + 1] ?? line).join('\n')}\n`;

describe('GitRay and git agree when', { concurrency: 6 }, () => {
test('they move a file you are editing, and git follows it', async (t) => {
  const { said, real } = await meet(t, { 'old.ts': long() }, { 'new.ts': ['old.ts', long({ 5: 'theirs' })] },
    (world) => world.write('old.ts', long({ 40: 'yours' })));
  assert.deepEqual(real, [], 'git carries your edit over to the new name');
  assert.deepEqual(said, real);
});

test('they move a file and edit the lines you are editing', async (t) => {
  const { said, real } = await meet(t, { 'old.ts': long() }, { 'new.ts': ['old.ts', long({ 5: 'theirs' })] },
    (world) => world.write('old.ts', long({ 5: 'yours' })));
  assert.deepEqual(real, ['new.ts']);
  assert.deepEqual(said, ['old.ts'], 'the same file, by the name you have for it');
});

test('you move a file they are editing', async (t) => {
  const { said, real, found } = await meet(t, { 'old.ts': long() }, { 'old.ts': long({ 5: 'theirs', 50: 'theirs' }) }, async (world) => {
    await world.git('mv', 'old.ts', 'new.ts');
    world.write('new.ts', long({ 5: 'yours' }));
    await world.git('add', '-A');
  });
  assert.deepEqual(real, ['new.ts']);
  assert.deepEqual(said, real);
  const lines = found.get('new.ts')?.map(({ line, severity }) => `${line + 1} ${severity}`);
  assert.deepEqual(lines, ['5 collision', '50 ambient'], 'and their edits show up in it');
});

test('they delete a file you are editing', async (t) => {
  const { said, real } = await meet(t, { 'app.ts': text(), 'b.ts': text() }, { 'app.ts': null },
    (world) => world.write('app.ts', text({ 3: 'yours' })));
  assert.deepEqual(real, ['app.ts']);
  assert.deepEqual(said, real);
});

test('you delete a file they are editing', async (t) => {
  const { said, real } = await meet(t, { 'app.ts': text(), 'b.ts': text() }, { 'app.ts': text({ 3: 'theirs' }) },
    (world) => world.git('rm', '-q', 'app.ts'));
  assert.deepEqual(real, ['app.ts']);
  assert.deepEqual(said, real);
});

test('you both add a file by the same name', async (t) => {
  const add = (content: string) => (world: World) => {
    world.write('new.ts', content);
    return world.git('add', '-A');
  };
  const different = await meet(t, { 'app.ts': text() }, { 'new.ts': 'theirs\n' }, add('yours\n'));
  assert.deepEqual([different.said, different.real], [['new.ts'], ['new.ts']]);
  const same = await meet(t, { 'app.ts': text() }, { 'new.ts': 'the same\n' }, add('the same\n'));
  assert.deepEqual([same.said, same.real], [[], []], 'there is nothing to decide between equals');
});

test('you both replace the same image', async (t) => {
  const image = (...bytes: number[]) => Buffer.from([0x89, 0, 1, 2, ...bytes]);
  const start = { 'logo.png': image(1) };
  const different = await meet(t, start, { 'logo.png': image(2) }, (world) => world.write('logo.png', image(3)));
  assert.deepEqual([different.said, different.real], [['logo.png'], ['logo.png']]);
  const same = await meet(t, start, { 'logo.png': image(2) }, (world) => world.write('logo.png', image(2)));
  assert.deepEqual([same.said, same.real], [[], []]);
});

test('the last line, with and without a newline after it', async (t) => {
  for (const [theirs, yours] of [['a\nb\nc', 'a\nb\nc\nd\n'], ['a\nB\n', 'a\nB'], ['a\nB\n', 'a\nB\n'], ['a\nb\nc\n', 'x\nb\n']]) {
    const { said, real } = await meet(t, { 'app.ts': 'a\nb\n' }, { 'app.ts': theirs }, (world) => world.write('app.ts', yours));
    assert.deepEqual(said, real, JSON.stringify({ theirs, yours }));
  }
});

test('a Windows checkout of a file stored with Unix line endings', async (t) => {
  const { said, real, found } = await meet(t, { 'app.ts': text() }, { 'app.ts': text({ 5: 'theirs', 12: 'theirs' }) }, async (world) => {
    await world.git('config', 'core.autocrlf', 'true');
    world.write('app.ts', text({ 5: 'yours' }).replace(/\n/g, '\r\n'));
  });
  assert.deepEqual([said, real], [['app.ts'], ['app.ts']]);
  assert.deepEqual(found.get('app.ts')?.map(({ line }) => line + 1), [5, 12], 'two edits, not a whole rewritten file');
});

test('names with spaces, brackets, quotes and other alphabets', async (t) => {
  const names = ['a file.ts', 'pages/[id].tsx', 'ünï/кириллица.ts', "it's.ts", '-dash.ts', 'a/b/c.ts'];
  const all = (content: string) => Object.fromEntries(names.map((name) => [name, content]));
  const { said, real } = await meet(t, all(text()), all(text({ 5: 'theirs' })), (world) => {
    for (const name of names) world.write(name, text({ 5: 'yours' }));
  });
  assert.deepEqual(said, [...names].sort());
  assert.deepEqual(said, real);
});

test('git set up in ways that change what its output looks like', async (t) => {
  const { said } = await meet(t, { 'a/app.ts': text() }, { 'a/app.ts': text({ 5: 'theirs' }) }, (world) => {
    appendFileSync(join(world.root, '.git', 'config'), `
[diff]\n\tnoprefix = true\n\tmnemonicPrefix = true\n\tinterHunkContext = 20\n\tcontext = 9\n\texternal = false\n\talgorithm = minimal
\tindentHeuristic = true\n\trenames = false\n\trelative = true\n\tsubmodule = log\n[color]\n\tdiff = always\n\tui = always
[core]\n\tquotePath = true\n\tpager = false\n[log]\n\tshowSignature = true\n[fetch]\n\tprune = true\n`);
    world.write('a/app.ts', text({ 5: 'yours', 12: 'yours too' }));
  });
  assert.deepEqual(said, ['a/app.ts']);
});

test('a file too large to compare line by line still counts as one', async (t) => {
  const huge = (first: string) => `${first}\n${'x'.repeat(99)}\n`.padEnd(9 * 1024 * 1024, 'filler text for a very large file\n');
  const { said, real } = await meet(t, { 'data.json': huge('a') }, { 'data.json': huge('theirs') }, (world) => world.write('data.json', huge('yours')));
  assert.deepEqual([said, real], [['data.json'], ['data.json']]);
});

test('work that landed before you branched is not yours', async (t) => {
  const world = await World.create(t);
  await world.propose(1, { 'app.ts': text({ 5: 'theirs' }) });
  await world.land({ 'app.ts': text({ 5: 'upstream' }) });
  await world.git('reset', '-q', '--hard', world.tips.get('refs/heads/main') as string);

  const clean = await look(world, {}, new Map([['app.ts', text({ 5: 'upstream' })]]));
  assert.deepEqual(await world.conflictsWith('refs/gitray/pr/1'), ['app.ts'], 'it is a conflict');
  assert.deepEqual(collisions(clean.found), [], 'but for whoever opened the pull request');

  world.write('app.ts', text({ 5: 'upstream', 6: 'yours' }));
  assert.deepEqual(collisions((await look(world)).found), ['app.ts'], 'until you work there too');
});

test('a change you already have is not worth mentioning', async (t) => {
  const world = await World.create(t);
  world.write('app.ts', text({ 5: 'the same', 15: 'yours' }));
  await world.save(undefined);
  // Your own pull request was squashed into the mainline, and you are still on its branch.
  await world.land({ 'app.ts': text({ 5: 'the same' }) }, 'Do the same (#3)');
  assert.deepEqual([...(await look(world)).found.values()].flat(), []);
  assert.deepEqual(await world.conflictsWith('refs/gitray/mainline/main'), []);
});

test('a pull request built on another one only answers for its own part', async (t) => {
  const world = await World.create(t, { 'app.ts': text(), 'b.ts': text(), 'c.ts': text() });
  await world.propose(1, { 'app.ts': text({ 5: 'first' }), 'b.ts': text({ 5: 'first' }) });
  await world.propose(2, { 'app.ts': text({ 5: 'first', 15: 'second' }), 'c.ts': text({ 5: 'second' }) }, { from: 'refs/pull/1/head' });
  await world.propose(3, { 'c.ts': text({ 5: 'second', 9: 'third' }) }, { from: 'refs/pull/2/head' });
  world.write('app.ts', text({ 5: 'yours' }));

  const { analyzer, found } = await look(world, { 2: 'branch-1', 3: 'branch-2' });
  const files = analyzer.sources.filter(({ pr }) => pr).map(({ pr, changes }) => [pr?.number, ...changes.keys()]);
  assert.deepEqual(files.sort(), [[1, 'app.ts', 'b.ts'], [2, 'app.ts', 'c.ts'], [3, 'c.ts']]);
  const regions = found.get('app.ts')?.map(({ source, line }) => `#${source.pr?.number} line ${line + 1}`);
  assert.deepEqual(regions, ['#1 line 5', '#2 line 15'], 'and the overlap is reported once');
});

test('branches with no history in common have nothing to compare', async (t) => {
  const world = await World.create(t);
  await world.commit({ ref: 'refs/heads/unrelated', files: { 'app.ts': text({ 5: 'elsewhere' }) } });
  await world.propose(1, { 'app.ts': text({ 6: 'elsewhere' }) }, { from: 'refs/heads/unrelated' });
  await world.propose(2, { 'app.ts': text({ 5: 'theirs' }) });
  world.write('app.ts', text({ 5: 'yours' }));
  const { analyzer, found } = await look(world);
  assert.deepEqual(analyzer.sources.map(({ pr }) => pr?.number), [undefined, 2], 'the one that can be is still compared');
  assert.deepEqual(collisions(found), ['app.ts']);
});

test('a very long pull request is read in full', async (t) => {
  // GitHub lists a pull request's first hundred files, which is how conflicts used to go missing.
  const names = Array.from({ length: 700 }, (_, index) => `src/some/rather/deeply/nested/folder/file-${index}.ts`);
  const all = (content: string) => Object.fromEntries(names.map((name) => [name, content]));
  const { said } = await meet(t, all(text()), all(text({ 5: 'theirs' })), (world) => {
    for (const name of names) world.write(name, text({ 5: 'yours' }));
  });
  assert.equal(said.length, names.length);
});
});
