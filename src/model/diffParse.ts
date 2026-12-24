/**
 * Readers for git's diff output.
 *
 * Both take text as it arrives rather than all at once. A repository's pull requests can add
 * up to megabytes of output, and parsing it in one go would hold the thread the whole editor
 * shares; a chunk at a time, no single step is long enough to notice.
 */

import type { Change, FileDiff, Hunk } from '../core/types.js';

/** A commit id on a line of its own, which `diff-tree --stdin` prints before each diff. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const STATUS: Record<string, Change['status']> = { A: 'added', D: 'deleted', R: 'renamed' };

/** Git writes "no such file" as an id of all zeros. */
const blobId = (id: string): string => (/^0+$/.test(id) ? '' : id);

/** Reads `--raw -z` output: which files changed, without saying how. */
export class ListingReader {
  /** Changes by the commit they were listed under; '' when git was asked about just one. */
  readonly changes = new Map<string, Change[]>();
  private current: Change[] | undefined;
  private pending: Change | undefined;
  private rest = '';

  push(text: string): void {
    const tokens = (this.rest + text).split('\0');
    this.rest = tokens.pop() as string;
    for (const token of tokens) this.token(token);
  }

  private token(token: string): void {
    if (this.pending) {
      // One path follows each entry, or two for a rename: the old one, then the new one.
      if (this.pending.from === '') this.pending.from = token;
      this.pending.path = token;
      if (this.pending.status === 'renamed') {
        this.pending = { ...this.pending, status: 'modified' };
        return;
      }
      this.listed(this.pending);
      this.pending = undefined;
      return;
    }
    if (token.startsWith(':')) {
      // `:<old mode> <new mode> <old id> <new id> <status>`
      const [, , oldId, newId, status] = token.split(' ');
      this.pending = {
        path: '',
        from: '',
        status: STATUS[status[0]] ?? 'modified',
        oldId: blobId(oldId),
        newId: blobId(newId)
      };
    } else if (COMMIT.test(token.trim())) {
      this.current = [];
      this.changes.set(token.trim(), this.current);
    }
  }

  private listed(change: Change): void {
    if (!this.current) this.changes.set('', (this.current = []));
    if (change.from !== change.path) change.status = 'renamed';
    this.current.push(change);
  }
}

/** Reads `--patch --unified=0 --full-index` output. */
export class PatchReader {
  readonly files: FileDiff[] = [];
  private file: FileDiff | undefined;
  private hunk: Hunk | undefined;
  private rest = '';

  push(text: string): void {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() as string;
    for (const line of lines) this.line(line);
  }

  private line(line: string): void {
    if (this.hunk) {
      // With no context requested, a hunk is nothing but these.
      if (line.startsWith('-')) return void this.hunk.removed.push(line.slice(1));
      if (line.startsWith('+')) return void this.hunk.added.push(line.slice(1));
      if (line.startsWith('\\')) {
        // "\ No newline at end of file", about whichever side it follows.
        if (this.hunk.added.length > 0) this.hunk.unterminated = true;
        return;
      }
      this.hunk = undefined;
    }

    if (line.startsWith('diff --git ')) {
      const path = sharedPath(line.slice('diff --git '.length));
      this.file = { path, from: path, oldId: '', newId: '', hunks: [] };
      this.files.push(this.file);
      return;
    }
    if (!this.file) return;

    const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (range) {
      const [start, end] = lines(range[1], range[2]);
      const [at, to] = lines(range[3], range[4]);
      this.hunk = { start, end, at, to, removed: [], added: [] };
      this.file.hunks.push(this.hunk);
    } else if (line.startsWith('index ')) {
      const [oldId, newId] = line.slice('index '.length).split(/\.\.| /);
      Object.assign(this.file, { oldId: blobId(oldId), newId: blobId(newId) });
    } else if (line.startsWith('rename from ')) {
      this.file.from = unquote(line.slice('rename from '.length));
    } else if (line.startsWith('rename to ')) {
      this.file.path = unquote(line.slice('rename to '.length));
    } else if (line.startsWith('Binary files ')) {
      // Git cannot merge these line by line, so any two changes to one collide. Naming the
      // result keeps two people making the *same* change from counting as a conflict.
      const added = [`Binary or very large file, now ${this.file.newId.slice(0, 7)}`];
      this.file.hunks.push({ start: 0, end: 1, at: 0, to: 1, removed: [], added });
    }
  }
}

/**
 * A hunk header's numbers as a 0-based half-open range.
 *
 * An empty side names the line *before* it, 1-based, which is the same number as the
 * 0-based position after it.
 */
function lines(start: string, count: string | undefined): [number, number] {
  const first = Number(start);
  const length = count === undefined ? 1 : Number(count);
  return length === 0 ? [first, first] : [first - 1, first - 1 + length];
}

/**
 * The path in `a/<path> b/<path>`.
 *
 * Splitting on the space is ambiguous for a path that contains one, but both halves are the
 * same length whenever both sides share a name. A rename does not, and says so on lines of
 * its own.
 */
function sharedPath(names: string): string {
  return unquote(names.slice(0, (names.length - 1) / 2)).slice(2);
}

/** Undo git's C-style quoting, which a path with a quote, a tab, or a backslash still gets. */
function unquote(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  const bytes: number[] = [];
  const body = Buffer.from(raw.slice(1, -1), 'utf8');
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== 0x5c) {
      bytes.push(body[i]);
      continue;
    }
    const next = String.fromCharCode(body[++i]);
    if (next >= '0' && next <= '7') {
      bytes.push(parseInt(body.toString('latin1', i, i + 3), 8));
      i += 2;
    } else {
      bytes.push(escapes[next] ?? body[i]);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}
