/**
 * A repository on GitHub, your clone of it, and the people working in it.
 *
 * The remote is a real one: `origin` is a github.com address, and git is told to reach it
 * through a script instead of ssh. So GitRay fetches the way it always does, over git's own
 * protocol, and a test can take the connection down or leave it hanging.
 *
 * Both repositories are laid out by hand rather than with `git init` and `git clone`, and
 * share their objects. Starting a process is most of what a test costs, on Windows
 * especially, and this way there can be hundreds of them.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Host, spawn } from './host.js';

/** File contents by path. Null deletes the file, and a pair moves it: `[old path, content]`. */
export type Files = Record<string, string | Buffer | null | [from: string, content: string]>;
/** Anything that says when a test is over. */
type Test = { after(done: () => unknown): void };

// Nobody's own configuration should decide whether a test passes. This covers the extension too.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'You',
  GIT_AUTHOR_EMAIL: 'you@example.invalid',
  GIT_COMMITTER_NAME: 'You',
  GIT_COMMITTER_EMAIL: 'you@example.invalid'
});

export function git(cwd: string, args: readonly string[], { input, ok = [0] }: { input?: Buffer; ok?: number[] } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, windowsHide: true });
    const out: Buffer[] = [];
    let error = '';
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => (error += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (ok.includes(code ?? -1)) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new Error(`git ${args.join(' ')}\n${error}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Twenty distinct lines, so an edit can be put exactly where a test wants it. */
const LINES = Array.from({ length: 20 }, (_, index) => `const line${index + 1} = ${index + 1};`);
/** Those lines with some replaced, by 1-based number. */
export const text = (changes: Record<number, string> = {}): string =>
  `${LINES.map((line, index) => changes[index + 1] ?? line).join('\n')}\n`;

const worlds = new Map<string, World>();
globalThis.fetch = (async (url: string, init: RequestInit) => {
  const world = worlds.get(JSON.parse(String(init.body)).variables.name);
  if (!world) throw new Error('a request for a repository no test has made');
  return world.answer(url, init);
}) as typeof fetch;

export class World {
  readonly dir = mkdtempSync(join(tmpdir(), 'gitray-test-'));
  readonly name = `app${worlds.size + 1}`;
  readonly hub = join(this.dir, 'acme', `${this.name}.git`);
  /** Your clone. */
  readonly root = join(this.dir, this.name);
  /** Every branch on the server. */
  readonly tips = new Map<string, string>();
  pullRequests: any[] = [];
  /** How GitHub's API answers. */
  api: 'ok' | 'offline' | 'unauthorized' | 'missing' | 'ratelimited' = 'ok';
  readonly requests: { url: string; authorization: string; query: string; variables: any }[] = [];
  private commits = 0;

  static async create(t: Test, files: Files = { 'app.ts': text() }): Promise<World> {
    const world = new World();
    worlds.set(world.name, world);
    t.after(() => world.dispose());

    const files_ = (folder: string, contents: Record<string, string>) => {
      for (const [name, content] of Object.entries(contents)) {
        mkdirSync(dirname(join(folder, name)), { recursive: true });
        writeFileSync(join(folder, name), content);
      }
    };
    files_(world.hub, { HEAD: 'ref: refs/heads/main\n', config: '[core]\n\tbare = true\n', 'refs/keep': '', 'objects/keep': '' });
    const first = await world.commit({ ref: 'refs/heads/main', files, message: 'first' });

    const posix = (path: string) => path.split('\\').join('/');
    files_(world.dir, { 'ssh.sh': '[ -f down ] && exit 1\nwhile [ -f hanging ]; do sleep 0.1; done\nshift; eval "$1"\n' });
    files_(join(world.root, '.git'), {
      HEAD: 'ref: refs/heads/yours\n',
      'refs/heads/yours': `${first}\n`,
      'refs/remotes/origin/main': `${first}\n`,
      'refs/remotes/origin/HEAD': 'ref: refs/remotes/origin/main\n',
      'objects/info/alternates': `${posix(join(world.hub, 'objects'))}\n`,
      config:
        `[core]\n\tautocrlf = false\n\tsshCommand = "f() { cd '${posix(world.dir)}' && sh ssh.sh \\"$@\\"; }; f"\n` +
        `[ssh]\n\tvariant = simple\n[gc]\n\tauto = 0\n` +
        `[remote "origin"]\n\turl = git@github.com:acme/${world.name}.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
    });
    await world.git('reset', '-q', '--hard');
    return world;
  }

  // --- GitHub -------------------------------------------------------------------------------

  /** Take the connection down for git, or leave it hanging, or bring it back. */
  connection(state: 'up' | 'down' | 'hanging'): void {
    for (const flag of ['down', 'hanging']) rmSync(join(this.dir, flag), { force: true });
    if (state !== 'up') writeFileSync(join(this.dir, state), '');
  }

  answer(url: string, init: RequestInit): Response {
    const { query, variables } = JSON.parse(String(init.body));
    this.requests.push({ url, authorization: (init.headers as any).authorization, query, variables });
    switch (this.api) {
      case 'offline':
        throw Object.assign(new TypeError('fetch failed'), { cause: new Error('getaddrinfo ENOTFOUND api.github.com') });
      case 'unauthorized':
        return Response.json({ message: 'Bad credentials' }, { status: 401 });
      case 'ratelimited':
        return Response.json({}, { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
      case 'missing':
        return Response.json({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve' }] });
    }
    const branch: string = variables.branch ?? 'refs/heads/main';
    const oid = this.tips.get(branch);
    const mainline = oid ? { name: branch.replace('refs/heads/', ''), target: { oid } } : null;
    const repository = { mainline, pullRequests: { nodes: this.pullRequests } };
    return Response.json({ data: { viewer: { login: 'you' }, repository } });
  }

  /** Add a commit to a branch on the server, and return it. */
  async commit({ ref, from, files, message = 'change', author = 'ada' }: {
    ref: string;
    /** The branch it starts from, when it is new. */
    from?: string;
    files: Files;
    message?: string;
    author?: string;
  }): Promise<string> {
    const parent = this.tips.get(from ?? ref);
    const number = ++this.commits;
    const who = `${author} <${author}@example.invalid> ${1_780_000_000 + number * 60} +0000`;
    const parts: (string | Buffer)[] = [
      `commit ${ref}\nmark :1\nauthor ${who}\ncommitter ${who}\ndata ${Buffer.byteLength(message)}\n${message}\n`,
      parent ? `from ${parent}\n` : ''
    ];
    const quote = (path: string) => `"${path.replace(/["\\]/g, '\\$&')}"`;
    for (const [path, value] of Object.entries(files)) {
      if (value === null) {
        parts.push(`D ${quote(path)}\n`);
        continue;
      }
      if (Array.isArray(value)) parts.push(`D ${quote(value[0])}\n`);
      const content = Buffer.from(Array.isArray(value) ? value[1] : (value as string));
      parts.push(`M 100644 inline ${quote(path)}\ndata ${content.length}\n`, content, '\n');
    }
    const marks = join(this.dir, `marks-${number}`);
    const input = Buffer.concat(parts.map((part) => Buffer.from(part)));
    await git(this.hub, ['fast-import', '--quiet', '--force', `--export-marks=${marks}`], { input });
    const sha = readFileSync(marks, 'utf8').trim().split(' ')[1];
    this.tips.set(ref, sha);
    return sha;
  }

  /** Open a pull request, or push more to one that is open. */
  async propose(
    number: number,
    files: Files,
    details: { author?: string; from?: string; base?: string; branch?: string; fork?: boolean; isDraft?: boolean; title?: string } = {}
  ): Promise<void> {
    const ref = `refs/pull/${number}/head`;
    const existing = this.pullRequests.find((pr) => pr.number === number);
    const author = details.author ?? existing?.author.login ?? 'ada';
    const from = existing ? undefined : (details.from ?? 'refs/heads/main');
    const headRefOid = await this.commit({ ref, from, files, author, message: `work on ${number}` });
    const pr = existing ?? {
      number,
      title: details.title ?? `Change ${number}`,
      author: { login: author },
      headRefName: details.branch ?? `branch-${number}`,
      baseRefName: details.base ?? 'main',
      isDraft: details.isDraft ?? false,
      isCrossRepository: details.fork ?? false,
      url: `https://github.com/acme/${this.name}/pull/${number}`
    };
    Object.assign(pr, { headRefOid, updatedAt: new Date().toISOString() });
    this.pullRequests = [pr, ...this.pullRequests.filter((each) => each !== pr)];
  }

  close(number: number): void {
    this.pullRequests = this.pullRequests.filter((pr) => pr.number !== number);
  }

  /** Land a change on the mainline. */
  land(files: Files, message = 'landed', author = 'grace'): Promise<string> {
    return this.commit({ ref: 'refs/heads/main', files, message, author });
  }

  // --- You ----------------------------------------------------------------------------------

  git(...args: string[]): Promise<string> {
    return git(this.root, args);
  }

  /** Put everything on the server where a fetch of GitRay's would, without the fetch. */
  deliver(): void {
    for (const [ref, sha] of this.tips) {
      const local = ref.replace('refs/heads/', 'refs/gitray/mainline/').replace(/^refs\/pull\/(\d+)\/head$/, 'refs/gitray/pr/$1');
      this.write(`.git/${local}`, `${sha}\n`);
    }
  }

  path(file: string): string {
    return join(this.root, ...file.split('/'));
  }

  write(file: string, content: string | Buffer): void {
    mkdirSync(dirname(this.path(file)), { recursive: true });
    writeFileSync(this.path(file), content);
  }

  /** Commit everything, and let the editor notice. */
  async save(host?: Host): Promise<void> {
    await this.git('add', '-A');
    await this.git('commit', '-q', '-m', 'my work');
    host?.fileChanged(this.path('.git/logs/HEAD'));
  }

  /**
   * Ask git itself: which files conflict when this is merged into what you have right now?
   * `stash create` commits your working copy without touching anything.
   */
  async conflictsWith(ref: string): Promise<string[]> {
    const mine = (await this.git('stash', 'create')).trim() || 'HEAD';
    const merge = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', mine, ref];
    const [, ...files] = (await git(this.root, merge, { ok: [0, 1] })).split('\0');
    return [...new Set(files.filter(Boolean))].sort();
  }

  async dispose(): Promise<void> {
    // Windows can hold on to a file a moment longer than the process that had it open.
    await rm(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}
