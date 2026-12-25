/**
 * One testbed, one build, one run: the real extension through a developer's day.
 *
 * `run.ts` starts one of these per testbed, each in a process of its own. The extension is
 * driven from the outside, through the same stand-in for VS Code the tests use, so any
 * version of it can be measured. Results go to `--out` as JSON.
 */

/* eslint-disable no-console */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { type Editor, gitRuns, Host, sleep, until } from '../../test/host.js';
import { LoopMonitor, percentile, Profiler, round } from './instrument.js';
import {
  cacheDir, ensureClone, loadRecording, PROJECT_ROOT, record, resetScenario, sourceRoot, type Recording
} from './prepare.js';
import { budgetFor, TESTBEDS, type PhaseName, type Testbed } from './testbeds.js';

export interface PhaseResult {
  name: PhaseName;
  /** From what set it off to the last thing it led to. */
  wallMs: number;
  /** The longest the shared thread was held at a stretch. */
  maxBlockMs: number;
  gitSpawns: number;
  /** Git processes by subcommand, most frequent first. */
  spawnsByCommand: Record<string, number>;
  heapMb: number;
  /** For input: how long each event held the thread, at the slowest one in twenty. */
  handler?: { p95Ms: number };
  /** For typing: from the last key to the last redraw. */
  settleMs?: number;
  violations: string[];
}

export interface BenchResult {
  testbed: string;
  repo: string;
  build: string;
  startedAt: string;
  environment: { node: string; git: string; cpus: number; timerFloorMs: number };
  scenario: { pullRequests: number; editedFiles: number; behind: number };
  phases: PhaseResult[];
  checks: { name: string; ok: boolean; detail: string }[];
}

const flag = (name: string): boolean => process.argv.includes(`--${name}`);
const option = (name: string): string | undefined =>
  flag(name) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined;
const say = (line: string): void => console.log(`  ${line}`);

/** Longer than the extension ever waits before reacting to something. */
const QUIET_MS = 450;

