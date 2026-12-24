/**
 * A VS Code for the extension to run in.
 *
 * Only what GitRay uses, but those parts behave: settings have scopes and announce changes,
 * documents can be typed in, and the sidebar is read row by row the way the workbench does it.
 * The tests and the benchmark share it, so both exercise the same extension.
 */

import childProcess from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import Module from 'node:module';
import { basename, join, normalize, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';

export const PROJECT = resolve(__dirname, '..');
const manifest = JSON.parse(readFileSync(join(PROJECT, 'package.json'), 'utf8'));

type Listener = (value: any) => void;

class Disposable {
  constructor(private readonly release: () => void = () => {}) {}
  dispose(): void {
    this.release();
  }
}

class EventEmitter {
  private listeners: Listener[] = [];
  readonly event = (listener: Listener): Disposable => {
    this.listeners.push(listener);
    return new Disposable(() => (this.listeners = this.listeners.filter((each) => each !== listener)));
  };
  fire(value?: unknown): void {
    for (const listener of [...this.listeners]) listener(value);
  }
  dispose(): void {
    this.listeners = [];
  }
  get size(): number {
    return this.listeners.length;
  }
}

export class Uri {
  constructor(
    readonly scheme: string,
    readonly path: string,
    readonly query = ''
  ) {}
  /** Drive letters come out in lower case, as they do in the real one. */
  get fsPath(): string {
    const path = this.path.replace(/^\/([a-zA-Z]:)/, (_, drive: string) => drive.toLowerCase());
    return normalize(path.split('/').join(sep));
  }
  static file(path: string): Uri {
    const posix = path.split(sep).join('/');
    return new Uri('file', posix.startsWith('/') ? posix : `/${posix}`);
  }
  static parse(value: string): Uri {
    const [, scheme, rest] = /^([a-z][\w+.-]*):(.*)$/i.exec(value) ?? [];
    return new Uri(scheme ?? 'file', rest ?? value);
  }
  static from({ scheme, path = '', query = '' }: { scheme: string; path?: string; query?: string }): Uri {
    return new Uri(scheme, path, query);
  }
  toString(): string {
    return `${this.scheme}:${this.path}${this.query ? `?${this.query}` : ''}`;
  }
}

class Position {
  constructor(
    readonly line: number,
    readonly character: number
  ) {}
}

class Range {
  readonly start: Position;
  readonly end: Position;
  constructor(a: number | Position, b: number | Position, c = 0, d = 0) {
    this.start = typeof a === 'number' ? new Position(a, b as number) : a;
    this.end = typeof a === 'number' ? new Position(c, d) : (b as Position);
  }
}

class MarkdownString {
  isTrusted: unknown;
  constructor(public value = '') {}
  appendMarkdown(text: string): this {
    this.value += text;
    return this;
  }
  appendCodeblock(code: string, language = ''): this {
    return this.appendMarkdown(`\n\`\`\`${language}\n${code}\n\`\`\`\n`);
  }
}

export interface Editor {
  document: any;
  selection: any;
  /** What each decoration type is currently drawing. */
  drawn: Map<any, any[]>;
  setDecorations(type: any, options: any[]): void;
  /** Change the text, the way typing does. */
  edit(change: (lines: string[]) => void): void;
  save(): void;
  moveTo(line: number): void;
}

export class Host {
  readonly log: string[] = [];
  readonly errors: string[] = [];
  /** User settings by full name, over the manifest's defaults. */
  settings: Record<string, unknown> = {};
  workspaceSettings: Record<string, unknown> = {};
  /** The GitHub session the editor holds, if any. */
  account: { accessToken: string } | undefined = { accessToken: 'token' };
  readonly sessionRequests: { provider: string; options: Record<string, unknown> }[] = [];
  readonly commands = new Map<string, (...args: any[]) => any>();
  readonly executed: { command: string; args: any[] }[] = [];
  readonly contexts: Record<string, unknown> = {};
  readonly messages: string[] = [];
  readonly opened: string[] = [];
  readonly memory = new Map<string, unknown>();
  readonly watchers: { base: string; pattern: string; changed: EventEmitter; disposed: boolean }[] = [];
  readonly status = { text: '', tooltip: undefined as any, backgroundColor: undefined as any, visible: false };
  /** What the user answers when asked to confirm something. */
  answer: string | undefined;
  /** `setDecorations` calls and sidebar reads, for the benchmark. */
  readonly costs = { decorationCalls: 0, sidebarReads: 0, sidebarMs: 0 };
  /** How long the extension held on to each keystroke and cursor movement. */
  readonly held: number[] = [];

  private tree: any;
  private hovers: any;
  private documents: any;
  private readonly events = {
    configuration: new EventEmitter(),
    folders: new EventEmitter(),
    window: new EventEmitter(),
    text: new EventEmitter(),
    saved: new EventEmitter(),
    selection: new EventEmitter(),
    editors: new EventEmitter(),
    theme: new EventEmitter()
  };
  readonly api: any;
  readonly context: any;

  constructor(...folders: string[]) {
    const { events } = this;
    const defaults = manifest.contributes.configuration.properties as Record<string, { default: unknown }>;
    const none = () => new Disposable();
    const write = (level: string) => (message: string) => {
      this.log.push(`[${level}] ${message}`);
      if (level === 'error') this.errors.push(message);
    };

    this.api = {
      Disposable, EventEmitter, Uri, Position, Range, MarkdownString,
      Hover: class { constructor(readonly contents: any[]) {} },
      ThemeColor: class { constructor(readonly id: string) {} },
      ThemeIcon: class { constructor(readonly id: string, readonly color?: any) {} },
      RelativePattern: class { constructor(readonly base: any, readonly pattern: string) {} },
      TreeItem: class {
        label: unknown;
        resourceUri: unknown;
        constructor(name: unknown, readonly collapsibleState: number) {
          if (name instanceof Uri) this.resourceUri = name;
          else this.label = name;
        }
      },
      TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
      StatusBarAlignment: { Left: 1, Right: 2 },
      OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
      DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1 },
      ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
      ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },

      window: {
        activeTextEditor: undefined,
        visibleTextEditors: [] as Editor[],
        state: { focused: true },
        activeColorTheme: { kind: 2 },
        createOutputChannel: () => ({
          debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error'),
          show: () => {}, dispose: () => {}
        }),
        createTreeView: (_id: string, { treeDataProvider }: any) => {
          this.tree = treeDataProvider;
          let pending: NodeJS.Timeout | undefined;
          const read = async () => {
            pending = undefined;
            const started = performance.now();
            await this.sidebar();
            this.costs.sidebarReads++;
            this.costs.sidebarMs += performance.now() - started;
          };
          // The workbench reads the rows again after a change, many changes at a time.
          const subscription = treeDataProvider.onDidChangeTreeData(() => (pending ??= setTimeout(read, 0)));
          return new Disposable(() => { clearTimeout(pending); subscription.dispose(); });
        },
        createStatusBarItem: () =>
          Object.assign(this.status, {
            show: () => (this.status.visible = true),
            hide: () => (this.status.visible = false),
            dispose: () => (this.status.visible = false)
          }),
        createTextEditorDecorationType: (options: any) => {
          const type = {
            options,
            dispose: () => { for (const editor of this.api.window.visibleTextEditors) editor.drawn.delete(type); }
          };
          return type;
        },
        withProgress: (_options: unknown, task: () => Promise<unknown>) => task(),
        onDidChangeActiveColorTheme: events.theme.event,
        onDidChangeVisibleTextEditors: events.editors.event,
        onDidChangeTextEditorSelection: events.selection.event,
        onDidChangeWindowState: events.window.event,
        showInformationMessage: async (message: string) => void this.messages.push(message),
        showWarningMessage: async (message: string) => { this.messages.push(message); return this.answer; },
        setStatusBarMessage: (message: string) => { this.messages.push(message); return new Disposable(); },
        showTextDocument: async (uri: Uri, options: any = {}) => this.open(uri.fsPath, options.selection?.start.line ?? 0)
      },

      workspace: {
        workspaceFolders: folders.map((folder) => ({ uri: Uri.file(folder), name: basename(folder) })),
        textDocuments: [] as any[],
        getConfiguration: (section: string) => {
          const full = (key: string) => `${section}.${key}`;
          return {
            get: (key: string, fallback?: unknown) =>
              this.workspaceSettings[full(key)] ?? this.settings[full(key)] ?? defaults[full(key)]?.default ?? fallback,
            inspect: (key: string) => ({
              globalValue: this.settings[full(key)],
              workspaceValue: this.workspaceSettings[full(key)]
            }),
            update: async (key: string, value: unknown, target: number) => {
              (target === 1 ? this.settings : this.workspaceSettings)[full(key)] = value;
              this.configured(full(key));
            }
          };
        },
        createFileSystemWatcher: ({ base, pattern }: any) => {
          const watcher = { base: base.fsPath, pattern, changed: new EventEmitter(), disposed: false };
          this.watchers.push(watcher);
          return {
            onDidChange: watcher.changed.event, onDidCreate: none, onDidDelete: none,
            dispose: () => (watcher.disposed = true)
          };
        },
        registerTextDocumentContentProvider: (_scheme: string, provider: any) => {
          this.documents = provider;
          return new Disposable();
        },
        onDidSaveTextDocument: events.saved.event,
        onDidChangeTextDocument: events.text.event,
        onDidChangeConfiguration: events.configuration.event,
        onDidChangeWorkspaceFolders: events.folders.event,
        fs: { stat: async (uri: Uri) => statSync(uri.fsPath), readFile: async (uri: Uri) => readFile(uri.fsPath) }
      },

      commands: {
        registerCommand: (name: string, run: (...args: any[]) => any) => {
          this.commands.set(name, run);
          return new Disposable(() => this.commands.delete(name));
        },
        executeCommand: async (command: string, ...args: any[]) => {
          if (command === 'setContext') this.contexts[args[0]] = args[1];
          else this.executed.push({ command, args });
        }
      },
      languages: {
        registerHoverProvider: (_selector: unknown, provider: any) => {
          this.hovers = provider;
          return new Disposable();
        }
      },
      authentication: {
        getSession: async (provider: string, _scopes: string[], options: Record<string, unknown>) => {
          this.sessionRequests.push({ provider, options });
          // Closing the dialog rejects; there being no session to find silently does not.
          if (!this.account && !options.silent) throw new Error('User did not consent to login.');
          return this.account;
        }
      },
      env: { openExternal: async (uri: Uri) => void this.opened.push(uri.toString()) }
    };
    this.context = {
      subscriptions: [] as Disposable[],
      extension: { packageJSON: manifest },
      workspaceState: {
        get: (key: string) => this.memory.get(key),
        update: async (key: string, value: unknown) => void this.memory.set(key, JSON.parse(JSON.stringify(value)))
      }
    };
  }

  // --- Running the extension ----------------------------------------------------------------

  /** Load an entry point against this host, with none of what an earlier one left behind. */
  load(entry = join(PROJECT, 'src', 'extension.ts')): any {
    for (const file of Object.keys(require.cache)) {
      if (!file.includes('node_modules') && /[\\/](src|dist)[\\/]/.test(file)) delete require.cache[file];
    }
    api = this.api;
    return require(entry);
  }

  async activate(entry?: string): Promise<void> {
    await this.load(entry).activate(this.context);
  }

  /** What the editor does with an extension when its window closes. */
  shutDown(): void {
    for (const subscription of this.context.subscriptions.splice(0)) subscription.dispose();
  }

  // --- Things a user does -------------------------------------------------------------------

  open(file: string, line = 0): Editor {
    const { window, workspace } = this.api;
    const uri = Uri.file(file);
    const disk = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    const eol = disk().includes('\r\n') ? '\r\n' : '\n';
    let lines = disk().replace(/^\uFEFF/, '').split(/\r?\n/);
    const at = (row: number) => ({ active: new Position(row, 0) });
    const document = {
      uri,
      version: 1,
      isDirty: false,
      get lineCount() { return lines.length; },
      getText: () => lines.join(eol)
    };
    const editor: Editor = {
      document,
      selection: at(line),
      drawn: new Map(),
      setDecorations: (type, options) => {
        this.costs.decorationCalls++;
        if (options.length > 0) editor.drawn.set(type, options);
        else editor.drawn.delete(type);
      },
      edit: (change) => {
        lines = [...lines];
        change(lines);
        document.version++;
        document.isDirty = document.getText() !== disk().replace(/^\uFEFF/, '');
        this.input(this.events.text, { document });
      },
      save: () => {
        writeFileSync(file, document.getText());
        document.isDirty = false;
        this.events.saved.fire(document);
      },
      moveTo: (row) => {
        editor.selection = at(row);
        this.input(this.events.selection, { textEditor: editor });
      }
    };
    workspace.textDocuments.push(document);
    window.visibleTextEditors = [...window.visibleTextEditors, editor];
    window.activeTextEditor = editor;
    this.events.editors.fire(window.visibleTextEditors);
    return editor;
  }

  private input(event: EventEmitter, value: object): void {
    const started = performance.now();
    event.fire(value);
    this.held.push(performance.now() - started);
  }

  /** Switch away from an editor. Its document stays open, as one in another tab does. */
  hide(editor: Editor): void {
    const { window } = this.api;
    window.visibleTextEditors = window.visibleTextEditors.filter((each: Editor) => each !== editor);
    this.events.editors.fire(window.visibleTextEditors);
  }

  configure(name: string, value: unknown): void {
    this.settings[name] = value;
    this.configured(name);
  }

  private configured(name: string): void {
    this.events.configuration.fire({
      affectsConfiguration: (section: string) => name === section || name.startsWith(`${section}.`)
    });
  }

  focus(focused: boolean): void {
    this.api.window.state = { focused };
    this.events.window.fire({ focused });
  }

  setFolders(...folders: string[]): void {
    this.api.workspace.workspaceFolders = folders.map((folder) => ({ uri: Uri.file(folder), name: basename(folder) }));
    this.events.folders.fire();
  }

  changeTheme(kind: number): void {
    this.api.window.activeColorTheme = { kind };
    this.events.theme.fire();
  }

  /** Report a file that changed on disk, to whoever is watching it. */
  fileChanged(file: string): void {
    const uri = Uri.file(file);
    for (const { base, pattern, changed, disposed } of this.watchers) {
      const inside = relative(base, uri.fsPath).split(sep).join('/');
      const matches = pattern === '**/*' ? !inside.startsWith('..') : inside === pattern;
      if (!disposed && matches) changed.fire(uri);
    }
  }

  run(command: string, ...args: any[]): any {
    const handler = this.commands.get(command);
    if (!handler) throw new Error(`${command} is not registered`);
    return handler(...args);
  }

  // --- Things a user sees -------------------------------------------------------------------

  /** The rows on show, indented, with their descriptions. Collapsed ones stay closed. */
  async sidebar(everything = false): Promise<string[]> {
    return (await this.rows(everything)).map(({ text }) => text);
  }

  async rows(everything = false): Promise<{ text: string; node: any; item: any }[]> {
    const rows: { text: string; node: any; item: any }[] = [];
    const read = async (parent: unknown, depth: number): Promise<void> => {
      for (const node of await this.tree.getChildren(parent)) {
        const item = await this.tree.getTreeItem(node);
        const name = item.label ?? basename(item.resourceUri.path);
        rows.push({ text: `${'  '.repeat(depth)}${name} | ${item.description ?? ''}`, node, item });
        if (item.collapsibleState === 2 || (everything && item.collapsibleState === 1)) await read(node, depth + 1);
      }
    };
    await read(undefined, 0);
    return rows;
  }

  /** Every mark in an editor by 1-based line, as `4-6 collision` or `4 note: …`. */
  marks(editor: Editor): string[] {
    const marks: { line: number; text: string }[] = [];
    for (const [type, options] of editor.drawn) {
      for (const option of options) {
        const { start, end } = option.range ?? option;
        const lines = start.line === end.line ? `${start.line + 1}` : `${start.line + 1}-${end.line + 1}`;
        const color = type.options.overviewRulerColor?.id.replace('gitray.', '') ?? '';
        const kind = { collisionForeground: 'collision', nearMissForeground: 'near' }[color as string] ?? 'ambient';
        const note = option.renderOptions?.after.contentText;
        marks.push({ line: start.line, text: note ? `${lines} note: ${note}` : `${lines} ${kind}` });
      }
    }
    return marks.sort((a, b) => a.line - b.line || a.text.localeCompare(b.text)).map(({ text }) => text);
  }

  /** The hover cards on a 1-based line. */
  hover(editor: Editor, line: number): string {
    const hover = this.hovers.provideHover(editor.document, new Position(line - 1, 0));
    return (hover?.contents ?? []).map((card: any) => card.value).join('\n=====\n');
  }

  /** The text a comparison would show for one of GitRay's documents. */
  async read(uri: Uri): Promise<string> {
    return this.documents.provideTextDocumentContent(uri);
  }
}

