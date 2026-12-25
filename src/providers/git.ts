/**
 * Everything GitRay asks git.
 *
 * File content only ever comes from here. The remote is contacted for one thing, fetching
 * pull request heads and the mainline into `refs/gitray/*`, and that never merges, checks
 * anything out, or moves a ref that is not GitRay's own.
 *
 * Questions are asked in bulk wherever git allows it. A process costs tens of milliseconds
 * on Windows whatever it does, so a hundred pull requests should cost one, not a hundred.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GitError, runGit, type RunOptions } from '../core/exec.js';
import { ListingReader, PatchReader } from '../model/diffParse.js';
import type { Change, Commit, FileDiff, Hunk } from '../core/types.js';

/** Where GitRay keeps everything it fetches: out of `git branch`, and easy to remove. */
const NAMESPACE = 'refs/gitray';
const PR_NAMESPACE = `${NAMESPACE}/pr/`;

export const prRef = (number: number): string => `${PR_NAMESPACE}${number}`;

/**
 * GitRay's own copy of the mainline.
 *
 * Not `refs/remotes/<remote>/<branch>`: moving that would change what `git status` reports,
 * and when to learn you are behind is your call, not a side effect of an extension.
 */
export const mainlineRef = (branch: string): string => `${NAMESPACE}/mainline/${branch}`;

/** The pull request a ref holds the head of, if it is one of those. */
export function prNumberOf(ref: string): number | undefined {
  return ref.startsWith(PR_NAMESPACE) ? Number(ref.slice(PR_NAMESPACE.length)) : undefined;
}

/** Two commits to compare: what changed between `base` and `tip`. */
export interface Span {
  base: string;
  tip: string;
}

/**
 * Settings that must not depend on the user's git configuration, which can change the
 * format of every diff.
 */
const DIFF = [
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-relative',
  '--find-renames',
  '--ignore-submodules=dirty'
];
const LISTING = [...DIFF, '--raw', '-z', '--no-abbrev'];

/**
 * The diff git's own merge computes.
 *
 * The algorithm and the heuristic decide which of several equally short diffs you get. Take
 * different ones from the merge, and hunks land on different lines than the ones it will
 * compare: enough to miss about one conflict in eight. No context, because a hunk has to be
 * exactly the lines that were touched.
 */
const PATCH = [
  ...DIFF,
  '--patch',
  '--unified=0',
  '--inter-hunk-context=0',
  '--diff-algorithm=histogram',
  '--no-indent-heuristic',
  '--full-index',
  '--submodule=short',
  '--src-prefix=a/',
  '--dst-prefix=b/'
];

const FETCH = [
  'fetch',
  '--quiet',
  '--no-tags',
  '--no-prune',
  '--no-recurse-submodules',
  '--no-auto-maintenance',
  // Without these two, fetching a branch by name also moves `refs/remotes/*` along with it,
  // and overwrites the FETCH_HEAD somebody may be about to merge.
  '--refmap=',
  '--no-write-fetch-head'
];

/** Windows caps a command line at 32K characters; long path lists are split below it. */
const MAX_PATH_CHARS = 16_000;

const FIELD = '\x1f';

export class Git {
  private scratch: string | undefined;
  private disposed = false;
  private readonly baseFiles = new Map<string, Promise<string>>();

  constructor(readonly root: string) {}

  /** The repository a folder is in, or undefined when it is not in one. */
  static async discover(folder: string): Promise<{ root: string; gitDir: string } | undefined> {
    const args = ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--show-prefix'];
    const [root, gitDir, prefix] = (await runGit(folder, args, { ok: [128] })).split('\n');
    if (!root || !gitDir) return undefined;
    // Git resolves links in the path it reports, and the editor does not. When the folder is
    // the root itself, its own spelling is the one every file is going to arrive under.
    return { root: spell(prefix === '' ? folder : root), gitDir: spell(gitDir) };
  }

  private git(args: readonly string[], options?: RunOptions): Promise<string> {
    return runGit(this.root, args, options);
  }

  // --- The repository's own state ---------------------------------------------------------

  async head(): Promise<{ sha?: string; branch?: string; shallow: boolean }> {
    const args = ['rev-parse', '--is-shallow-repository', 'HEAD', '--symbolic-full-name', 'HEAD'];
    const [shallow, sha, ref] = (await this.git(args, { ok: [128] })).split('\n');
    const branch = ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
    // Before the first commit there is no HEAD to name, and git just repeats the word.
    return { sha: /^[0-9a-f]+$/.test(sha ?? '') ? sha : undefined, branch, shallow: shallow === 'true' };
  }

