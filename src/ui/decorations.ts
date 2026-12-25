/**
 * Draws everybody's work into the editors on screen.
 *
 * Lines that look the same are drawn as one range, and nothing is sent to the editor unless
 * it is different from what is there. Moving the cursor only ever touches the notes at the
 * ends of lines.
 */

import * as vscode from 'vscode';
import type { Region, Severity } from '../core/types.js';
import { hueColorId } from '../model/palette.js';
import type { Session } from '../session.js';
import type { Workspace } from '../workspace.js';
import { hex } from './colors.js';
import { headline, label } from './hover.js';
import { collisionIcon, nearIcon, rayIcon, seamIcon } from './svg.js';

const RANK: Record<Severity, number> = { ambient: 0, near: 1, collision: 2 };
const MAX_TITLE = 40;
const NO_NOTES = '[]';

/** Consecutive lines that get the same mark. */
export interface Run {
  start: number;
  /** Exclusive. */
  end: number;
  severity: Severity;
  /** Whether all there is here is a place where lines were inserted. */
  seam: boolean;
  hues: number[];
  regions: Region[];
}

/** What an editor is showing. */
interface Drawn {
  marks: string;
  /** The notes on screen, or '' when there are some that have to be drawn again. */
  notes: string;
  runs: readonly Run[];
  /** The decoration types in use, so the ones that no longer are can be cleared. */
  looks: ReadonlySet<string>;
}

