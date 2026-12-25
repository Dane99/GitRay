/**
 * Other people's versions of a file, as read-only documents.
 *
 * This is what lets a comparison open in the editor's own diff view. A document is named by
 * the id of its content, so it can never show the wrong version and never goes stale.
 */

import * as vscode from 'vscode';
import type { Session } from '../session.js';
import type { Workspace } from '../workspace.js';

const SCHEME = 'gitray';

/** One stored version of a file. An empty id is a file that does not exist on that side. */
export function documentUri(session: Session, file: string, blob: string): vscode.Uri {
  const query = JSON.stringify({ root: session.id, blob });
  return vscode.Uri.from({ scheme: SCHEME, path: `/${file}`, query });
}

export function registerDocuments(workspace: Workspace): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
    async provideTextDocumentContent(uri) {
      const { root, blob } = JSON.parse(uri.query) as { root: string; blob: string };
      const session = workspace.sessionAt(root);
      return session ? session.git.blob(blob) : `GitRay: ${root} is not open in this window.`;
    }
  });
}