  /** Every remote and the URL it fetches from, in git's order. */
  async remotes(): Promise<Map<string, string>> {
    const remotes = new Map<string, string>();
    for (const line of (await this.git(['remote', '-v'])).split('\n')) {
      const match = /^(\S+)\t(.+) \(fetch\)/.exec(line);
      if (match) remotes.set(match[1], match[2]);
    }
    return remotes;
  }

  /** The commit a revision names, if it names one. */
  async resolve(revision: string): Promise<string | undefined> {
    const args = ['rev-parse', '--verify', '--quiet', '--end-of-options', revision];
    return (await this.git(args, { ok: [1, 128] })).trim() || undefined;
  }

  /** The remote's default branch, when `git clone` recorded one. */
  async defaultBranch(remote: string): Promise<string | undefined> {
    const prefix = `refs/remotes/${remote}/`;
    const ref = (await this.git(['symbolic-ref', '-q', `${prefix}HEAD`], { ok: [1, 128] })).trim();
    return ref.startsWith(prefix) ? ref.slice(prefix.length) : undefined;
  }

  // --- GitRay's refs ----------------------------------------------------------------------

  /** Everything GitRay has fetched, as ref name to commit. */
  async refs(): Promise<Map<string, string>> {
    const out = await this.git(['for-each-ref', '--format=%(refname) %(objectname)', NAMESPACE]);
    return new Map(
      out
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split(' ') as [string, string])
    );
  }

  async deleteRefs(refs: readonly string[]): Promise<void> {
    if (refs.length === 0) return;
    const input = refs.map((ref) => `delete ${ref}\n`).join('');
    await this.git(['update-ref', '--stdin'], { input });
  }

  /**
   * Fetch into GitRay's refs, in one connection.
   *
   * A pull request deleted since the list was read fails the whole batch, so the one git
   * names is dropped and the rest tried again.
   */
  async fetch(remote: string, refspecs: readonly string[]): Promise<void> {
    let left = refspecs;
    for (let attempt = 1; left.length > 0; attempt++) {
      try {
        await this.git([...FETCH, remote, ...left], { network: true });
        return;
      } catch (error) {
        const gone =
          error instanceof GitError && /couldn't find remote ref (\S+)/.exec(error.stderr)?.[1];
        if (!gone || attempt === 5) throw error;
        left = left.filter((refspec) => !refspec.startsWith(`+${gone}:`));
      }
    }
  }

  // --- History ----------------------------------------------------------------------------

  /** Where HEAD and each of these commits last had everything in common. */
  async mergeBases(commits: readonly string[]): Promise<Map<string, string>> {
    const bases = new Map<string, string>();
    if (commits.length === 0) return bases;
    // `A...B` prints both ends and then `^` each merge base, for any number of pairs at once.
    // Unrelated histories print no base at all.
    const out = await this.git(['rev-parse', ...commits.map((commit) => `HEAD...${commit}`)]);
    let commit = '';
    let ends = 0;
    for (const line of out.split('\n')) {
      if (!line) continue;
      if (!line.startsWith('^')) {
        if (ends++ % 2 === 0) commit = line;
      } else if (!bases.has(commit)) {
        bases.set(commit, line.slice(1));
      }
    }
    return bases;
  }

  /** What landed between two commits, newest first, one entry per merge. */
  async log({ base, tip }: Span, paths: readonly string[] = []): Promise<Commit[]> {
    const format = `--format=%h${FIELD}%an${FIELD}%aI${FIELD}%s`;
    const range = `${base}..${tip}`;
    const out = await this.git([
      '--literal-pathspecs',
      ...['log', '--first-parent', '--no-show-signature', '--no-color', format, range, '--'],
      ...paths
    ]);
    return out.split('\n').filter(Boolean).map(parseCommit);
  }

  // --- Differences ------------------------------------------------------------------------

  private async listing(args: readonly string[], input?: string): Promise<Map<string, Change[]>> {
    const reader = new ListingReader();
    await this.git([...CONTENT, ...args], { input, onText: (text) => reader.push(text) });
    return reader.changes;
  }

  private async patch(args: readonly string[], input?: string): Promise<FileDiff[]> {
    const reader = new PatchReader();
    await this.git([...CONTENT, ...args], { input, ok: [1], onText: (text) => reader.push(text) });
    return reader.files;
  }

  /** The files changed across each span, by its tip. */
  async changes(spans: readonly Span[]): Promise<Map<string, Change[]>> {
    if (spans.length === 0) return new Map();
    return this.listing(['diff-tree', '--stdin', '-r', ...LISTING], stdin(spans));
  }

  /** The edits to these files across each span. Rename pairs belong in one group. */
  async patches(spans: readonly Span[], files: readonly string[][]): Promise<FileDiff[]> {
    if (spans.length === 0) return [];
    return this.inBatches(files, (paths) =>
      this.patch(['diff-tree', '--stdin', '-r', ...PATCH, '--', ...paths], stdin(spans))
    );
  }

  /** The files your working copy changes relative to a commit, saved work only. */
  async working(base: string): Promise<Change[]> {
    const found = await this.listing(['diff', ...LISTING, base, '--']);
    return found.get('') ?? [];
  }

  /** The edits your working copy makes to these files relative to a commit. */
  async workingPatch(base: string, files: readonly string[][]): Promise<FileDiff[]> {
    return this.inBatches(files, (paths) => this.patch(['diff', ...PATCH, base, '--', ...paths]));
  }

  /** The edits between a stored file and text that has not been saved. */
  async bufferPatch(blob: string, text: string): Promise<Hunk[]> {
    let file = this.baseFiles.get(blob);
    if (!file) {
      file = this.writeBase(blob);
      this.baseFiles.set(blob, file);
      file.catch(() => this.baseFiles.delete(blob));
    }
    const args = ['diff', '--no-index', ...PATCH, '--', await file, '-'];
    const [diff] = await this.patch(args, normalize(text));
    return diff?.hunks ?? [];
  }

  /** A stored file's content. An empty id stands for a file that is not there. */
  async blob(id: string): Promise<string> {
    return id === '' ? '' : this.git(['cat-file', 'blob', id]);
  }

  /** `diff --no-index` can read one side from a pipe; the other has to be a file. */
  private async writeBase(blob: string): Promise<string> {
    const content = await this.blob(blob);
    if (this.disposed) throw new Error('shut down while reading');
    this.scratch ??= mkdtempSync(join(tmpdir(), 'gitray-'));
    const file = join(this.scratch, blob || 'empty');
    await writeFile(file, normalize(content));
    return file;
  }

  private async inBatches(
    files: readonly string[][],
    read: (paths: string[]) => Promise<FileDiff[]>
  ): Promise<FileDiff[]> {
    const batches: string[][] = [];
    let room = 0;
    for (const names of files) {
      const size = names.reduce((total, name) => total + name.length + 3, 0);
      if (size > room) {
        batches.push([]);
        room = MAX_PATH_CHARS;
      }
      batches[batches.length - 1].push(...names);
      room -= size;
    }
    return (await Promise.all(batches.map(read))).flat();
  }

  /**
   * Take away the copies of your files. At once rather than in the background, because the
   * editor may be closing and nothing that is still pending then gets to finish.
   */
  dispose(): void {
    this.disposed = true;
    if (!this.scratch) return;
    try {
      // A git process that is just finishing can hold on to a file for a moment.
      rmSync(this.scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 25 });
    } catch {
      // The system clears its temporary folder in the end.
    }
  }
}

