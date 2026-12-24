/**
 * What GitRay's commands do.
 *
 * Rows and links say exactly which repository, whose work, and which file they mean, and a
 * command takes them at their word. Guessing from whatever editor has focus would sometimes
 * act on the wrong one, without any sign that it had.
 */

import * as vscode from 'vscode';
import type { DecorationMode } from '../core/config.js';
import { log } from '../core/log.js';
import type { Change, Region } from '../core/types.js';
import { pullRequestFileUrl, pullRequestUrl, signIn } from '../providers/github.js';
import { GITHUB_HOST } from '../providers/remote.js';
import type { Session } from '../session.js';
import type { Workspace } from '../workspace.js';
import { documentUri } from './contentProvider.js';
import type { Target } from './hover.js';

const MODES: Record<DecorationMode, { next: DecorationMode; name: string }> = {
  ambient: { next: 'collisionsOnly', name: 'everything' },
  collisionsOnly: { next: 'off', name: 'collisions only' },
  off: { next: 'ambient', name: 'off' }
};

export function registerCommands(workspace: Workspace): vscode.Disposable[] {
  const commands: Record<string, (...args: never[]) => unknown> = {
    refresh: (node?: unknown) => refresh(chosen(workspace, node)),
    toggleDecorations: () => toggleDecorations(workspace),
    nextCollision: () => goToCollision(workspace, 1),
    previousCollision: () => goToCollision(workspace, -1),
    reveal: (target: Target, range: vscode.Range) => reveal(workspace, target, range),
    compare: (node: unknown) => compare(workspace, targetOf(node), 'yours'),
    showChange: (node: unknown) => compare(workspace, targetOf(node), 'base'),
    openPullRequest: (node: unknown) => openPullRequest(workspace, targetOf(node)),
    signIn: async (target?: Target) => {
      const session = workspace.sessionAt(target?.root) ?? workspace.sessions[0];
      if (await signIn(session?.hosted?.host ?? GITHUB_HOST)) await refresh(workspace.sessions);
    },
    showOutput: () => log.show(),
    removeRefs: () => removeRefs(workspace)
  };
  return Object.entries(commands).map(([name, run]) => vscode.commands.registerCommand(`gitray.${name}`, run));
}

/** A menu hands over the row it was opened on; a link hands over what the row would mean. */
function targetOf(node: unknown): Target {
  const row = node as { session?: Session; pr?: { number: number }; change?: Change; region?: Region };
  if (!row.session) return node as Target;
  const pr = row.pr?.number ?? row.region?.source.pr?.number;
  return { root: row.session.id, pr, from: (row.change ?? row.region?.change)?.from };
}

function chosen(workspace: Workspace, node: unknown): readonly Session[] {
  const session = (node as { session?: Session } | undefined)?.session;
  return session ? [session] : workspace.sessions;
}

async function refresh(sessions: readonly Session[]): Promise<void> {
  await vscode.window.withProgress({ location: { viewId: 'gitray.pulse' } }, async () => {
    await Promise.all(sessions.map((session) => session.sync()));
  });
}

async function toggleDecorations(workspace: Workspace): Promise<void> {
  const settings = vscode.workspace.getConfiguration('gitray');
  const { next } = MODES[workspace.sessions[0]?.config.decorationMode ?? 'ambient'];
  // How loud the editor should be is about you, not about the project, unless the project
  // already has a say in it. Writing to its settings would show up in its next commit.
  const { workspaceValue } = settings.inspect('decorations.mode') ?? {};
  const target = workspaceValue === undefined ? 'Global' : 'Workspace';
  await settings.update('decorations.mode', next, vscode.ConfigurationTarget[target]);
  void vscode.window.setStatusBarMessage(`GitRay marks: ${MODES[next].name}`, 2500);
}

// --- Going places ------------------------------------------------------------------------

