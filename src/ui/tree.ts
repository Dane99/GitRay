/**
 * The sidebar, in the order things deserve attention: anything broken, what has already
 * landed, what collides with your work, and then everything that is open.
 *
 * A section with nothing in it is not there. An empty "Collisions" heading would only teach
 * people to ignore the one thing this view is for.
 */

import * as vscode from 'vscode';
import type { Change, PullRequest, Region } from '../core/types.js';
import { hueColorId } from '../model/palette.js';
import type { HotFile, Session } from '../session.js';
import type { Workspace } from '../workspace.js';
import { codeSpan, commitList, escapeMarkdown, headline, label, relativeTime, type Target } from './hover.js';
import { countParts, counts } from './statusBar.js';

const MAX_COMMITS = 8;

type Node = { session: Session } & (
  | { kind: 'repository' | 'problem' | 'mainline' | 'collisions' | 'pullRequests' }
  | { kind: 'file'; file: HotFile }
  | { kind: 'region'; region: Region }
  | { kind: 'pullRequest'; pr: PullRequest }
  | { kind: 'change'; pr: PullRequest; change: Change }
);

const { None, Collapsed, Expanded } = vscode.TreeItemCollapsibleState;

export class Sidebar implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly disposables: vscode.Disposable[];
  private readonly contexts = new Map<string, unknown>();

  constructor(private readonly workspace: Workspace) {
    this.disposables = [
      this.changed,
      vscode.window.createTreeView('gitray.pulse', { treeDataProvider: this, showCollapseAll: true }),
      workspace.onDidChange(() => {
        this.publishContext();
        this.changed.fire();
      })
    ];
    this.publishContext();
  }

  /**
   * An empty view shows a message from the manifest, and these say which one. The rows and
   * the message come from the same call, so they cannot disagree.
   */
  private publishContext(): void {
    const { ready, sessions } = this.workspace;
    const waiting = !ready || sessions.some((session) => !session.ready);
    const empty = sessions.length === 0 ? 'noRepo' : 'empty';
    const view = this.roots().length > 0 ? 'content' : waiting ? 'starting' : empty;
    this.setContext('gitray.view', view);
    this.setContext('gitray.hasCollisions', sessions.some((session) => session.collisionCount() > 0));
  }

  private setContext(key: string, value: unknown): void {
    if (this.contexts.get(key) === value) return;
    this.contexts.set(key, value);
    void vscode.commands.executeCommand('setContext', key, value);
  }

  // --- Rows ---------------------------------------------------------------------------------

  getChildren(node?: Node): Node[] {
    if (!node) return this.roots();
    const { session } = node;
    switch (node.kind) {
      case 'repository':
        return sections(session);
      case 'collisions':
        return session.hotFiles().map((file) => ({ kind: 'file', session, file }));
      case 'file':
        return node.file.regions.map((region) => ({ kind: 'region', session, region }));
      case 'pullRequests':
        return session.pullRequests.map((pr) => ({ kind: 'pullRequest', session, pr }));
      case 'pullRequest':
        return session.changesOf(node.pr).map((change) => ({ kind: 'change', session, pr: node.pr, change }));
      default:
        return [];
    }
  }

  private roots(): Node[] {
    const { sessions } = this.workspace;
    if (sessions.length === 1) return sections(sessions[0]);
    // With several, each keeps its row even when quiet, so the list shows what is watched and
    // does not shuffle around. When all of them are quiet, one message says it better.
    const quiet = sessions.every((session) => sections(session).length === 0);
    return quiet ? [] : sessions.map((session) => ({ kind: 'repository', session }));
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const { session } = node;
    switch (node.kind) {
      case 'repository':
        return repositoryItem(session);
      case 'problem':
        return problemItem(session);
      case 'mainline':
        return mainlineItem(session);
      case 'collisions':
        return collisionsItem(session);
      case 'file':
        return fileItem(session, node.file);
      case 'region':
        return regionItem(session, node.region);
      case 'pullRequests': {
        const authors = new Set(session.pullRequests.map((pr) => pr.author)).size;
        const description = `${session.pullRequests.length} · ${authors} ${authors === 1 ? 'author' : 'authors'}`;
        return item('Open pull requests', Expanded, { description, iconPath: icon('git-pull-request') });
      }
      case 'pullRequest':
        return pullRequestItem(session, node.pr);
      case 'change':
        return changeItem(session, node.pr, node.change);
    }
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
  }
}

function sections(session: Session): Node[] {
  const nodes: Node[] = [];
  if (session.problem) nodes.push({ kind: 'problem', session });
  if (session.mainline && session.mainline.commits.length > 0) nodes.push({ kind: 'mainline', session });
  if (session.hotFiles().length > 0) nodes.push({ kind: 'collisions', session });
  if (session.pullRequests.length > 0) nodes.push({ kind: 'pullRequests', session });
  return nodes;
}

const icon = (id: string, color?: string): vscode.ThemeIcon =>
  new vscode.ThemeIcon(id, color ? new vscode.ThemeColor(color) : undefined);

function item(
  name: string | vscode.Uri,
  state: vscode.TreeItemCollapsibleState,
  details: Partial<vscode.TreeItem>
): vscode.TreeItem {
  const row = typeof name === 'string' ? new vscode.TreeItem(name, state) : new vscode.TreeItem(name, state);
  return Object.assign(row, details);
}

