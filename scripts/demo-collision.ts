/**
 * Make a collision to look at.
 *
 *   npx tsx scripts/demo-collision.ts <repository>
 *   npx tsx scripts/demo-collision.ts <repository> --revert
 *
 * Changes a line in your copy that an open pull request also changes. Open the repository
 * with GitRay first: this works from the pull requests it has already fetched.
 */

/* eslint-disable no-console */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compare } from '../src/model/collision.js';
import { Git, prNumberOf } from '../src/providers/git.js';

const MARKER = 'GITRAY DEMO EDIT';

async function main(folder: string, revert: boolean): Promise<string> {
  const git = new Git(resolve(folder));
  if (revert) {
    const files = execFileSync('git', ['grep', '-l', MARKER], { cwd: git.root, encoding: 'utf8' }).split('\n').filter(Boolean);
    execFileSync('git', ['checkout', '--', ...files], { cwd: git.root });
    return `restored ${files.join(', ')}`;
  }

  const refs = [...(await git.refs())].filter(([ref]) => prNumberOf(ref) !== undefined);
  if (refs.length === 0) return 'GitRay has not fetched any pull requests here yet. Open this repository with it first.';
  const bases = await git.mergeBases(refs.map(([, tip]) => tip));
  for (const [ref, tip] of refs) {
    const base = bases.get(tip);
    if (!base) continue;
    const changes = (await git.changes([{ base, tip }])).get(tip) ?? [];
    for (const { from, path, status } of changes.filter((change) => /\.(ts|js|tsx|jsx|mjs|go|py|rs|md)$/.test(change.path))) {
      const file = join(git.root, ...from.split('/'));
      if (status !== 'modified' || !existsSync(file)) continue;
      const [[theirs], [yours]] = await Promise.all([git.patches([{ base, tip }], [[path]]), git.workingPatch(base, [[from]])]);
      const target = compare(theirs?.hunks ?? [], yours?.hunks ?? [], []).find(({ line, end }) => end > line);
      if (!target) continue;

      const text = readFileSync(file, 'utf8');
      const lines = text.split('\n');
      lines[target.line] = `// ${MARKER}${text.includes('\r\n') ? '\r' : ''}`;
      writeFileSync(file, lines.join('\n'));
      return `changed line ${target.line + 1} of ${from}, which #${prNumberOf(ref)} changes too`;
    }
  }
  return 'none of the pull requests here change a file you have';
}

const [folder, option] = process.argv.slice(2);
if (!folder) {
  console.error('usage: npx tsx scripts/demo-collision.ts <repository> [--revert]');
  process.exit(1);
}
void main(folder, option === '--revert').then(console.log);
