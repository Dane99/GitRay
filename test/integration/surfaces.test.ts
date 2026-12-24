/**
 * What is on screen, and what happens when it is clicked.
 */

import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { type Editor, Host, settled, until } from '../host.js';
import { text, World } from '../world.js';

/**
 * Ada and Alan have pull requests open, Grace's work has landed, and you have edits that meet
 * all three of them.
 */
async function stage(t: TestContext, prepare: (host: Host) => void = () => {}): Promise<{ world: World; host: Host; editor: Editor }> {
  const world = await World.create(t, { 'src/app.ts': text(), 'src/gone.ts': text() });
  await world.propose(7, { 'src/app.ts': text({ 5: 'ADA', 12: 'ADA' }), 'src/new.ts': 'new\n' }, { author: 'ada', title: 'Add *radar* `support`' });
  await world.propose(8, { 'src/app.ts': text({ 5: 'ALAN', 18: 'ALAN' }), 'src/gone.ts': null }, { author: 'alan' });
  await world.land({ 'src/app.ts': text({ 9: 'GRACE' }) }, 'Tune the dish (#3)', 'grace');
  world.write('src/app.ts', text({ 5: 'YOURS', 9: 'YOURS' }));
  const host = new Host(world.root);
  t.after(() => host.shutDown());
  prepare(host);
  await host.activate();
  const editor = host.open(world.path('src/app.ts'), 0);
  await until('the marks are there', () => host.marks(editor).length > 0 || host.settings['gitray.decorations.mode'] === 'off');
  await settled(world.root);
  return { world, host, editor };
}

