/**
 * A working day: what GitRay knows, and how soon, as things happen around it.
 */

import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync } from 'node:fs';
import { gitRuns, Host, settled, sleep, until } from '../host.js';
import { git, text, World, type Files } from '../world.js';

async function open(t: TestContext, world: World, prepare: (host: Host) => void = () => {}): Promise<Host> {
  const host = new Host(world.root);
  t.after(() => host.shutDown());
  prepare(host);
  await host.activate();
  return host;
}

/** A pull request changing line 5, and your copy, ready to go. */
async function begin(t: TestContext, yours?: string, files?: Files): Promise<{ world: World; host: Host }> {
  const world = await World.create(t, files);
  await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
  if (yours) world.write('app.ts', yours);
  const host = await open(t, world);
  await until('the pull request shows up', () => seen(host, 'Open pull requests'));
  await settled(world.root);
  return { world, host };
}

const seen = async (host: Host, start: string): Promise<boolean> =>
  (await host.sidebar(true)).some((row) => row.trim().startsWith(start));
const collisions = (host: Host): number => Number(/⟂ (\d+)/.exec(host.status.visible ? host.status.text : '')?.[1] ?? 0);
const runsIn = (world: World, since: number) =>
  gitRuns.slice(since).filter(({ cwd }) => cwd.toLowerCase() === world.root.toLowerCase()).map(({ command }) => command);