async function main(): Promise<void> {
  const testbed = TESTBEDS.find(({ id }) => id === option('testbed')) as Testbed;
  const dir = ensureClone(testbed, say);
  const recording = (!flag('refresh') && loadRecording(testbed)) || (await record(testbed, dir, say));
  const { matchesAny } = require(join(PROJECT_ROOT, 'src/core/glob.ts'));
  const { contributes } = require(join(PROJECT_ROOT, 'package.json'));
  const ignored: string[] = contributes.configuration.properties['gitray.ignoreGlobs'].default;
  const scenario = resetScenario(testbed, dir, recording, (path) => matchesAny(path, ignored));
  say(`${scenario.edited.length} files edited, ${testbed.behind} commits behind ${testbed.branch}`);

  const host = new Host(dir);
  // The run decides when to look, and everything the recording has takes part.
  host.settings = { 'gitray.refreshInterval': 0, 'gitray.includeDrafts': true };
  replay(testbed, recording);

  const monitor = new LoopMonitor();
  monitor.start();
  await sleep(500);
  const timerFloorMs = monitor.stop();

  const phases: PhaseResult[] = [];
  const checks: BenchResult['checks'] = [];
  const check = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const measure = async (name: PhaseName, trigger: () => unknown): Promise<PhaseResult> => {
    const since = gitRuns.length;
    const profiler = flag('profile') ? new Profiler() : undefined;
    await profiler?.start();
    monitor.start();
    const started = performance.now();
    await trigger();
    const ended = await quiet(host);
    const maxBlockMs = monitor.stop();
    if (profiler) {
      mkdirSync(join(cacheDir(), 'profiles'), { recursive: true });
      await profiler.stop(join(cacheDir(), 'profiles', `${testbed.id}-${name}.cpuprofile`));
    }
    const runs = gitRuns.slice(since);
    const count = (command: string) => runs.filter((run) => run.command === command).length;
    const commands = [...new Set(runs.map(({ command }) => command))].sort((a, b) => count(b) - count(a));
    const phase: PhaseResult = {
      name,
      wallMs: round(ended - started),
      maxBlockMs,
      gitSpawns: runs.length,
      spawnsByCommand: Object.fromEntries(commands.map((command) => [command, count(command)])),
      heapMb: round(process.memoryUsage().heapUsed / 2 ** 20),
      violations: []
    };
    phases.push(phase);
    say(`${name.padEnd(10)} ${String(phase.wallMs).padStart(8)} ms   held ${String(maxBlockMs).padStart(6)} ms   ${String(runs.length).padStart(4)} git`);
    return Object.assign(phase, { ended });
  };

  // --- The window opens.
  const src = sourceRoot(option('src'), say);
  // Compiling TypeScript, and Node's first use of `Response`, are not what is being measured.
  const extension = host.load(join(src, 'src', 'extension.ts'));
  Response.json({});
  await sleep(200);
  await measure('startup', () => extension.activate(host.context));
  await until('pull requests are loaded', async () => (await host.rows()).length > 0);
  const { session } = (await host.rows())[0].node;
  const collisions = (): string[] =>
    session.hotFiles().flatMap(({ path, regions }: any) =>
      regions
        .filter(({ severity }: any) => severity === 'collision')
        .map(({ source, line }: any) => `${path}:${line} #${source.pr?.number}`)
    );
  const first = collisions();
  check('pull requests loaded', session.pullRequests.length > 0, `${session.pullRequests.length} open`);
  check('nothing is wrong', session.problem === undefined, session.problem?.message ?? 'ready');
  check('collisions found', first.length > 0, `${first.length} in ${session.hotFiles().length} files`);
  check('what landed is noticed', (session.mainline?.commits.length ?? 0) === testbed.behind, `${session.mainline?.commits.length} commits`);
  checkAgainstGit(dir, session, check);

  // --- A refresh finds nothing new.
  await measure('refresh', () => host.run('gitray.refresh'));
  check('looking again gives the same answer', collisions().join() === first.join(), `${collisions().length} collisions`);

  // --- You open a file somebody else is working on, type in it, and move around.
  const target = session.hotFiles()[0];
  let editor!: Editor;
  await measure('open-file', () => (editor = host.open(join(dir, ...target.path.split('/')), target.regions[0].line)));
  const marked = () => host.marks(editor).length;
  check('the open file is marked', marked() > 0, `${marked()} marks in ${target.path}`);

  let lastKey = 0;
  const typing = await measure('typing', async () => {
    for (let i = 0; i < 40; i++) {
      editor.edit((lines) => (lines[editor.selection.active.line] += 'x'));
      editor.moveTo(editor.selection.active.line);
      lastKey = performance.now();
      await sleep(80);
    }
  });
  typing.handler = { p95Ms: percentile(host.held.splice(0), 0.95) };
  typing.settleMs = round((typing as unknown as { ended: number }).ended - lastKey);
  check('the marks survive typing', marked() > 0, `${marked()} marks`);

  const cursor = await measure('cursor', async () => {
    const { line } = editor.selection.active;
    for (let i = 0; i < 60; i++) {
      editor.moveTo(line + (i < 30 ? i : 60 - i));
      await sleep(25);
    }
  });
  cursor.handler = { p95Ms: percentile(host.held, 0.95) };

  // --- You save, and commit.
  await measure('save', () => editor.save());
  execFileSync('git', ['commit', '-q', '-am', 'perf: commit your work'], { cwd: dir });
  await measure('commit', () => host.fileChanged(join(dir, '.git', 'logs', 'HEAD')));
  check('collisions survive a commit', collisions().length > 0, `${collisions().length} collisions`);

  host.shutDown();
  check('nothing was logged as an error', host.errors.length === 0, host.errors[0]?.slice(0, 200) ?? 'none');

  for (const phase of phases) {
    delete (phase as { ended?: number }).ended;
    const { maxBlockMs, wallMs, gitSpawns, handlerP95Ms, settleMs } = budgetFor(testbed, phase.name);
    const limits: [string, number | undefined, number | undefined][] = [
      ['held ms', phase.maxBlockMs, maxBlockMs], ['wall ms', phase.wallMs, wallMs], ['git', phase.gitSpawns, gitSpawns],
      ['input p95 ms', phase.handler?.p95Ms, handlerP95Ms], ['settle ms', phase.settleMs, settleMs]
    ];
    for (const [name, value = 0, limit = Infinity] of limits) if (value > limit) phase.violations.push(`${name} ${value} > ${limit}`);
  }
  const commit = execFileSync('git', ['describe', '--always', '--dirty'], { cwd: src, encoding: 'utf8' }).trim();
  const result: BenchResult = {
    testbed: testbed.id,
    repo: testbed.repo,
    build: `${option('src') ?? 'working tree'} (${commit})`,
    startedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      git: execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(),
      cpus: cpus().length,
      timerFloorMs
    },
    scenario: { pullRequests: session.pullRequests.length, editedFiles: scenario.edited.length, behind: testbed.behind },
    phases,
    checks
  };
  const out = option('out') as string;
  writeFileSync(out, JSON.stringify(result, null, 2));
  writeFileSync(out.replace(/json$/, 'log'), host.log.join('\n'));
}

