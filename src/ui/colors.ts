/**
 * GitRay's colours as plain values.
 *
 * Anything VS Code draws takes a `ThemeColor` and follows the theme by itself. Gutter icons
 * are images and cannot, so they need the actual colour. It is read from the same place the
 * editor gets it, the manifest, which leaves one copy of the palette and nothing to drift.
 */

import * as vscode from 'vscode';

interface Contributed {
  id: string;
  defaults: { dark: string; light: string; highContrast: string; highContrastLight: string };
}

const colors = new Map<string, Contributed['defaults']>();

export function loadColors(manifest: { contributes: { colors: Contributed[] } }): void {
  for (const { id, defaults } of manifest.contributes.colors) colors.set(id, defaults);
}

/** One of GitRay's colours, for the kind of theme that is showing. */
export function hex(id: string): string {
  const defaults = colors.get(id);
  switch (vscode.window.activeColorTheme.kind) {
    case vscode.ColorThemeKind.Light:
      return defaults?.light ?? '#888888';
    case vscode.ColorThemeKind.HighContrast:
      return defaults?.highContrast ?? '#888888';
    case vscode.ColorThemeKind.HighContrastLight:
      return defaults?.highContrastLight ?? '#888888';
    default:
      return defaults?.dark ?? '#888888';
  }
}