/**
 * For every command that reads content: paths are names rather than patterns and arrive
 * unquoted, and a file too large to be worth comparing line by line is treated as binary.
 */
const CONTENT = [
  '--literal-pathspecs',
  '-c',
  'core.quotePath=false',
  '-c',
  'core.bigFileThreshold=8m'
];

/** `diff-tree --stdin` reads a commit and then the parent to compare it with. */
const stdin = (spans: readonly Span[]): string =>
  spans.map(({ base, tip }) => `${tip} ${base}\n`).join('');

/** The editor writes drive letters in lower case and git does not; one of them has to give. */
const spell = (folder: string): string =>
  resolve(folder).replace(/^[A-Z]:/, (drive) => drive.toLowerCase());

/** One spelling for both sides of a comparison: no byte order mark, no carriage returns. */
const normalize = (text: string): string => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

/**
 * GitHub leaves the pull request's number in what it merges: `Merge pull request #12 from`
 * for a merge commit, a trailing `(#12)` for a squash. A direct push has neither.
 */
function parseCommit(line: string): Commit {
  const [sha, author, date, ...rest] = line.split(FIELD);
  const subject = rest.join(FIELD);
  const number =
    /^Merge pull request #(\d+)\b/.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
  return { sha, author, date, subject, prNumber: number ? Number(number[1]) : undefined };
}