/** Wait until nothing has happened for a while, and return when the last thing did. */
async function quiet(host: Host): Promise<number> {
  let last = performance.now();
  let seen = '';
  for (;;) {
    const now = `${gitRuns.length} ${gitRuns.filter(({ ms }) => ms === undefined).length} ${JSON.stringify(host.costs)}`;
    if (now !== seen) {
      seen = now;
      last = performance.now();
    } else if (gitRuns.every(({ ms }) => ms !== undefined) && performance.now() - last > QUIET_MS) {
      const ends = gitRuns.map(({ startedAt, ms = 0 }) => startedAt + ms);
      return Math.max(last, ends[ends.length - 1] ?? 0);
    }
    await sleep(10);
  }
}

/** Answer for GitHub from the recording. */
function replay(testbed: Testbed, recording: Recording): void {
  const { repository } = (recording.payload as { data: { repository: object } }).data;
  const mainline = { name: testbed.branch, target: { oid: recording.tip } };
  globalThis.fetch = async () => Response.json({ data: { repository: { ...repository, mainline } } });
}

/**
 * Really merge every pull request into your work, and see whether GitRay called it: each file
 * you edited, against each pull request. Two kinds of conflict are left alone. Where the pull
 * request conflicts with the mainline already, it is not yours. And where it is stacked on
 * another one that conflicts too, GitRay reports that once, for the other one.
 */
function checkAgainstGit(dir: string, session: any, check: (name: string, ok: boolean, detail: string) => void): void {
  const git = (args: string[], input?: string) => {
    const { stdout } = spawnSync('git', args, { cwd: dir, input, encoding: 'utf8', maxBuffer: 2 ** 30 });
    return stdout;
  };
  const mine = git(['stash', 'create']).trim();
  const sources = session.analyzer.sources.filter(({ pr }: any) => pr);
  const conflicts = (ours: string): Set<string>[] => {
    const input = sources.map(({ tip }: any) => `${ours} ${tip}\n`).join('');
    const out = git(['merge-tree', '--write-tree', '--stdin', '--name-only', '--no-messages', '-z'], input);
    // For each merge: whether it was clean, the tree, and the files in conflict, then an empty field.
    return out.split('\0\0').filter(Boolean).map((merge) => new Set(merge.replace(/^\0/, '').split('\0').slice(2)));
  };
  const [real, already] = [conflicts(mine), conflicts(session.mainline.base)];
  let called = 0;
  const wrong: string[] = [];
  sources.forEach((source: any, index: number) => {
    const said = new Set<string>(
      session.hotFiles().flatMap(({ regions }: any) =>
        regions.filter((region: any) => region.source === source && region.severity === 'collision').map(({ change }: any) => change.path)
      )
    );
    const parent = source.parent
      ? sources.findIndex(({ pr }: any) => pr.headRefName === source.pr.baseRefName)
      : -1;
    for (const file of new Set([...said, ...real[index]])) {
      if (already[index].has(file) || real[parent]?.has(file)) continue;
      if (said.has(file) === real[index].has(file)) called++;
      else wrong.push(`#${source.pr.number} ${file} (${said.has(file) ? 'false alarm' : 'missed'})`);
    }
  });
  check(
    'agrees with git about every conflict',
    wrong.length === 0 && real.length === sources.length && called > 0,
    `${called} conflicts called right across ${sources.length} merges${wrong.length > 0 ? `, ${wrong.length} wrong: ${wrong.slice(0, 5).join(', ')}` : ''}`
  );
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
