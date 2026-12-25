/**
 * Several repositories in one window, and the extension as it ships.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { gitRuns, Host, PROJECT, settled, sleep, until } from '../host.js';
import { text, World } from '../world.js';

const BUNDLE = join(PROJECT, 'dist', 'extension.js');
const live = (host: Host) => host.watchers.filter(({ disposed }) => !disposed);

async function two(t: { after(done: () => unknown): void }) {
  const [alpha, beta] = await Promise.all([World.create(t), World.create(t)]);
  await Promise.all([alpha.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) }), beta.propose(1, { 'app.ts': text({ 9: 'THEIRS' }) })]);
  return { alpha, beta };
}

describe('the window as a whole', { concurrency: 6 }, () => {
  test('two repositories side by side stay out of each other’s way', async (t) => {
    const { alpha, beta } = await two(t);
    alpha.write('app.ts', text({ 5: 'mine' }));
    const host = new Host(alpha.root, join(alpha.dir, 'acme'), beta.root);
    t.after(() => host.shutDown());
    await host.activate();
    const editor = host.open(beta.path('app.ts'), 0);
    await until('both have an answer', async () => (await host.sidebar(true)).filter((row) => row.includes('Change 1')).length === 2);
    await until('and so does the editor', () => host.marks(editor).length > 0 && host.status.text.includes('⟂'));
    assert.deepEqual((await host.sidebar()).filter((row) => !row.startsWith(' ')), [`${alpha.name} | 1 · ⟂ 1`, `${beta.name} | 1`]);
    assert.equal(host.status.text, '$(radio-tower) 2 ⟂ 1', 'the status bar covers them all');
    assert.deepEqual(host.marks(editor), ['9 ambient'], 'the same path is a different file in each');

    beta.api = 'offline';
    await host.run('gitray.refresh', (await host.rows()).find(({ text: row }) => row.startsWith(beta.name))?.node);
    assert.deepEqual([alpha.requests.length, beta.requests.length], [1, 2], 'one row refreshes one repository');
    assert.match(host.status.tooltip.value, /GitHub is unreachable/);
  });

  test('folders that come and go, however quickly', async (t) => {
    const { alpha, beta } = await two(t);
    const host = new Host(alpha.root);
    t.after(() => host.shutDown());
    await host.activate();
    const each = live(host).length;
    const kept = live(host)[0];
    host.setFolders(alpha.root, beta.root);
    host.setFolders(alpha.root, beta.root);
    host.setFolders(alpha.root);
    host.setFolders(alpha.root, beta.root);
    await until('both are watched', () => live(host).length === each * 2);
    await settled();
    assert.equal(live(host).length, each * 2, 'each of them once');
    assert.ok(!kept.disposed, 'and the first one never stopped');
    host.setFolders(beta.root);
    await until('the first one is let go', () => live(host).length === each);
    assert.ok(kept.disposed);
  });

  test('a folder inside a repository, twice over', async (t) => {
    const world = await World.create(t, { 'src/app.ts': text() });
    await world.propose(1, { 'src/app.ts': text({ 5: 'THEIRS' }) });
    const host = new Host(join(world.root, 'src'), world.root);
    t.after(() => host.shutDown());
    await host.activate();
    const editor = host.open(world.path('src/app.ts'));
    await until('it is marked', () => host.marks(editor).length > 0);
    assert.equal((await host.sidebar())[0], 'Open pull requests | 1 · 1 author', 'one repository is one repository');
  });

  test('a window with no repository in it', async (t) => {
    const world = await World.create(t);
    mkdirSync(join(world.dir, 'plain'));
    const host = new Host(join(world.dir, 'plain'), join(world.dir, 'missing'));
    t.after(() => host.shutDown());
    await host.activate();
    assert.deepEqual([host.contexts['gitray.view'], host.status.visible, await host.sidebar()], ['noRepo', false, []]);
    await host.run('gitray.refresh');
    await host.run('gitray.nextCollision');
  });

  test('shutting down in the middle of everything', async (t) => {
    const { alpha, beta } = await two(t);
    alpha.write('app.ts', text({ 5: 'mine' }));
    for (const wait of [0, 15, 60, 150, 400]) {
      const host = new Host(alpha.root, beta.root);
      const active = host.activate();
      await sleep(wait);
      host.shutDown();
      await active;
      await settled(alpha.dir);
      const since = gitRuns.length;
      await settled(alpha.dir);
      assert.deepEqual([live(host).length, host.errors, host.commands.size], [0, [], 0], `after ${wait} ms`);
      assert.equal(gitRuns.slice(since).filter(({ cwd }) => cwd.startsWith(alpha.dir)).length, 0, 'nothing is left running');
    }
  });

  test('the bundle that ships', async (t) => {
    assert.ok(existsSync(BUNDLE), 'run `npm run bundle` first');
    const world = await World.create(t);
    await world.propose(1, { 'app.ts': text({ 5: 'THEIRS' }) });
    world.write('app.ts', text({ 5: 'mine' }));
    const host = new Host(world.root);
    t.after(() => host.shutDown());
    await host.activate(BUNDLE);
    const { commands } = host.context.extension.packageJSON.contributes;
    for (const { command } of commands) assert.ok(host.commands.has(command), command);
    await until('it works', () => host.status.text.includes('⟂ 1'));
    assert.deepEqual(host.errors, []);
  });
});