// --- Standing in for the `vscode` module ----------------------------------------------------

let api: unknown;
const loader = Module as unknown as { _load(request: string, parent: unknown, main: boolean): unknown };
const load = loader._load;
loader._load = function (request, parent, main) {
  return request === 'vscode' ? api : load.call(this, request, parent, main);
};

// --- Watching git ---------------------------------------------------------------------------

export interface GitRun {
  command: string;
  args: readonly string[];
  cwd: string;
  startedAt: number;
  ms?: number;
}

/** Every git process the extension has started, in order. */
export const gitRuns: GitRun[] = [];

/** The real one, for a test's own use of git, which is nobody's cost but the test's. */
export const spawn = childProcess.spawn;
(childProcess as any).spawn = function (file: string, args: string[], options: { cwd: string }) {
  const child = (spawn as any)(file, args, options);
  if (file === 'git') {
    const command = args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c') ?? '';
    const run: GitRun = { command, args, cwd: options.cwd, startedAt: performance.now() };
    gitRuns.push(run);
    child.on('close', () => (run.ms = performance.now() - run.startedAt));
  }
  return child;
};

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Wait for something to become true, and say what it was if it never does. */
export async function until(what: string, holds: () => unknown, ms = 30_000): Promise<void> {
  for (const deadline = performance.now() + ms; ; await sleep(15)) {
    if (await holds()) return;
    if (performance.now() > deadline) throw new Error(`gave up waiting until ${what}`);
  }
}

/**
 * Wait until the extension has stopped reacting.
 *
 * Counted in turns of the event loop, about 400 ms of them, and not only in time. The
 * extension runs on the same loop, so on a busy machine this waits as much longer as it does.
 */
export async function settled(folder = ''): Promise<void> {
  const mine = ({ cwd }: GitRun) => cwd.toLowerCase().startsWith(folder.toLowerCase());
  for (let quiet = 0; quiet < 26; quiet++) {
    await sleep(15);
    if (gitRuns.some((run) => run.ms === undefined && mine(run))) quiet = 0;
  }
}
