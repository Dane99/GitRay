/**
 * Activation and wiring.
 */

import * as vscode from 'vscode';
import { initLog } from './core/log.js';
import { loadColors } from './ui/colors.js';
import { registerCommands } from './ui/commands.js';
import { registerDocuments } from './ui/contentProvider.js';
import { Painter } from './ui/decorations.js';
import { registerHover } from './ui/hover.js';
import { StatusBar } from './ui/statusBar.js';
import { Sidebar } from './ui/tree.js';
import { Workspace } from './workspace.js';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  loadColors(context.extension.packageJSON);
  const workspace = new Workspace(context.workspaceState);
  context.subscriptions.push(
    initLog(),
    // Before the surfaces, so that the first thing they hear about is a complete one.
    workspace,
    new Painter(workspace),
    new Sidebar(workspace),
    new StatusBar(workspace),
    registerHover(workspace),
    registerDocuments(workspace),
    ...registerCommands(workspace),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void workspace.refresh())
  );
  await workspace.refresh();
}

/** Everything is released through `context.subscriptions`. */
export function deactivate(): void {}
