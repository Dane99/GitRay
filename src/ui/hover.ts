/**
 * The card shown when you hover over somebody's work: who, what they wrote, and what it
 * means for you. Built when it is asked for, so marks cost nothing until you look at one.
 */

import * as vscode from 'vscode';
import type { Commit, Region } from '../core/types.js';
import type { Session } from '../session.js';
import type { Workspace } from '../workspace.js';

const MAX_CARDS = 5;
const MAX_DIFF_LINES = 14;
const MAX_COMMITS = 5;

export function registerHover(workspace: Workspace): vscode.Disposable {
  return vscode.languages.registerHoverProvider(
    { scheme: 'file' },
    {
      provideHover(document, { line }) {
        const at = workspace.locate(document.uri);
        if (!at) return undefined;
        const last = document.lineCount - 1;
        const here = at.session.regions(at.file).filter((region) => {
          const start = Math.min(region.line, last);
          return line >= start && line < Math.max(start + 1, region.end);
        });
        if (here.length === 0) return undefined;
        return new vscode.Hover(here.slice(0, MAX_CARDS).map((region) => card(at.session, region)));
      }
    }
  );
}

/** Who, and from where, for places with one line to spend. */
export function label({ source, commits = [] }: Region): string {
  if (source.pr) return `${source.pr.author} #${source.pr.number}`;
  const authors = new Set(commits.map((commit) => commit.author));
  const who = authors.size === 1 ? commits[0].author : authors.size === 0 ? 'Someone' : `${authors.size} people`;
  // With several commits there is no saying which of them wrote this line.
  const number = commits.length === 1 ? commits[0].prNumber : undefined;
  return `${who}${number ? ` #${number}` : ''} · merged`;
}

/** What it is about, in the words of whoever wrote it. */
export function headline({ source, commits }: Region): string {
  return source.pr?.title ?? commits?.[0]?.subject ?? 'landed on the mainline';
}

/** The arguments a link or a row hands to a command. */
export interface Target {
  root: string;
  /** Undefined means the mainline. */
  pr?: number;
  /** The file's path where the two sides parted ways. */
  from?: string;
}

function card(session: Session, region: Region): vscode.MarkdownString {
  const { source, change, commits = [] } = region;
  const { pr } = source;
  const card = new vscode.MarkdownString(undefined, true);
  card.isTrusted = {
    enabledCommands: ['gitray.openPullRequest', 'gitray.compare', 'gitray.showChange']
  };
  const link = (text: string, command: string, tooltip: string, target: Target): string =>
    `[${text}](command:gitray.${command}?${encodeURIComponent(JSON.stringify([target]))} "${tooltip}")`;
  const target: Target = { root: session.id, pr: pr?.number, from: change.from };

  if (pr) {
    const facts = [
      `$(account) ${escapeMarkdown(pr.author)}`,
      `$(git-branch) \`${codeSpan(pr.headRefName)}\``,
      `$(clock) ${relativeTime(pr.updatedAt)}`,
      ...(pr.isDraft ? ['$(git-pull-request-draft) draft'] : [])
    ];
    card.appendMarkdown(`**#${pr.number} · ${escapeMarkdown(pr.title)}**\n\n${facts.join(' &nbsp;·&nbsp; ')}\n\n`);
  } else {
    const branch = codeSpan(session.mainline?.branch ?? 'main');
    card.appendMarkdown(`**\`${branch}\` has moved under you**\n\n`);
  }

  card.appendMarkdown(`${verdict(region)}\n\n`);
  card.appendCodeblock(diffOf(region), 'diff');
  card.appendMarkdown(`\n${commits.length > 0 ? `${commitList(commits, MAX_COMMITS)}\n\n` : ''}`);

  // Only when the merge left its number behind. A guess would open somebody else's discussion.
  const number = pr?.number ?? (commits.length === 1 ? commits[0].prNumber : undefined);
  const open =
    number === undefined
      ? []
      : [link(pr ? 'Open PR' : `Open #${number}`, 'openPullRequest', 'Open this file’s changes on GitHub', { ...target, pr: number })];
  card.appendMarkdown(
    [
      ...open,
      link('Compare', 'compare', 'Your version next to theirs', target),
      link(pr ? 'Their change' : 'What landed', 'showChange', 'Only what they changed, without your edits', target)
    ].join(' &nbsp;·&nbsp; ')
  );
  return card;
}

/** What it means for you. A pull request may still move; what has landed is waiting. */
function verdict({ source, severity, distance, hunk }: Region): string {
  if (severity === 'collision') {
    const when = source.pr ? 'Merging will need a decision.' : 'Your next rebase will stop here.';
    return `$(warning) **This overlaps your own edit.** ${when}`;
  }
  if (severity === 'near') {
    return `$(info) ${distance} ${distance === 1 ? 'line' : 'lines'} from your nearest edit.`;
  }
  const [verb, count] =
    hunk.start === hunk.end
      ? ['Adds', hunk.to - hunk.at]
      : [hunk.at === hunk.to ? 'Removes' : 'Changes', hunk.end - hunk.start];
  return `${verb} ${count} ${count === 1 ? 'line' : 'lines'}. No conflict with your work.`;
}

function diffOf({ hunk }: Region): string {
  const lines = [...hunk.removed.map((line) => `-${line}`), ...hunk.added.map((line) => `+${line}`)];
  if (lines.length <= MAX_DIFF_LINES) return lines.join('\n');
  // The beginning and the end say the most.
  const kept = [lines.slice(0, MAX_DIFF_LINES - 4), lines.slice(-3)];
  return [...kept[0], `  … ${lines.length - MAX_DIFF_LINES + 1} more lines …`, ...kept[1]].join('\n');
}

export function commitList(commits: readonly Commit[], limit: number): string {
  const rows = commits.slice(0, limit).map(
    ({ sha, subject, author, date }) =>
      `- \`${sha}\` ${escapeMarkdown(subject)} — ${escapeMarkdown(author)}, ${relativeTime(date)}`
  );
  if (commits.length > limit) rows.push(`- … ${commits.length - limit} more`);
  return rows.join('\n');
}

export function relativeTime(when: string | number): string {
  const minutes = Math.max(0, Date.now() - new Date(when).getTime()) / 60_000;
  if (Number.isNaN(minutes)) return 'recently';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${Math.floor(minutes)}m ago`;
  const days = minutes / (60 * 24);
  if (days < 1) return `${Math.floor(minutes / 60)}h ago`;
  if (days < 7) return `${Math.floor(days)}d ago`;
  return days < 30 ? `${Math.floor(days / 7)}w ago` : `${Math.floor(days / 30)}mo ago`;
}

/** For text other people wrote: titles, names, commit subjects. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~$]/g, '\\$&');
}

/** For text inside backticks, where a backslash escapes nothing and only a backtick can end it. */
export function codeSpan(text: string): string {
  return text.replace(/`/g, '');
}
