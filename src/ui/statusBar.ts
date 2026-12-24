/**
 * The status bar item: open pull requests, commits the mainline is ahead by, and collisions,
 * each left out when there are none. It covers every repository in the window, and it only
 * changes colour when something overlaps your work.
 */

import * as vscode from 'vscode';
import type { Session } from '../session.js';
import type { Workspace } from '../workspace.js';
import { escapeMarkdown, relativeTime } from './hover.js';

export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    'gitray.status',
    vscode.StatusBarAlignment.Right,
    90
  );
  private readonly subscription: vscode.Disposable;

  constructor(private readonly workspace: Workspace) {
    this.item.name = 'GitRay';
    this.item.command = 'gitray.pulse.focus';
    this.subscription = workspace.onDidChange(() => this.render());
  }

  private render(): void {
    const { sessions } = this.workspace;
    const total = { open: 0, behind: 0, collisions: 0 };
    for (const session of sessions) {
      const { open, behind, collisions } = counts(session);
      total.open += open;
      total.behind += behind;
      total.collisions += collisions;
    }

    const parts = countParts(total, '$(git-merge) ', '⟂ ');
    // Something being broken is worth a place on screen even when there is nothing to count.
    if (parts.length === 0 && !sessions.some((session) => session.problem)) return this.item.hide();

    this.item.text = `$(radio-tower) ${parts.join(' ') || 'GitRay'}`;
    this.item.backgroundColor =
      total.collisions > 0 ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    this.item.tooltip = new vscode.MarkdownString(
      ['**GitRay**', ...sessions.map((session) => this.describe(session))].join('\n\n')
    );
    this.item.show();
  }

  private describe(session: Session): string {
    const { open, behind, collisions } = counts(session);
    const facts = [
      `${open} open pull ${open === 1 ? 'request' : 'requests'}`,
      ...(behind > 0 ? [`${behind} ${behind === 1 ? 'commit' : 'commits'} behind`] : []),
      `${collisions || 'no'} ${collisions === 1 ? 'collision' : 'collisions'} with your work`
    ];
    const name = this.workspace.sessions.length > 1 ? `**${escapeMarkdown(session.label)}** — ` : '';
    const synced = session.lastSync ? ` _Synced ${relativeTime(session.lastSync)}._` : '';
    return `${name}${facts.join(', ')}.${synced}${session.problem ? `\n\n${session.problem.message}` : ''}`;
  }

  dispose(): void {
    this.subscription.dispose();
    this.item.dispose();
  }
}

interface Counts {
  open: number;
  behind: number;
  collisions: number;
}

export function counts(session: Session): Counts {
  return {
    open: session.pullRequests.length,
    behind: session.mainline?.commits.length ?? 0,
    collisions: session.collisionCount()
  };
}

/** Only what there is any of: a zero makes the rest harder to read. */
export function countParts({ open, behind, collisions }: Counts, behindMark: string, collisionMark: string): string[] {
  return [
    ...(open > 0 ? [String(open)] : []),
    ...(behind > 0 ? [`${behindMark}${behind}`] : []),
    ...(collisions > 0 ? [`${collisionMark}${collisions}`] : [])
  ];
}
