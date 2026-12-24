/**
 * Gutter artwork.
 *
 *   │   ambient     a quiet ray in the collaborator's colour
 *   ▸   seam        a wedge pointing at where they inserted lines you do not have
 *   ◇   near miss   the ray, with a hollow diamond
 *   ◆   collision   the ray, with a solid one
 *
 * The collision is the only solid shape, so it stands out without relying on colour. A line
 * several people touch splits the ray between them.
 */

import * as vscode from 'vscode';

const SIZE = 16;
const X = 6;
const WIDTH = 3.2;
const CENTER = X + WIDTH / 2;

export function rayIcon(colors: readonly string[]): vscode.Uri {
  return image(`<g opacity="0.55">${bar(colors, 1.6)}</g>`);
}

export function seamIcon(color: string): vscode.Uri {
  return image(`<path opacity="0.55" d="M${X} 1.5 L${X + 5} 5 L${X} 8.5 Z" fill="${color}"/>`);
}

export function nearIcon(colors: readonly string[], accent: string): vscode.Uri {
  const hollow = `fill="none" stroke="${accent}" stroke-width="1.2"`;
  return image(`<g opacity="0.75">${bar(colors, 0)}</g>${diamond(3, hollow)}`);
}

export function collisionIcon(colors: readonly string[], accent: string): vscode.Uri {
  return image(`<g opacity="0.9">${bar(colors, 0)}</g>${diamond(4, `fill="${accent}"`)}`);
}

function bar(colors: readonly string[], radius: number): string {
  const height = SIZE / colors.length;
  return colors
    .map((color, index) => {
      // Only the ends are rounded, so a split ray still reads as one.
      const rounded = index === 0 || index === colors.length - 1 ? radius : 0;
      return `<rect x="${X}" y="${index * height}" width="${WIDTH}" height="${height}" rx="${rounded}" fill="${color}"/>`;
    })
    .join('');
}

function diamond(reach: number, paint: string): string {
  const middle = SIZE / 2;
  return `<path d="M${CENTER} ${middle - reach} L${CENTER + reach} ${middle} L${CENTER} ${middle + reach} L${CENTER - reach} ${middle} Z" ${paint}/>`;
}

function image(body: string): vscode.Uri {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${body}</svg>`;
  return vscode.Uri.parse(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}
