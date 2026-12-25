/**
 * The GitRay output channel.
 *
 * GitRay works in the background, so when something goes wrong there should be a readable
 * trail rather than a popup.
 */

import * as vscode from 'vscode';

let channel: vscode.LogOutputChannel | undefined;

export function initLog(): vscode.Disposable {
  const opened = vscode.window.createOutputChannel('GitRay', { log: true });
  channel = opened;
  return new vscode.Disposable(() => {
    if (channel === opened) channel = undefined;
    opened.dispose();
  });
}

export const log = {
  debug: (message: string): void => channel?.debug(message),
  info: (message: string): void => channel?.info(message),
  warn: (message: string): void => channel?.warn(message),
  error: (message: string, error: unknown): void =>
    channel?.error(`${message}: ${error instanceof Error ? (error.stack ?? error.message) : error}`),
  show: (): void => channel?.show(true)
};