describe('through a working day', { concurrency: 4 }, () => {
describe('what you do shows at once', { concurrency: 6 }, () => {
  test('typing into somebody’s work, before anything is saved', async (t) => {
    const { world, host } = await begin(t);
    const editor = host.open(world.path('app.ts'), 0);
    await until('their work is marked', () => host.marks(editor).includes('5 ambient'));
    assert.equal(collisions(host), 0);

    editor.edit((lines) => (lines[4] = 'const mine = 1;'));
    await until('the collision is marked', () => host.marks(editor).includes('5 collision'));
    assert.equal(collisions(host), 1, 'and counted');
    assert.ok(await seen(host, 'Collisions'), 'and listed');

    editor.edit((lines) => (lines[4] = 'const line5 = 5;'));
    await until('it is gone again', () => collisions(host) === 0);
    assert.deepEqual(host.marks(editor), ['5 ambient']);
  });

  test('marks follow their lines as you type above them', async (t) => {
    const { world, host } = await begin(t);
    const editor = host.open(world.path('app.ts'), 0);
    await until('their work is marked', () => host.marks(editor).includes('5 ambient'));
    editor.edit((lines) => lines.unshift('// one', '// two', '// three'));
    await until('it has moved down', () => host.marks(editor).includes('8 ambient'));
  });

  test('typing while everything is being looked at again', async (t) => {
    // The two overlap in every way they can, and the last word has to be about the last text.
    const { world, host } = await begin(t);
    const editor = host.open(world.path('app.ts'), 0);
    await settled(world.root);
    for (let i = 0; i < 12; i++) {
      editor.edit((lines) => (lines[4] = i % 2 === 0 ? 'mine' : 'const line5 = 5;'));
      if (i % 3 === 0) host.fileChanged(world.path('.git/logs/HEAD'));
      if (i % 4 === 0) void host.run('gitray.refresh');
      await sleep(40 * (i % 7));
    }
    editor.edit((lines) => (lines[4] = 'mine at last'));
    await settled(world.root);
    assert.equal(collisions(host), 1);
    assert.deepEqual(host.marks(editor), ['5 collision', '5 note: ⟂ ada #1 Change 1']);
  });

  test('typing on without a pause asks git once, not once a key', async (t) => {
    const { world, host } = await begin(t);
    const editor = host.open(world.path('app.ts'), 0);
    await settled(world.root);
    const since = gitRuns.length;
    for (let i = 0; i < 25; i++) {
      editor.edit((lines) => (lines[4] += 'x'));
      await sleep(20);
    }
    await until('the collision is marked', () => host.marks(editor).includes('5 collision'));
    await settled(world.root);
    assert.ok(runsIn(world, since).length <= 4, `ran ${runsIn(world, since).join(', ')}`);
  });

  test('closing the window leaves no copies of your files behind', async (t) => {
    const { world, host } = await begin(t);
    const { git: used } = (await host.rows())[0].node.session;
    const editor = host.open(world.path('app.ts'));
    editor.edit((lines) => (lines[4] = 'mine'));
    await until('it has been compared', () => collisions(host) === 1);
    const folder = used.scratch;
    assert.ok(existsSync(folder), 'there is one while it is needed');
    // Again, with a comparison under way. The check is immediate: nothing after this can count.
    editor.edit((lines) => (lines[8] = 'mine too'));
    await sleep(210);
    host.shutDown();
    assert.ok(!existsSync(folder), 'gone the moment it closes');
    await settled(world.root);
    assert.ok(!existsSync(folder), 'and nothing puts it back');
  });

  test('typing in a file nobody else is changing costs nothing', async (t) => {
    const { world, host } = await begin(t, undefined, { 'app.ts': text(), 'quiet.ts': text() });
    const editor = host.open(world.path('quiet.ts'));
    await settled(world.root);
    const since = gitRuns.length;
    editor.edit((lines) => (lines[4] = 'mine'));
    editor.moveTo(9);
    await settled(world.root);
    assert.deepEqual([runsIn(world, since), host.marks(editor)], [[], []]);
  });

  test('saving, committing, and changing files outside the editor', async (t) => {
    const { world, host } = await begin(t);
    world.write('app.ts', text({ 5: 'written by a script' }));
    host.fileChanged(world.path('app.ts'));
    await until('it is noticed', () => collisions(host) === 1);

    await world.save(host);
    await settled(world.root);
    assert.equal(collisions(host), 1, 'committed work is still your work');

    await world.git('reset', '-q', '--hard', 'HEAD~1');
    host.fileChanged(world.path('.git/logs/HEAD'));
    await until('taking it back is noticed too', () => collisions(host) === 0);
    assert.equal(world.requests.length, 1, 'and none of it was GitHub’s business');
  });

  test('a commit does not make it start over', async (t) => {
    const { world, host } = await begin(t, text({ 5: 'mine' }));
    const since = gitRuns.length;
    await world.save(host);
    await settled(world.root);
    const runs = runsIn(world, since);
    assert.ok(runs.length <= 6, `ran ${runs.join(', ')}`);
    assert.ok(!runs.includes('diff-tree') && !runs.includes('fetch'), 'nobody else changed anything');
  });

  test('a file you had typed in keeps its answer while everything is looked at again', async (t) => {
    const { world, host } = await begin(t);
    const editor = host.open(world.path('app.ts'));
    editor.edit((lines) => (lines[4] = 'mine, unsaved'));
    await until('the collision is marked', () => collisions(host) === 1);
    await host.run('gitray.refresh');
    assert.equal(collisions(host), 1);
    editor.save();
    await settled(world.root);
    assert.equal(collisions(host), 1);
  });
});

describe('what others do shows at the next look', { concurrency: 6 }, () => {
  test('a push, a merge, and a pull request that closes', async (t) => {
    const { world, host } = await begin(t, text({ 12: 'mine' }));
    assert.equal(collisions(host), 0);

    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS', 12: 'THEIRS TOO' }) });
    await host.run('gitray.refresh');
    assert.equal(collisions(host), 1, 'they reached your line');

    // It merges: off the list of open ones, and onto the mainline.
    world.close(1);
    await world.land({ 'app.ts': text({ 5: 'THEIRS', 12: 'THEIRS TOO' }) }, 'Rework it (#1)');
    await host.run('gitray.refresh');
    assert.equal(collisions(host), 1, 'what was a warning is now waiting for you');
    assert.ok(await seen(host, 'main has moved under you | 1 commit · 1 of your files'));
    assert.ok(await seen(host, 'grace #1 · merged | line 12 · overlaps yours'));
    assert.ok(!(await seen(host, 'Open pull requests')));
    assert.deepEqual((await world.git('for-each-ref', '--format=%(refname)', 'refs/gitray/pr')).trim(), '', 'tidied up');
  });

  test('looking when nothing happened costs next to nothing and redraws nothing', async (t) => {
    const { world, host } = await begin(t, text({ 5: 'mine' }));
    host.open(world.path('app.ts'));
    await settled(world.root);
    const since = gitRuns.length;
    const drawn = { ...host.costs };
    await host.run('gitray.refresh');
    await settled(world.root);
    const runs = runsIn(world, since);
    assert.ok(runs.length <= 6, `ran ${runs.join(', ')}`);
    assert.ok(!runs.includes('fetch'), 'there was nothing to fetch');
    assert.deepEqual(host.costs, drawn);
  });

  test('your own refs are left exactly as they were', async (t) => {
    const world = await World.create(t);
    const refs = async () => (await world.git('for-each-ref')).split('\n').filter((line) => !line.includes('refs/gitray/'));
    const before = await refs();
    world.write('.git/FETCH_HEAD', 'something you fetched\n');
    appendFileSync(world.path('.git/config'), '[fetch]\n\tprune = true\n\tpruneTags = true\n');
    await world.git('tag', 'v1');
    before.push(...(await refs()).filter((line) => line.includes('refs/tags/')));

    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
    await world.land({ 'app.ts': text({ 9: 'landed' }) });
    const host = await open(t, world);
    await until('it has fetched', () => seen(host, 'main has moved'));
    assert.deepEqual((await refs()).sort(), before.sort());
    assert.match(await world.git('hash-object', '.git/FETCH_HEAD'), /^\w{40}/);
    assert.equal((await world.git('status', '--porcelain')).trim(), '');

    host.answer = 'Remove';
    await host.run('gitray.removeRefs');
    assert.equal(await world.git('for-each-ref', 'refs/gitray'), '');
  });

  test('a pull request that vanished does not keep the others from arriving', async (t) => {
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
    await world.propose(2, { 'app.ts': text({ 9: 'THEIRS' }) });
    await git(world.hub, ['update-ref', '-d', 'refs/pull/2/head']);
    world.write('app.ts', text({ 5: 'mine' }));
    const host = await open(t, world);
    await until('the other one is compared', () => collisions(host) === 1);
  });

  test('drafts are left out until you ask for them', async (t) => {
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) }, { isDraft: true });
    const host = await open(t, world);
    await until('there is an answer', () => host.contexts['gitray.view'] === 'empty');
    host.configure('gitray.includeDrafts', true);
    await until('it shows up', () => seen(host, 'Change 1'));
  });
});