function repositoryItem(session: Session): vscode.TreeItem {
  const total = counts(session);
  return item(session.label, Expanded, {
    description: countParts(total, '↓ ', '⟂ ').join(' · ') || 'nothing to report',
    tooltip: session.id,
    iconPath: icon('repo', total.collisions > 0 ? 'gitray.collisionForeground' : undefined),
    contextValue: 'gitray.repository'
  });
}

/** A row rather than a popup: these last, and a popup every minute would be worse. */
function problemItem(session: Session): vscode.TreeItem {
  const { message = '', signIn } = session.problem ?? {};
  if (!signIn) return item(message, None, { tooltip: message, iconPath: icon('warning', 'problemsWarningIcon.foreground') });
  return item(message, None, {
    tooltip: message,
    iconPath: icon('sign-in'),
    // It says which repository, because the account that is needed depends on the server.
    command: { command: 'gitray.signIn', title: 'Sign in to GitHub', arguments: [{ root: session.id }] }
  });
}

function mainlineItem(session: Session): vscode.TreeItem {
  const { branch = '', commits = [] } = session.mainline ?? {};
  const affected = session.hotFiles().filter(({ regions }) => regions.some(({ source }) => !source.pr)).length;
  const landed = `${commits.length} ${commits.length === 1 ? 'commit' : 'commits'}`;
  const yours = affected === 1 ? '1 of your files' : `${affected} of your files`;
  return item(`${branch} has moved under you`, None, {
    description: affected > 0 ? `${landed} · ${yours}` : landed,
    iconPath: affected > 0 ? icon('warning', 'gitray.collisionForeground') : icon('git-merge', 'gitray.mainlineForeground'),
    tooltip: new vscode.MarkdownString(
      [
        `**${landed} on \`${codeSpan(branch)}\` since your branch left it.**`,
        affected > 0 ? `They touch or come close to your edits in ${yours}.` : 'None of it touches your edits.',
        commitList(commits, MAX_COMMITS)
      ].join('\n\n')
    )
  });
}

function collisionsItem(session: Session): vscode.TreeItem {
  const files = session.hotFiles().length;
  const collisions = session.collisionCount();
  const where = `${files} ${files === 1 ? 'file' : 'files'}`;
  return item(collisions > 0 ? 'Collisions' : 'Close calls', Expanded, {
    description: collisions > 0 ? `${collisions} in ${where}` : where,
    iconPath: collisions > 0 ? icon('warning', 'gitray.collisionForeground') : icon('info', 'gitray.nearMissForeground'),
    tooltip: 'Where your work meets somebody else’s, by the same rule git uses to decide whether a merge conflicts.'
  });
}

function fileItem(session: Session, { path, regions, collisions }: HotFile): vscode.TreeItem {
  const uri = session.uriOf(regions[0].change.from);
  return item(uri, Expanded, {
    description: collisions > 0 ? `⟂ ${collisions}` : 'close',
    tooltip: path
  });
}

function regionItem(session: Session, region: Region): vscode.TreeItem {
  const { source, change, severity, distance, line } = region;
  const collides = severity === 'collision';
  const target: Target = { root: session.id, pr: source.pr?.number, from: change.from };
  const start = new vscode.Position(line, 0);
  return item(label(region), None, {
    description: `line ${line + 1} · ${collides ? 'overlaps yours' : `${distance} away`}`,
    iconPath: icon(collides ? 'circle-filled' : 'circle-outline', hueColorId(session.hueOf(source))),
    tooltip: headline(region),
    contextValue: source.pr ? 'gitray.region.pr' : 'gitray.region.mainline',
    command: {
      command: 'gitray.reveal',
      title: 'Go to',
      arguments: [target, new vscode.Range(start, start)]
    }
  });
}

function pullRequestItem(session: Session, pr: PullRequest): vscode.TreeItem {
  const source = session.source(pr.number);
  // Everything it changes, ignored files and all. Which ones those are is only worth working
  // out for a pull request that is opened up, not for a hundred of them on every redraw.
  const files = source?.changes.size ?? 0;
  const current = session.isCurrent(pr);
  const state = current ? 'This is the branch you are on' : 'Not fetched yet';
  return item(pr.title, files > 0 ? Collapsed : None, {
    id: `${session.id} ${pr.number}`,
    description: `#${pr.number} · ${pr.author} · ${relativeTime(pr.updatedAt)}${current ? ' · this branch' : ''}`,
    iconPath: icon(
      pr.isDraft ? 'git-pull-request-draft' : 'git-pull-request',
      source && hueColorId(session.hueOf(source))
    ),
    tooltip: new vscode.MarkdownString(
      [
        `**#${pr.number} · ${escapeMarkdown(pr.title)}**`,
        `${escapeMarkdown(pr.author)} · \`${codeSpan(pr.headRefName)}\` → \`${codeSpan(pr.baseRefName)}\``,
        source ? `Changes ${files} ${files === 1 ? 'file' : 'files'}` : state
      ].join('\n\n')
    ),
    contextValue: 'gitray.pr'
  });
}

function changeItem(session: Session, pr: PullRequest, change: Change): vscode.TreeItem {
  const target: Target = { root: session.id, pr: pr.number, from: change.from };
  const folder = change.path.slice(0, Math.max(0, change.path.lastIndexOf('/')));
  const status = change.status === 'modified' ? [] : [change.status];
  return item(session.uriOf(change.path), None, {
    description: [...status, folder].filter(Boolean).join(' · '),
    tooltip: change.from === change.path ? change.path : `${change.path}\nwas ${change.from}`,
    contextValue: 'gitray.change',
    command: { command: 'gitray.compare', title: 'Compare', arguments: [target] }
  });
}