describe('what is on screen', { concurrency: 8 }, () => {
  test('the editor: one mark a line, whoever is there, and a note where it matters', async (t) => {
    const { host, editor } = await stage(t);
    assert.deepEqual(host.marks(editor), [
      '5 collision', '5 note: ⟂ alan #8 +1 Change 8', '9 collision', '9 note: ⟂ grace #3 · merged Tune the dish (#3)', '12 near', '18 ambient'
    ].sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b)));
    editor.moveTo(17);
    assert.ok(host.marks(editor).includes('18 note: · alan #8'), 'and one wherever you are');
    editor.moveTo(1);
    assert.ok(!host.marks(editor).some((mark) => mark.startsWith('18 note')));

    const calls = host.costs.decorationCalls;
    for (let line = 0; line < 3; line++) editor.moveTo(line);
    assert.equal(host.costs.decorationCalls, calls, 'moving where there is nothing draws nothing');
  });

  test('switching away and back finds the marks still there, without asking again', async (t) => {
    const { world, host, editor } = await stage(t);
    host.hide(editor);
    const again = host.open(world.path('src/app.ts'));
    assert.ok(host.marks(again).includes('5 collision'), 'at once');
  });

  test('how much is marked is up to you', async (t) => {
    const { host, editor } = await stage(t, (each) => (each.settings['gitray.decorations.mode'] = 'collisionsOnly'));
    assert.ok(!host.marks(editor).some((mark) => mark.startsWith('18')));
    assert.ok(host.marks(editor).includes('12 near'));
    assert.equal(host.hover(editor, 18), '');

    await host.run('gitray.toggleDecorations');
    assert.equal(host.settings['gitray.decorations.mode'], 'off', 'kept with your settings, not the project’s');
    assert.deepEqual([host.marks(editor), host.hover(editor, 5)], [[], '']);
    assert.match(host.status.text, /⟂ 3/, 'the rest goes on as before');

    host.configure('gitray.decorations.showInlineAnnotations', false);
    host.configure('gitray.decorations.mode', 'ambient');
    assert.ok(host.marks(editor).includes('18 ambient'));
    assert.ok(!host.marks(editor).some((mark) => mark.includes('note')));
  });

  test('another theme gets icons in its own colours', async (t) => {
    const { host, editor } = await stage(t);
    const icon = () => {
      const type = [...editor.drawn.keys()].find(({ options }) => options.backgroundColor);
      return Buffer.from(type.options.gutterIconPath.path.split('base64,')[1], 'base64').toString();
    };
    assert.match(icon(), /#ffa657/);
    host.changeTheme(1);
    assert.match(icon(), /#b5540b/);
  });

  test('the card says who, what, and what it means for you', async (t) => {
    const { world, host, editor } = await stage(t);
    const [alan, ada] = host.hover(editor, 5).split('=====');
    assert.match(alan, /\*\*#8 · Change 8\*\*/);
    assert.match(ada, /Add \\\*radar\\\* \\`support\\`/, 'a title is text, not formatting');
    assert.match(ada, /This overlaps your own edit\.\*\* Merging will need a decision/);
    assert.match(ada, /-const line5 = 5;\n\+ADA/);
    assert.match(host.hover(editor, 9), /`main` has moved under you[\s\S]*Your next rebase will stop here[\s\S]*Tune the dish/);
    assert.match(host.hover(editor, 12), /2 lines from your nearest edit/);
    assert.match(host.hover(editor, 18), /No conflict with your work/);
    assert.equal(host.hover(editor, 2), '');

    const links = [...ada.matchAll(/\(command:(gitray\.\w+)\?(\S+) /g)].map(([, command, args]) => [command, JSON.parse(decodeURIComponent(args))[0]]);
    assert.deepEqual(links.map(([command]) => command), ['gitray.openPullRequest', 'gitray.compare', 'gitray.showChange']);
    for (const [, target] of links) assert.deepEqual([host.commands.has('gitray.compare'), target.pr, target.from], [true, 7, 'src/app.ts']);
    await host.run('gitray.openPullRequest', links[0][1]);
    // GitHub anchors a file by the SHA-256 of its path.
    const anchor = createHash('sha256').update('src/app.ts').digest('hex');
    assert.equal(host.opened[0], `https://github.com/acme/${world.name}/pull/7/files#diff-${anchor}`);
  });

  test('the sidebar and the status bar', async (t) => {
    const { host } = await stage(t);
    assert.deepEqual(await host.sidebar(true), [
      'main has moved under you | 1 commit · 1 of your files',
      'Collisions | 3 in 1 file',
      '  app.ts | ⟂ 3',
      '    alan #8 | line 5 · overlaps yours',
      '    ada #7 | line 5 · overlaps yours',
      '    grace #3 · merged | line 9 · overlaps yours',
      '    ada #7 | line 12 · 2 away',
      'Open pull requests | 2 · 2 authors',
      '  Change 8 | #8 · alan · just now',
      '    app.ts | src',
      '    gone.ts | deleted · src',
      '  Add *radar* `support` | #7 · ada · just now',
      '    app.ts | src',
      '    new.ts | added · src'
    ]);
    assert.equal(host.status.text, '$(radio-tower) 2 $(git-merge) 1 ⟂ 3');
    assert.equal(host.status.backgroundColor.id, 'statusBarItem.warningBackground');
    assert.equal(host.contexts['gitray.hasCollisions'], true);
  });

  test('comparing: with yours, with what they started from, and with what is not there', async (t) => {
    const { world, host } = await stage(t);
    const shown = async (command: string, target: object) => {
      host.executed.length = 0;
      await host.run(command, target);
      const [{ command: name, args: [left, right, title] }] = host.executed;
      assert.equal(name, 'vscode.diff');
      const content = async (uri: any) => (uri.scheme === 'file' ? 'yours' : host.read(uri));
      return [await content(left), await content(right), title];
    };
    const root = (await host.rows())[0].node.session.id;
    const app = 'src/app.ts';
    const theirs = text({ 5: 'ADA', 12: 'ADA' });
    assert.deepEqual(await shown('gitray.compare', { root, pr: 7, from: app }), ['yours', theirs, 'app.ts (yours ↔ #7 ada)']);
    assert.deepEqual(await shown('gitray.showChange', { root, pr: 7, from: app }), [text(), theirs, 'app.ts (before ↔ #7 ada)']);
    assert.deepEqual(await shown('gitray.showChange', { root, from: app }), [text(), text({ 9: 'GRACE' }), 'app.ts (before ↔ main)']);
    assert.deepEqual(await shown('gitray.compare', { root, pr: 7, from: 'src/new.ts' }), ['', 'new\n', 'new.ts (before ↔ #7 ada)']);
    assert.deepEqual(await shown('gitray.compare', { root, pr: 8, from: 'src/gone.ts' }), ['yours', '', 'gone.ts (yours ↔ #8 alan)']);

    // A menu passes the row itself, and it has to mean the same thing.
    const rows = await host.rows(true);
    const row = (start: string) => rows.find((each) => each.text.trim().startsWith(start))?.node;
    assert.equal((await shown('gitray.showChange', row('grace #3')))[2], 'app.ts (before ↔ main)');
    assert.equal((await shown('gitray.compare', row('new.ts')))[2], 'new.ts (before ↔ #7 ada)');

    world.close(7);
    await host.run('gitray.refresh');
    host.executed.length = 0;
    await host.run('gitray.compare', { root, pr: 7, from: app });
    assert.deepEqual([host.executed.length, host.messages.length], [0, 1], 'a card can outlive its pull request');
  });

  test('stepping through the collisions, across files and around again', async (t) => {
    const world = await World.create(t, { 'a.ts': text(), 'b.ts': text() });
    await world.propose(1, { 'a.ts': text({ 3: 'T', 15: 'T' }), 'b.ts': text({ 8: 'T' }) });
    for (const [file, changes] of [['a.ts', { 3: 'M', 15: 'M' }], ['b.ts', { 8: 'M' }]] as const) world.write(file, text(changes));
    const host = new Host(world.root);
    t.after(() => host.shutDown());
    await host.activate();
    await until('they are found', () => host.status.text.includes('⟂ 3'));
    const at = () => {
      const { document, selection } = host.api.window.activeTextEditor;
      return `${document.uri.path.split('/').at(-1)}:${selection.active.line + 1}`;
    };
    const walk = async (command: string, times: number) => {
      const stops: string[] = [];
      for (let i = 0; i < times; i++) {
        await host.run(command);
        stops.push(at());
      }
      return stops;
    };
    assert.deepEqual(await walk('gitray.nextCollision', 4), ['a.ts:3', 'a.ts:15', 'b.ts:8', 'a.ts:3']);
    assert.deepEqual(await walk('gitray.previousCollision', 3), ['b.ts:8', 'a.ts:15', 'a.ts:3']);
  });
});