describe('when things are not as they should be', { concurrency: 6 }, () => {
  test('a slow fetch does not hold up what can be answered here', async (t) => {
    const { world, host } = await begin(t);
    await world.propose(2, { 'app.ts': text({ 15: 'THEIRS' }) });
    world.connection('hanging');
    const refreshed = host.run('gitray.refresh');
    await until('the new pull request is listed', () => seen(host, 'Change 2'));

    const editor = host.open(world.path('app.ts'));
    editor.edit((lines) => (lines[4] = 'mine'));
    await until('typing is answered', () => collisions(host) === 1);
    const fetching = () => gitRuns.some(({ command, ms, cwd }) => command === 'fetch' && ms === undefined && cwd === host.api.workspace.workspaceFolders[0].uri.fsPath);
    assert.ok(fetching(), 'with the fetch still on its way');
    world.connection('up');
    await refreshed;
    editor.moveTo(14);
    assert.ok(host.marks(editor).includes('15 ambient'), 'and what it brought is there when it lands');
  });

  test('offline: says so, keeps what it knew, waits longer, and recovers', async (t) => {
    const { world, host } = await begin(t, text({ 5: 'mine' }));
    world.api = 'offline';
    world.connection('down');
    await host.run('gitray.refresh');
    assert.ok(await seen(host, 'GitHub is unreachable: getaddrinfo ENOTFOUND api.github.com'));
    assert.equal(collisions(host), 1, 'the marks it had are still right');
    world.api = 'ok';
    world.connection('up');
    await host.run('gitray.refresh');
    assert.ok(!(await seen(host, 'GitHub is unreachable')));
    assert.deepEqual(host.errors, []);
  });

  test('git cannot fetch though GitHub answers', async (t) => {
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
    world.connection('down');
    const host = await open(t, world);
    await until('it says so', () => seen(host, 'Could not fetch from `origin`'));
    assert.ok(await seen(host, 'Change 1'), 'the list is still worth having');
    world.connection('up');
    await host.run('gitray.refresh');
    assert.ok(await seen(host, 'app.ts'), 'and the files come with the next one');
    assert.ok(!(await seen(host, 'Could not fetch')));
  });

  test('signed out: never asks by itself, still knows what landed, and signs in when told to', async (t) => {
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
    await world.land({ 'app.ts': text({ 9: 'landed' }) });
    world.write('app.ts', text({ 5: 'mine', 9: 'mine' }));
    const host = await open(t, world, (each) => (each.account = undefined));
    await until('the landed work is found without GitHub', () => collisions(host) === 1);
    const [row] = await host.rows();
    assert.equal(row.item.label, 'Sign in to GitHub to see open pull requests.');
    assert.ok(host.sessionRequests.every(({ options }) => options.silent), 'a timer must never open a dialog');

    await host.run(row.item.command.command, ...row.item.command.arguments);
    assert.equal(collisions(host), 1, 'closing the dialog changes nothing');
    host.account = { accessToken: 'token' };
    await host.run(row.item.command.command, ...row.item.command.arguments);
    assert.equal(collisions(host), 2);
  });

  test('a session GitHub rejects is not sent again, and signing in replaces it', async (t) => {
    const world = await World.create(t);
    world.api = 'unauthorized';
    const host = await open(t, world);
    await until('it says so', () => seen(host, 'GitHub rejected your session'));
    await host.run('gitray.refresh');
    assert.equal(world.requests.length, 1);

    world.api = 'ok';
    host.account = { accessToken: 'fresh' };
    await host.run('gitray.signIn');
    assert.deepEqual(host.sessionRequests.at(-2)?.options, { forceNewSession: true }, 'not the same one again');
    assert.equal(world.requests.at(-1)?.authorization, 'Bearer fresh');
    assert.ok(!(await seen(host, 'GitHub rejected your session')));
  });

  test('a repository your account cannot see', async (t) => {
    const world = await World.create(t);
    world.api = 'missing';
    const host = await open(t, world);
    await until('it says so', () => seen(host, `acme/${world.name} is not visible to your GitHub account`));
  });

  test('a shallow clone says what to do about it', async (t) => {
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
    world.write('.git/shallow', `${world.tips.get('refs/heads/main')}\n`);
    const host = await open(t, world);
    await until('it says so', () => seen(host, 'This is a shallow clone'));
    await until('it still lists what is open', () => seen(host, 'Change 1'));
  });

  test('a repository with nothing in it yet', async (t) => {
    const world = await World.create(t);
    world.write('.git/HEAD', 'ref: refs/heads/unborn\n');
    const host = await open(t, world);
    await until('it settles on nothing to say', () => host.contexts['gitray.view'] === 'empty');
    assert.deepEqual(host.errors, []);
  });

  test('settings that name something that is not there', async (t) => {
    const { host } = await begin(t);
    host.configure('gitray.remote', 'upstraem');
    await until('the remote is reported', () => seen(host, '`gitray.remote` is set to `upstraem`'));
    host.configure('gitray.remote', '');
    host.configure('gitray.mainline.branch', 'devlop');
    await until('the branch is reported', () => seen(host, '`gitray.mainline.branch` is set to `devlop`'));
  });
});

