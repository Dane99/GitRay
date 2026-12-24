/**
 * The `gitray.*` settings.
 */

import * as vscode from 'vscode';

export type DecorationMode = 'ambient' | 'collisionsOnly' | 'off';

export interface Config {
  /** Seconds. 0 means only when asked. */
  refreshInterval: number;
  includeDrafts: boolean;
  decorationMode: DecorationMode;
  showInlineAnnotations: boolean;
  /** Empty means work it out; see `chooseRemote`. */
  remote: string;
  /** Empty means the repository's default branch. */
  mainlineBranch: string;
  ignoreGlobs: string[];
}

export function readConfig(scope?: vscode.Uri): Config {
  const settings = vscode.workspace.getConfiguration('gitray', scope);
  return {
    refreshInterval: settings.get<number>('refreshInterval', 60),
    includeDrafts: settings.get<boolean>('includeDrafts', false),
    decorationMode: settings.get<DecorationMode>('decorations.mode', 'ambient'),
    showInlineAnnotations: settings.get<boolean>('decorations.showInlineAnnotations', true),
    remote: settings.get<string>('remote', '').trim(),
    mainlineBranch: settings.get<string>('mainline.branch', '').trim(),
    ignoreGlobs: settings.get<string[]>('ignoreGlobs', [])
  };
}
