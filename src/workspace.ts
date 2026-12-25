/**
 * Every git repository the window has open, one session each.
 *
 * Repositories tell you nothing about one another: each has its own pull requests, its own
 * mainline, and its own pace. What they share is the screen, so the surfaces read from here.
 */

import * as vscode from 'vscode';
import { oneAtATime } from './core/async.js';
import { log } from './core/log.js';
import { Git } from './providers/git.js';
import { Session } from './session.js';

export class Workspace implements vscode.Disposable {
  /** In the order of the workspace's folders, so the sidebar matches the explorer. */
  sessions: readonly Session[] = [];
  /** Whether the folders have been looked at; until then, "no repository" is not an answer. */
  ready = false;

  private readonly changed = new vscode.EventEmitter<void>();
  /** Something a surface shows is different, or there are different repositories. */
  readonly onDidChange = this.changed.event;
  private readonly fileChanged = new vscode.EventEmitter<{ session: Session; file?: string }>();
  /** What to draw in a file is different, or in any file of that repository. */
  readonly onDidChangeFile = this.fileChanged.event;
  private disposed = false;

  constructor(private readonly memory: vscode.Memento) {}

  /** Bring the sessions in line with the folders that are open. */
  readonly refresh = oneAtATime(() => this.reconcile());

  private async reconcile(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const found = await Promise.all(
      folders.map((folder) =>
        Git.discover(folder.uri.fsPath).catch((error) => {
          log.error(`could not run git in ${folder.name}`, error);
          return undefined;
        })
      )
    );
    // Shut down in the meantime: anything attached now would never be let go of again.
    if (this.disposed) return;

    const next: Session[] = [];
    folders.forEach((folder, index) => {
      const repository = found[index];
      // Two folders inside one repository are still one repository.
      if (!repository || next.some((session) => session.id === repository.root)) return;
      const existing = this.sessions.find(
        ({ id, folder: { uri } }) => id === repository.root && uri.toString() === folder.uri.toString()
      );
      next.push(existing ?? this.attach(new Git(repository.root), repository.gitDir, folder));
    });
    for (const session of this.sessions) if (!next.includes(session)) session.dispose();

    this.sessions = next;
    this.ready = true;
    this.changed.fire();
  }

  private attach(git: Git, gitDir: string, folder: vscode.WorkspaceFolder): Session {
    log.info(`watching ${git.root}`);
    const session = new Session(git, gitDir, folder, this.memory);
    session.onDidChange(() => this.changed.fire());
    session.onDidChangeFile((file) => this.fileChanged.fire({ session, file }));
    session.start();
    return session;
  }

  sessionAt(id: string | undefined): Session | undefined {
    return this.sessions.find((session) => session.id === id);
  }

  /** The session a file belongs to: the innermost, when one repository is inside another. */
  locate(uri: vscode.Uri): { session: Session; file: string } | undefined {
    let best: { session: Session; file: string } | undefined;
    for (const session of this.sessions) {
      const file = session.pathOf(uri);
      if (file && !(best && best.session.id.length > session.id.length)) best = { session, file };
    }
    return best;
  }

  dispose(): void {
    this.disposed = true;
    for (const session of this.sessions) session.dispose();
    this.sessions = [];
    this.changed.dispose();
    this.fileChanged.dispose();
  }
}
