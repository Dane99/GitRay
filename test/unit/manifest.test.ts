/**
 * The manifest against the code and the README.
 *
 * A menu entry for a command that does not exist simply never appears, and a setting nobody
 * reads simply does nothing. Neither says so.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const { contributes, icon, main, dependencies } = JSON.parse(read('package.json'));
const source = (readdirSync(join(root, 'src'), { recursive: true }) as string[])
  .filter((file) => file.endsWith('.ts'))
  .map((file) => ({ file, text: read(join('src', file)) }));
const everything = source.map(({ text }) => text).join('\n');
const commands: string[] = contributes.commands.map(({ command }: { command: string }) => command);
const settings: string[] = Object.keys(contributes.configuration.properties);

test('menus, keys and messages only name commands that exist', () => {
  const menus = Object.values(contributes.menus).flat() as { command: string }[];
  for (const { command } of [...menus, ...contributes.keybindings]) assert.ok(commands.includes(command), command);
  for (const { contents } of contributes.viewsWelcome as { contents: string }[]) {
    for (const [, command] of contents.matchAll(/\(command:(gitray\.\w+)/g)) assert.ok(commands.includes(command), command);
  }
});

test('commands that need to be told what to act on are kept out of the palette', () => {
  const hidden = contributes.menus.commandPalette.map(({ command }: { command: string }) => command);
  assert.deepEqual(hidden.sort(), ['gitray.compare', 'gitray.openPullRequest', 'gitray.showChange']);
});

test('settings are declared, read, and documented, all three', () => {
  const config = source.find(({ file }) => file.endsWith('config.ts'))?.text ?? '';
  const inCode = [...config.matchAll(/get<[^>]+(?:\[\])?>\('([^']+)'/g)].map(([, name]) => `gitray.${name}`);
  assert.deepEqual(inCode.sort(), [...settings].sort());
  const table = /^## Settings$([\s\S]*?)^## /m.exec(read('README.md'))?.[1] ?? '';
  const documented = [...table.matchAll(/^\| `(gitray\.[\w.]+)`/gm)].map(([, name]) => name);
  assert.deepEqual(documented.sort(), [...settings].sort());
});

test('every colour in use is contributed, for every kind of theme', () => {
  const colors = new Map(contributes.colors.map(({ id, defaults }: any) => [id, defaults]));
  const used = [...everything.matchAll(/'(gitray\.\w+(?:Foreground|Background))'/g)].map(([, id]) => id);
  for (let hue = 1; hue <= 8; hue++) used.push(`gitray.collaborator${hue}`);
  for (const id of used) assert.ok(colors.has(id), id);
  for (const [id, defaults] of colors) {
    assert.deepEqual(Object.keys(defaults as object).sort(), ['dark', 'highContrast', 'highContrastLight', 'light'], id as string);
  }
});

test('the package holds what the extension needs and nothing it does not', () => {
  assert.equal(main, './dist/extension.js');
  assert.ok(existsSync(join(root, icon)));
  assert.ok(existsSync(join(root, contributes.viewsContainers.activitybar[0].icon)));
  const ignored = read('.vscodeignore').split(/\r?\n/);
  for (const folder of ['src', 'test', 'scripts', 'node_modules', '.vscode']) assert.ok(ignored.includes(`${folder}/**`), folder);
  for (const needed of ['dist', 'media', 'README', 'package.json']) assert.ok(!ignored.some((line) => line.startsWith(needed)), needed);
  assert.equal(dependencies, undefined, 'the bundle is all there is');
});

test('source files are text', () => {
  // One stray control character makes git and search tools treat a whole file as binary.
  // eslint-disable-next-line no-control-regex
  for (const { file, text } of source) assert.doesNotMatch(text, /[\x00-\x08\x0b\x0c\x0e-\x1f]/, file);
});