export class Painter implements vscode.Disposable {
  private readonly types = new Map<string, vscode.TextEditorDecorationType>();
  private readonly noteType = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor('gitray.annotationForeground'),
      fontStyle: 'italic',
      margin: '0 0 0 2.5em'
    },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
  });
  private drawn = new WeakMap<vscode.TextEditor, Drawn>();
  private readonly disposables: vscode.Disposable[];

  constructor(private readonly workspace: Workspace) {
    this.disposables = [
      this.noteType,
      workspace.onDidChange(() => this.refresh()),
      workspace.onDidChangeFile(({ session, file }) => {
        for (const editor of vscode.window.visibleTextEditors) {
          const at = workspace.locate(editor.document.uri);
          if (at?.session === session && (file === undefined || file === at.file)) this.paint(editor);
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => this.annotate(textEditor)),
      // The icons are images, so a different theme needs different ones.
      vscode.window.onDidChangeActiveColorTheme(() => {
        for (const type of this.types.values()) type.dispose();
        this.types.clear();
        this.drawn = new WeakMap();
        this.refresh();
      })
    ];
  }

  /** Tell each session what is on screen, and draw what is already known about it. */
  private refresh(): void {
    const files = new Map<Session, string[]>(this.workspace.sessions.map((session) => [session, []]));
    for (const editor of vscode.window.visibleTextEditors) {
      const at = this.workspace.locate(editor.document.uri);
      if (at) files.get(at.session)?.push(at.file);
      this.paint(editor);
    }
    for (const [session, shown] of files) void session.show(shown);
  }

  private paint(editor: vscode.TextEditor): void {
    const at = this.workspace.locate(editor.document.uri);
    const runs = at
      ? toRuns(at.session.regions(at.file), (region) => at.session.hueOf(region.source), editor.document.lineCount)
      : [];
    const before = this.drawn.get(editor);
    if (!before && runs.length === 0) return;

    // The version is part of it: the editor moves marks around as you type, so after an edit
    // they are not where they were put, even when that is where they belong.
    const marks = `${editor.document.version} ${runs.map((run) => `${look(run)}@${run.start}-${run.end}`).join(' ')}`;
    const looks = new Set(runs.map(look));
    if (marks !== before?.marks) {
      for (const each of before?.looks ?? []) if (!looks.has(each)) editor.setDecorations(this.typeFor(each), []);
      for (const each of looks) {
        const ranges = runs
          .filter((run) => look(run) === each)
          .map((run) => new vscode.Range(run.start, 0, run.end - 1, Number.MAX_SAFE_INTEGER));
        editor.setDecorations(this.typeFor(each), ranges);
      }
    }
    const settled = !before || before.marks === marks || before.notes === NO_NOTES;
    this.drawn.set(editor, { marks, looks, runs, notes: settled ? (before?.notes ?? NO_NOTES) : '' });
    this.annotate(editor);
  }

  /**
   * The notes at the ends of lines: one where each collision starts, because that is worth
   * interrupting for, and one for wherever the cursor is, because that is worth asking about.
   */
  private annotate(editor: vscode.TextEditor): void {
    const drawn = this.drawn.get(editor);
    const at = drawn && this.workspace.locate(editor.document.uri);
    if (!drawn || !at) return;

    const lines = new Map<number, Run>();
    if (at.session.config.showInlineAnnotations) {
      const cursor = editor.selection.active.line;
      drawn.runs.forEach((run, index) => {
        const previous = drawn.runs[index - 1];
        const continues = previous?.severity === 'collision' && previous.end === run.start;
        if (run.severity === 'collision' && !continues) lines.set(run.start, run);
        if (cursor >= run.start && cursor < run.end) lines.set(cursor, run);
      });
    }

    const texts = [...lines].map(([line, run]) => ({ line, text: note(run) }));
    const notes = JSON.stringify(texts);
    if (notes === drawn.notes) return;
    drawn.notes = notes;
    editor.setDecorations(
      this.noteType,
      texts.map(({ line, text }) => ({
        range: new vscode.Range(line, Number.MAX_SAFE_INTEGER, line, Number.MAX_SAFE_INTEGER),
        renderOptions: { after: { contentText: text } }
      }))
    );
  }

  private typeFor(name: string): vscode.TextEditorDecorationType {
    let type = this.types.get(name);
    if (!type) {
      type = vscode.window.createTextEditorDecorationType(appearance(name));
      this.types.set(name, type);
    }
    return type;
  }

  dispose(): void {
    for (const type of this.types.values()) type.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }
}

/** Fold regions, which can overlap, into runs of lines, which cannot. `regions` is in order. */
export function toRuns(
  regions: readonly Region[],
  hueOf: (region: Region) => number,
  lineCount: number
): Run[] {
  const spans = regions.map((region) => {
    // A place between two lines is marked on the line below it, or on the last line there is.
    const start = Math.min(region.line, lineCount - 1);
    return { region, start, end: Math.max(start + 1, Math.min(region.end, lineCount)) };
  });
  const edges = [...new Set(spans.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);

  const runs: Run[] = [];
  let open: typeof spans = [];
  let next = 0;
  edges.forEach((start, index) => {
    open = open.filter((span) => span.end > start);
    while (spans[next]?.start === start) open.push(spans[next++]);
    if (open.length === 0) return;

    const here = open.map(({ region }) => region);
    const run: Run = {
      start,
      end: edges[index + 1],
      severity: here.reduce<Severity>(
        (worst, { severity }) => (RANK[severity] > RANK[worst] ? severity : worst),
        'ambient'
      ),
      seam: here.every((region) => region.line === region.end),
      hues: [...new Set(here.map(hueOf))].sort((a, b) => a - b),
      regions: here
    };
    const previous = runs[runs.length - 1];
    if (previous?.end === start && look(previous) === look(run)) {
      previous.end = run.end;
      previous.regions = [...new Set([...previous.regions, ...here])];
    } else {
      runs.push(run);
    }
  });
  return runs;
}

/** Names everything that decides how a run looks. */
function look({ severity, seam, hues }: Run): string {
  return `${severity === 'ambient' && seam ? 'seam' : severity}|${hues.join('.')}`;
}

function appearance(name: string): vscode.DecorationRenderOptions {
  const [shape, hues] = name.split('|');
  const ids = hues.split('.').map((hue) => hueColorId(Number(hue)));
  const colors = ids.map(hex);
  // Marks stay on their own lines while you type next to them, until the next look.
  const rangeBehavior = vscode.DecorationRangeBehavior.ClosedClosed;
  const shared = { rangeBehavior, gutterIconSize: 'contain', isWholeLine: true };

  switch (shape) {
    case 'collision':
      return {
        ...shared,
        gutterIconPath: collisionIcon(colors, hex('gitray.collisionForeground')),
        backgroundColor: new vscode.ThemeColor('gitray.collisionBackground'),
        overviewRulerColor: new vscode.ThemeColor('gitray.collisionForeground'),
        overviewRulerLane: vscode.OverviewRulerLane.Center
      };
    case 'near':
      return {
        ...shared,
        gutterIconPath: nearIcon(colors, hex('gitray.nearMissForeground')),
        overviewRulerColor: new vscode.ThemeColor('gitray.nearMissForeground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right
      };
    default:
      return {
        ...shared,
        gutterIconPath: shape === 'seam' ? seamIcon(colors[0]) : rayIcon(colors),
        overviewRulerColor: new vscode.ThemeColor(ids[0]),
        overviewRulerLane: vscode.OverviewRulerLane.Right
      };
  }
}

function note({ severity, regions }: Run): string {
  // The one that has already happened comes first, when there is one; see Analyzer.analyze.
  const [first, ...others] = [...regions].sort((a, b) => Number(!!a.source.pr) - Number(!!b.source.pr));
  const more = others.length > 0 ? ` +${others.length}` : '';
  if (severity !== 'collision') return `· ${label(first)}${more}`;
  const title = headline(first);
  const short = title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
  return `⟂ ${label(first)}${more} ${short}`;
}
