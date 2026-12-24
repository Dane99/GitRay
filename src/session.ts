/**
 * One repository, kept up to date.
 *
 * Two kinds of pass do that. A *sync* asks GitHub what is open and fetches whatever is new. A
 * *scan* compares that with your working copy, and is only ever local git. They run apart
 * from each other, so a slow connection never holds up what can be answered here: saving,
 * committing, and switching branches each need a scan and nothing else. Typing needs less
 * still, a second look at the one file.
 *
 * Everything on screen reads from here, so the editor, the sidebar, and the status bar
 * cannot disagree.
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { oneAtATime } from './core/async.js';
import { readConfig, type Config } from './core/config.js';
import { matchesAny } from './core/glob.js';
import { log } from './core/log.js';
import type { Change, Mainline, Problem, PullRequest, Region, Source } from './core/types.js';
import { Analyzer, type Tip } from './model/analyzer.js';
import { assignHues, MAINLINE_HUE } from './model/palette.js';
import { type Git, mainlineRef, prNumberOf, prRef } from './providers/git.js';
import { GitHubError, listPullRequests, type Listing } from './providers/github.js';
import { chooseRemote, parseRemoteUrl, type RemoteRepository } from './providers/remote.js';

/** How long after the last keystroke, or the last of several saves, to look again. */
const SETTLE_MS = 200;
/** Coming back to the window does not ask GitHub again this soon after the last time. */
const MIN_SYNC_GAP_MS = 5_000;
/** How often to fetch the mainline when GitHub is not there to say whether it moved. */
const BLIND_FETCH_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 10 * 60_000;

/** What GitHub last said. Kept across restarts, so a new window starts with an answer. */
interface Known {
  branch?: string;
  viewer?: string;
  pullRequests: PullRequest[];
}

export interface HotFile {
  path: string;
  /** Everything that meets or nearly meets your work, in order. */
  regions: Region[];
  collisions: number;
}