describe('knowing where to look', { concurrency: 6 }, () => {
  test('a new window starts with what the last one knew', async (t) => {
    const { world, host } = await begin(t, text({ 5: 'mine' }));
    host.shutDown();
    world.api = 'offline';
    world.connection('down');
    const next = await open(t, world, (each) => {
      for (const [key, value] of host.memory) each.memory.set(key, value);
    });
    await until('the collision is back without any network', () => collisions(next) === 1);
    assert.ok(await seen(next, 'Change 1'));
  });

  test('your own branch does not collide with what you pushed of it', async (t) => {
    // You are on `yours`, have a pull request open for it, and are rewriting it.
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'first try' }) }, { author: 'you', branch: 'yours' });
    // Somebody has a branch by the same name in a fork of theirs, and that one does count.
    await world.propose(2, { 'app.ts': text({ 9: 'THEIRS' }) }, { author: 'ada', branch: 'yours', fork: true });
    // And somebody builds on top of yours. Only what they add is news to you.
    await world.propose(3, { 'app.ts': text({ 5: 'first try', 14: 'ON TOP' }) }, { author: 'alan', from: 'refs/pull/1/head', base: 'yours' });
    world.write('app.ts', text({ 5: 'second try', 9: 'mine', 14: 'mine' }));
    await world.save();
    const host = await open(t, world);
    await until('the others are compared', () => collisions(host) === 2);
    await settled(world.root);
    const rows = await host.sidebar(true);
    assert.deepEqual(rows.filter((row) => row.includes('overlaps')).map((row) => row.trim()).sort(), [
      'ada #2 | line 9 · overlaps yours', 'alan #3 | line 14 · overlaps yours'
    ]);
    assert.ok(rows.some((row) => /Change 1 \| #1 · you · .* · this branch/.test(row)), 'yours is still listed');

    // On another branch it is somebody's work like any other.
    await world.git('checkout', '-q', '-b', 'other');
    host.fileChanged(world.path('.git/HEAD'));
    await until('it counts again', () => collisions(host) === 3);
  });

  test('the same goes for a branch in your own fork', async (t) => {
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'first try' }) }, { author: 'you', branch: 'yours', fork: true });
    await world.propose(2, { 'app.ts': text({ 12: 'THEIRS' }) });
    world.write('app.ts', text({ 5: 'second try', 12: 'mine' }));
    const host = await open(t, world);
    await until('there is an answer', () => collisions(host) > 0);
    await settled(world.root);
    assert.equal(collisions(host), 1);
  });

  test('a mainline other than the default branch', async (t) => {
    const world = await World.create(t);
    await world.commit({ ref: 'refs/heads/develop', from: 'refs/heads/main', files: { 'app.ts': text({ 9: 'landed' }) } });
    world.write('app.ts', text({ 9: 'mine' }));
    const host = await open(t, world, (each) => (each.settings['gitray.mainline.branch'] = 'develop'));
    await until('it is the one that is compared', () => seen(host, 'develop has moved under you'));
    assert.equal(collisions(host), 1);
  });

  test('in a fork, the pull requests are upstream’s', async (t) => {
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
    const config = world.path('.git/config');
    appendFileSync(config, `[remote "upstream"]\n\turl = https://github.com/acme/${world.name}.git\n`);
    appendFileSync(config, `[url "git@github.com:acme/${world.name}"]\n\tinsteadOf = https://github.com/acme/${world.name}\n`);
    await world.git('config', 'remote.origin.url', 'git@github.com:you/fork.git');
    const host = await open(t, world);
    await until('they are found', () => seen(host, 'app.ts'));
    assert.deepEqual(world.requests[0].variables, { owner: 'acme', name: world.name });
  });

  test('a file you leave out is left out everywhere', async (t) => {
    const world = await World.create(t, { 'app.ts': text(), 'package-lock.json': text() });
    await world.propose(1, { 'package-lock.json': text({ 5: 'THEIRS' }), 'app.ts': text({ 9: 'THEIRS' }) });
    world.write('package-lock.json', text({ 5: 'mine' }));
    const host = await open(t, world);
    await until('there is an answer', () => seen(host, 'app.ts'));
    await settled(world.root);
    assert.equal(collisions(host), 0);
    assert.ok(!(await seen(host, 'package-lock.json')));
    const editor = host.open(world.path('package-lock.json'));
    await settled(world.root);
    assert.deepEqual(host.marks(editor), []);
  });

  test('coming back to the window asks again, unless it only just did', async (t) => {
    const { world, host } = await begin(t);
    const { session } = (await host.rows())[0].node;
    const comeBack = async (since: number) => {
      host.focus(false);
      session.lastAttempt = Date.now() - since;
      host.focus(true);
      await settled(world.root);
      return world.requests.length;
    };
    assert.equal(await comeBack(1_000), 1);
    assert.equal(await comeBack(60_000), 2);
    host.focus(true);
    await settled(world.root);
    assert.equal(world.requests.length, 2, 'it was never away');
  });
});
});