/** Step through every collision in the repository, file by file and around again. */
async function goToCollision(workspace: Workspace, step: 1 | -1): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const at = editor && workspace.locate(editor.document.uri);
  const session = at?.session ?? workspace.sessions.find((each) => each.collisionCount() > 0);
  const stops = (session?.hotFiles() ?? []).flatMap(({ path, regions }) =>
    regions
      .filter((region) => region.severity === 'collision')
      .map(({ line, change }) => ({ path, line, from: change.from }))
  );
  if (!session || stops.length === 0) {
    void vscode.window.setStatusBarMessage('GitRay: nothing collides with your work.', 2500);
    return;
  }

  const here = stops.flatMap((stop, index) => (stop.path === at?.file ? [index] : []));
  const cursor = editor?.selection.active.line ?? 0;
  const ahead = here.filter((index) => (stops[index].line - cursor) * step > 0);
  const next =
    step === 1
      ? (ahead[0] ?? (here.length > 0 ? here[here.length - 1] + 1 : 0))
      : (ahead[ahead.length - 1] ?? (here.length > 0 ? here[0] : stops.length) - 1);
  const { from, line } = stops[(next + stops.length) % stops.length];
  await reveal(workspace, { root: session.id, from }, new vscode.Range(line, 0, line, 0));
}

async function reveal(workspace: Workspace, target: Target, selection: vscode.Range): Promise<void> {
  const uri = workspace.sessionAt(target.root)?.uriOf(target.from ?? '');
  if (!uri) return;
  // You may have deleted the file somebody else is still changing.
  if (!(await exists(uri))) return compare(workspace, target, 'yours');
  await vscode.window.showTextDocument(uri, { selection, preview: false });
}

/**
 * Show somebody's version of a file, next to yours or next to what they started from. The
 * first says whether it lands on your edits, the second what they wrote; one diff cannot
 * say both.
 */
async function compare(workspace: Workspace, { root, pr, from }: Target, left: 'yours' | 'base'): Promise<void> {
  const session = workspace.sessionAt(root);
  const source = session?.source(pr);
  const change = source?.changes.get(from ?? '');
  if (!session || !source || !change) {
    void vscode.window.showInformationMessage('GitRay: that change is no longer there. It may have just been merged or closed.');
    return;
  }

  const base = documentUri(session, change.from, change.oldId);
  const mine = session.uriOf(change.from);
  const yours = left === 'yours' && (await exists(mine));
  const theirs = source.pr ? `#${source.pr.number} ${source.pr.author}` : (session.mainline?.branch ?? 'mainline');
  const name = change.path.slice(change.path.lastIndexOf('/') + 1);
  await vscode.commands.executeCommand(
    'vscode.diff',
    yours ? mine : base,
    documentUri(session, change.path, change.newId),
    `${name} (${yours ? 'yours' : 'before'} ↔ ${theirs})`
  );
}

async function openPullRequest(workspace: Workspace, { root, pr, from }: Target): Promise<void> {
  const session = workspace.sessionAt(root);
  if (!session?.hosted || pr === undefined) return;
  const url = session.pullRequests.find(({ number }) => number === pr)?.url ?? pullRequestUrl(session.hosted, pr);
  // GitHub knows the file by the name it has in the pull request. For one that has merged,
  // the name it landed under is the closest there is.
  const source = session.source(pr) ?? session.source(undefined);
  const path = from && (source?.changes.get(from)?.path ?? from);
  await vscode.env.openExternal(vscode.Uri.parse(path ? pullRequestFileUrl(url, path) : url));
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

// --- Cleaning up -------------------------------------------------------------------------

async function removeRefs(workspace: Workspace): Promise<void> {
  const answer = await vscode.window.showWarningMessage(
    'Remove everything GitRay has fetched into refs/gitray? It fetches what it needs again at the next refresh, unless you disable it first.',
    { modal: true },
    'Remove'
  );
  if (answer !== 'Remove') return;
  let removed = 0;
  for (const { git } of workspace.sessions) {
    const refs = [...(await git.refs()).keys()];
    await git.deleteRefs(refs);
    removed += refs.length;
  }
  void vscode.window.showInformationMessage(`GitRay: removed ${removed} ${removed === 1 ? 'ref' : 'refs'}.`);
}