export class Session implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Something the sidebar or the status bar shows is different. */
  readonly onDidChange = this.changed.event;
  private readonly fileChanged = new vscode.EventEmitter<string | undefined>();
  /** What to draw in one file is different, or possibly in any of them. */
  readonly onDidChangeFile = this.fileChanged.event;

  config: Config;
  /** Open pull requests being watched, most recently updated first. */
  pullRequests: readonly PullRequest[] = [];
  mainline: Mainline | undefined;
  /** The GitHub repository the pull requests are on. */
  hosted: RemoteRepository | undefined;
  /** When GitHub last answered. */
  lastSync: number | undefined;
  /** Whether there is an answer at all. Until then, "nothing" only means "not yet". */
  ready = false;

  private readonly analyzer: Analyzer;
  private results = new Map<string, Region[]>();
  /** Moves whenever a scan finishes, so slower work can tell it was overtaken. */
  private epoch = 0;
  private visible: readonly string[] = [];
  private shown = '';

  private known: Known;
  private hues = new Map<string, number>();
  private remote: string | undefined;
  /** The branch you are on. */
  private branch: string | undefined;
  private refs: ReadonlyMap<string, string> | undefined;
  private shallow = false;
  private problems: { sync?: Problem; scan?: Problem } = {};

  private failures = 0;
  private lastAttempt = 0;
  private lastBlindFetch = 0;
  private focused = vscode.window.state.focused;
  private pollTimer: NodeJS.Timeout | undefined;
  private scanTimer: NodeJS.Timeout | undefined;
  private readonly typingTimers = new Map<string, NodeJS.Timeout>();
  private readonly disposables: vscode.Disposable[];
  private disposed = false;

  private readonly refresh = oneAtATime(() => this.runSync());
  private readonly scan = oneAtATime(() => this.runScan());

  constructor(
    readonly git: Git,
    gitDir: string,
    readonly folder: vscode.WorkspaceFolder,
    private readonly memory: vscode.Memento
  ) {
    this.analyzer = new Analyzer(git);
    this.config = readConfig(folder.uri);
    this.known = memory.get<Known>(this.memoryKey) ?? { pullRequests: [] };
    this.applyKnown();

    const scanSoon = () => this.scanSoon();
    const edited = (uri: vscode.Uri) => {
      if (this.concerns(this.pathOf(uri))) this.scanSoon();
    };
    this.disposables = [
      this.changed,
      this.fileChanged,
      // HEAD itself moves on a checkout. Its log moves on everything: a commit, a reset, a pull.
      ...watch(gitDir, 'HEAD', scanSoon),
      ...watch(path.join(gitDir, 'logs'), 'HEAD', scanSoon),
      // Files also change outside the editor: a formatter, a generator, an agent at work.
      ...watch(folder.uri.fsPath, '**/*', edited),
      vscode.workspace.onDidSaveTextDocument((document) => edited(document.uri)),
      vscode.workspace.onDidChangeTextDocument(({ document }) => this.typed(document)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('gitray', folder.uri)) this.reconfigure();
      }),
      vscode.window.onDidChangeWindowState(({ focused }) => this.refocus(focused))
    ];
  }

  /** Start from what is already here, and go and ask in the meantime. */
  start(): void {
    void this.scan();
    void this.sync();
  }

  /** Ask GitHub, fetch what is new, and look again. Resolves once that is on screen. */
  async sync(): Promise<void> {
    await this.refresh();
    await this.scan();
  }

  // --- What the surfaces read ---------------------------------------------------------------

  /** The repository root, which is what links and documents name it by. */
  get id(): string {
    return this.git.root;
  }

  get label(): string {
    return this.folder.name;
  }

  get problem(): Problem | undefined {
    return this.problems.sync ?? this.problems.scan;
  }

  /** What to draw in a file, given how much you asked to see. */
  regions(file: string): readonly Region[] {
    const regions = this.results.get(file) ?? [];
    switch (this.config.decorationMode) {
      case 'off':
        return [];
      case 'collisionsOnly':
        return regions.filter((region) => region.severity !== 'ambient');
      default:
        return regions;
    }
  }

  /** Files where somebody's work meets or nearly meets yours, the worst first. */
  hotFiles(): HotFile[] {
    return [...this.results]
      .map(([file, all]) => {
        const regions = all.filter((region) => region.severity !== 'ambient');
        const collisions = regions.filter((region) => region.severity === 'collision').length;
        return { path: file, regions, collisions };
      })
      .filter((file) => file.regions.length > 0)
      .sort((a, b) => b.collisions - a.collisions || a.path.localeCompare(b.path));
  }

  collisionCount(): number {
    return this.hotFiles().reduce((total, file) => total + file.collisions, 0);
  }

  /** The pull request with this number as a set of changes, or the mainline for undefined. */
  source(pr: number | undefined): Source | undefined {
    return this.analyzer.sources.find((source) => source.pr?.number === pr);
  }

  /** The files a pull request changes, less the ones you asked not to hear about. */
  changesOf(pr: PullRequest): Change[] {
    const changes = this.source(pr.number)?.changes.values() ?? [];
    return [...changes].filter((change) => !this.isIgnored(change.path));
  }

  /**
   * Is this the pull request for the branch you are on?
   *
   * Then it is your own work as you last pushed it, and after an amend or a rebase it would
   * collide with itself. Another fork can have a branch by the same name, so that one also
   * has to be yours.
   */
  isCurrent(pr: PullRequest): boolean {
    if (pr.headRefName !== this.branch) return false;
    return !pr.isCrossRepository || pr.author === this.known.viewer;
  }

  hueOf({ pr }: Source): number {
    return pr ? (this.hues.get(pr.author) ?? 0) : MAINLINE_HUE;
  }

  /** Repo-relative with forward slashes, which is how git and GitHub spell a path. */
  pathOf(uri: vscode.Uri): string | undefined {
    if (uri.scheme !== 'file') return undefined;
    const relative = path.relative(this.git.root, uri.fsPath);
    const outside = relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`);
    return outside || path.isAbsolute(relative) ? undefined : relative.split(path.sep).join('/');
  }

  /** Your copy of a file, given its path where your branch left the mainline. */
  uriOf(from: string): vscode.Uri {
    return vscode.Uri.file(path.join(this.git.root, ...this.analyzer.yourPath(from).split('/')));
  }

  // --- Reacting -----------------------------------------------------------------------------

  /** Say which files are on screen, so that what belongs in them is ready. */
  async show(files: readonly string[]): Promise<void> {
    this.visible = files;
    const missing = files.filter((file) => !this.results.has(file) && this.concerns(file));
    if (missing.length === 0) return;
    const epoch = this.epoch;
    const found = await this.attempt(() => this.analyze(missing));
    // A scan that finished in the meantime covered these files too, and knew more.
    if (!found || epoch !== this.epoch) return;
    for (const [file, regions] of found) this.results.set(file, regions);
    this.announce();
  }

  private typed(document: vscode.TextDocument): void {
    const file = this.pathOf(document.uri);
    if (!this.concerns(file)) return;
    // Undone, or reverted, to what is on disk: the working copy is the truth again.
    if (!document.isDirty) return this.scanSoon();
    clearTimeout(this.typingTimers.get(file));
    const look = () => {
      this.typingTimers.delete(file);
      void this.recheck(file, document);
    };
    this.typingTimers.set(file, setTimeout(look, SETTLE_MS));
  }

  private async recheck(file: string, document: vscode.TextDocument): Promise<void> {
    const { version } = document;
    for (;;) {
      const epoch = this.epoch;
      const found = await this.attempt(() => this.analyze([file]));
      // Typed in again since, which has already asked for another look.
      if (!found || this.disposed || document.version !== version) return;
      if (epoch !== this.epoch) continue;
      this.results.set(file, found.get(file) ?? []);
      return this.announce(file);
    }
  }

  private scanSoon(): void {
    clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => void this.scan(), SETTLE_MS);
  }

  private reconfigure(): void {
    this.config = readConfig(this.folder.uri);
    this.applyKnown();
    this.changed.fire();
    this.fileChanged.fire(undefined);
    void this.sync();
  }

  /** Nobody is looking at a window in the background, so it asks nothing of the network. */
  private refocus(focused: boolean): void {
    if (focused === this.focused) return;
    this.focused = focused;
    if (!focused) clearTimeout(this.pollTimer);
    else if (Date.now() - this.lastAttempt > MIN_SYNC_GAP_MS) void this.sync();
    else this.schedulePoll();
  }

  private schedulePoll(): void {
    clearTimeout(this.pollTimer);
    const interval = this.config.refreshInterval * 1000;
    if (interval <= 0 || !this.focused || this.disposed) return;
    // Twice as long after each failure in a row, so a dead connection is not hammered.
    const patient = Math.min(interval * 2 ** Math.min(this.failures, 10), MAX_BACKOFF_MS);
    this.pollTimer = setTimeout(() => void this.sync(), Math.max(interval, patient, 5_000));
  }

  /** Tell the surfaces, unless all they could do is show the same thing again. */
  private announce(file?: string): void {
    this.fileChanged.fire(file);
    const tips = this.analyzer.sources.map((source) => source.tip);
    const hot = this.hotFiles().map((each) => [
      each.path,
      each.regions.map(({ source, severity, line, distance }) => [source.pr?.number, severity, line, distance])
    ]);
    const landed = [this.mainline?.branch, this.mainline?.base, this.mainline?.tip];
    const now = JSON.stringify([this.ready, this.problem, this.pullRequests, landed, tips, hot]);
    if (now === this.shown) return;
    this.shown = now;
    this.changed.fire();
  }

  /** Nothing may escape from a timer or an event, so a failure is logged and gives nothing. */
  private async attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      if (!this.disposed) log.error(this.label, error);
      return undefined;
    }
  }

  // --- Sync: what is open, and is it here ---------------------------------------------------

  private async runSync(): Promise<void> {
    if (this.disposed) return;
    this.lastAttempt = Date.now();
    const problem = await this.attempt(() => this.askAndFetch().then((found) => ({ found })));
    this.problems.sync = problem ? problem.found : { message: 'GitRay could not sync. The log has the details.' };
    this.ready = true;
    this.schedulePoll();
  }

  /** Returns what went wrong, when something did. */
  private async askAndFetch(): Promise<Problem | undefined> {
    const { config } = this;
    const [remotes, refs] = await Promise.all([this.git.remotes(), this.git.refs()]);
    this.refs = refs;

    const remote = chooseRemote(remotes, config.remote);
    if (!remote) {
      return {
        message: config.remote
          ? `\`gitray.remote\` is set to \`${config.remote}\`, but this repository has no remote by that name.`
          : 'This repository has no remote, so there are no pull requests to watch.'
      };
    }
    this.remote = remote.name;
    this.hosted = parseRemoteUrl(remote.url);

    const { listing, problem } = await this.askGitHub(remote.name);
    const wanted: string[] = [];
    if (listing) {
      this.lastSync = Date.now();
      const { mainline, viewer, pullRequests } = listing;
      this.known = { branch: mainline?.branch, viewer, pullRequests };
      void this.memory.update(this.memoryKey, this.known);
      this.applyKnown();
      this.ready = true;
      // The list is worth showing at once. The fetch behind it can take a while.
      this.announce();
      await this.forgetClosed(refs);
      for (const pr of this.pullRequests) {
        const ref = prRef(pr.number);
        if (refs.get(ref) !== pr.headRefOid) wanted.push(`+refs/pull/${pr.number}/head:${ref}`);
      }
    }

    const branch = await this.mainlineBranch();
    const ref = branch && mainlineRef(branch);
    const moved = listing
      ? listing.mainline && listing.mainline.tip !== refs.get(ref ?? '')
      : Date.now() - this.lastBlindFetch > BLIND_FETCH_MS;
    if (branch && moved) {
      if (!listing) this.lastBlindFetch = Date.now();
      wanted.push(`+refs/heads/${branch}:${ref}`);
    }

    // Fetching into a shallow clone would not make it any easier to compare.
    if (wanted.length === 0 || this.shallow) return problem;
    try {
      log.info(`${this.label}: fetching ${wanted.length} ref(s) from ${remote.name}`);
      await this.git.fetch(remote.name, wanted);
      return problem;
    } catch (error) {
      log.warn(`${this.label}: ${error instanceof Error ? error.message : String(error)}`);
      if (listing) this.failures++;
      return (
        problem ?? {
          message: `Could not fetch from \`${remote.name}\`, so marks may be missing or out of date. If the pull requests are on another remote, set \`gitray.remote\`.`
        }
      );
    } finally {
      this.refs = await this.git.refs();
    }
  }

  private async askGitHub(remote: string): Promise<{ listing?: Listing; problem?: Problem }> {
    const { hosted, config } = this;
    if (!hosted) {
      return { problem: { message: `The \`${remote}\` remote does not point at a GitHub repository.` } };
    }
    try {
      const listing = await listPullRequests(hosted, config.mainlineBranch);
      if (this.failures > 0) log.info(`${this.label}: GitHub is answering again`);
      this.failures = 0;
      if (listing.mainline || !config.mainlineBranch) return { listing };
      const message = `\`gitray.mainline.branch\` is set to \`${config.mainlineBranch}\`, but ${hosted.owner}/${hosted.name} has no such branch.`;
      return { listing, problem: { message } };
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      log.warn(`${this.label}: ${error.message}`);
      // Only a connection comes back by itself. For the rest, the wait would be for nothing.
      this.failures = error.kind === 'unreachable' ? this.failures + 1 : 0;
      return { problem: { message: error.message, signIn: error.kind === 'signed-out' } };
    }
  }

  /**
   * Drop the refs of pull requests that are no longer open. Judged by everything that is
   * open rather than by what is watched here: another window may be watching the rest.
   */
  private async forgetClosed(refs: ReadonlyMap<string, string>): Promise<void> {
    const open = new Set(this.known.pullRequests.map((pr) => pr.number));
    const closed = [...refs.keys()].filter((ref) => {
      const number = prNumberOf(ref);
      return number !== undefined && !open.has(number);
    });
    await this.git.deleteRefs(closed);
  }

  private get memoryKey(): string {
    return `gitray:${this.git.root}`;
  }

  private applyKnown(): void {
    const { includeDrafts } = this.config;
    this.pullRequests = this.known.pullRequests.filter((pr) => includeDrafts || !pr.isDraft);
    this.hues = assignHues(this.pullRequests.map((pr) => pr.author));
  }

  private async mainlineBranch(): Promise<string | undefined> {
    const named = this.config.mainlineBranch || this.known.branch;
    return named || (this.remote ? this.git.defaultBranch(this.remote) : undefined);
  }

  // --- Scan: where it meets your work -------------------------------------------------------

  private async runScan(): Promise<void> {
    if (this.disposed) return;
    const done = await this.attempt(async () => {
      await this.lookAtEverything();
      return true;
    });
    if (this.disposed) return;
    if (!done) this.problems.scan = { message: 'GitRay could not read this repository. The log has the details.' };
    this.announce();
  }

  private async lookAtEverything(): Promise<void> {
    this.refs ??= await this.git.refs();
    const { sha: head, branch: current, shallow } = await this.git.head();
    this.shallow = shallow;
    this.branch = current;
    // Without the history there is no telling where two branches parted, and a wrong guess
    // would put marks on the wrong lines.
    this.problems.scan = shallow
      ? { message: 'This is a shallow clone, so GitRay cannot tell where branches parted. Run `git fetch --unshallow`.' }
      : undefined;
    if (!head || shallow) {
      this.analyzer.clear();
      this.results = new Map();
      this.epoch++;
      this.mainline = undefined;
      return;
    }

    const { branch, tips } = await this.readTips();
    const changed = await this.analyzer.refresh(head, tips);

    const unsaved = this.unsaved();
    const versions = new Map([...unsaved].map(([file, document]) => [file, document.version]));
    const files = new Set([...changed, ...unsaved.keys(), ...this.visible]);
    const [found, mainline] = await Promise.all([
      this.analyze([...files].filter((file) => this.concerns(file))),
      this.readMainline(branch)
    ]);

    for (const [file, document] of this.unsaved()) {
      if (versions.get(file) === document.version) continue;
      // Typed in while this ran, so this is about older text. What is on screen is closer, and
      // it is worth another look now that everything else may have changed.
      const shown = this.results.get(file);
      if (shown) found.set(file, shown);
      this.typed(document);
    }
    this.mainline = mainline;
    this.results = found;
    this.epoch++;
    if (this.analyzer.sources.length > 0) this.ready = true;
  }

  /** Everything to compare with that has been fetched, the mainline first. */
  private async readTips(): Promise<{ branch?: string; tips: Tip[] }> {
    const refs = this.refs ?? new Map<string, string>();
    const tips: Tip[] = [];
    const branch = await this.mainlineBranch();
    if (branch) {
      // Until GitRay has a copy of its own, whatever you last fetched yourself will do.
      const yours = `refs/remotes/${this.remote}/${branch}`;
      const tip = refs.get(mainlineRef(branch)) ?? (this.remote && (await this.git.resolve(yours)));
      if (tip) tips.push({ tip });
    }
    for (const pr of this.pullRequests) {
      const tip = refs.get(prRef(pr.number));
      if (tip) tips.push({ pr, tip, yours: this.isCurrent(pr) });
    }
    return { branch, tips };
  }

  private async readMainline(branch: string | undefined): Promise<Mainline | undefined> {
    const source = this.source(undefined);
    if (!branch || !source) return undefined;
    const { base, tip } = source;
    if (this.mainline?.base === base && this.mainline.tip === tip) return this.mainline;
    return { branch, base, tip, commits: base === tip ? [] : await this.git.log(source) };
  }

  private analyze(files: readonly string[]): Promise<Map<string, Region[]>> {
    const unsaved = this.unsaved();
    return this.analyzer.analyze(new Map(files.map((file) => [file, unsaved.get(file)?.getText()])));
  }

  /** Is this a file somebody else is changing, and one you want to hear about? */
  private concerns(file: string | undefined): file is string {
    return file !== undefined && this.analyzer.isTouched(file) && !this.isIgnored(file);
  }

  private isIgnored(file: string): boolean {
    return matchesAny(file, this.config.ignoreGlobs);
  }

  /** Files changed in an editor and not saved yet. */
  private unsaved(): Map<string, vscode.TextDocument> {
    const documents = new Map<string, vscode.TextDocument>();
    for (const document of vscode.workspace.textDocuments) {
      const file = document.isDirty ? this.pathOf(document.uri) : undefined;
      if (file) documents.set(file, document);
    }
    return documents;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.pollTimer);
    clearTimeout(this.scanTimer);
    for (const timer of this.typingTimers.values()) clearTimeout(timer);
    for (const disposable of this.disposables) disposable.dispose();
    this.git.dispose();
  }
}

function watch(folder: string, pattern: string, react: (uri: vscode.Uri) => void): vscode.Disposable[] {
  const where = new vscode.RelativePattern(vscode.Uri.file(folder), pattern);
  const watcher = vscode.workspace.createFileSystemWatcher(where);
  return [watcher, watcher.onDidChange(react), watcher.onDidCreate(react), watcher.onDidDelete(react)];
}
