/**
 * Which repository a remote is, and which remote to ask.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseRemote, hostOf, parseRemoteUrl } from '../../src/providers/remote.js';

test('every way git spells a remote names the same repository', () => {
  for (const url of [
    'https://github.com/acme/app.git', 'https://github.com/acme/app', 'https://github.com/acme/app/',
    'https://user:token@github.com/acme/app.git', 'https://www.github.com/acme/app.git', 'HTTPS://GitHub.com/acme/app',
    'git@github.com:acme/app.git', 'github.com:acme/app', 'ssh://git@github.com/acme/app.git',
    'ssh://git@ssh.github.com:443/acme/app.git', 'git://github.com/acme/app.git', '  https://github.com/acme/app.git\n'
  ]) {
    assert.deepEqual(parseRemoteUrl(url), { host: 'github.com', owner: 'acme', name: 'app' }, url);
  }
});

test('an Enterprise server keeps its own name, and may keep repositories under a path', () => {
  assert.deepEqual(parseRemoteUrl('https://git.acme.example:8443/scm/team/my.app.git'), { host: 'git.acme.example', owner: 'team', name: 'my.app' });
  assert.equal(hostOf('https://git.acme.example/'), 'git.acme.example');
  assert.equal(hostOf('  '), undefined);
});

test('what does not name a repository gives nothing', () => {
  for (const url of ['', 'C:\\repos\\app', '/srv/git/app.git', '../app', 'https://github.com/acme', 'https://github.com/a b/c d']) {
    assert.equal(parseRemoteUrl(url), undefined, url);
  }
});

test('upstream comes before origin, and a setting before both', () => {
  const remotes = (...names: string[]) => new Map(names.map((name) => [name, `url of ${name}`]));
  assert.equal(chooseRemote(remotes('origin', 'upstream'), '')?.name, 'upstream');
  assert.equal(chooseRemote(remotes('origin'), '')?.name, 'origin');
  assert.equal(chooseRemote(remotes('elsewhere', 'other'), '')?.name, 'elsewhere');
  assert.equal(chooseRemote(remotes('origin', 'upstream'), 'origin')?.url, 'url of origin');
  assert.equal(chooseRemote(remotes('origin'), 'upstraem'), undefined, 'a typo is not a reason to watch something else');
  assert.equal(chooseRemote(remotes(), ''), undefined);
});
