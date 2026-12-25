/**
 * Shared vocabulary.
 *
 * Line numbers are 0-based and ranges are half-open, so an empty range is an insertion
 * point. There are two coordinate systems, and mixing them is a bug: a hunk's `start` and
 * `end` are lines in the version both sides started from, which is where git decides
 * whether two changes conflict. Its `at` and `to`, and everything drawn in an editor, are
 * lines in the newer copy.
 */

export interface PullRequest {
  number: number;
  title: string;
  author: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  isDraft: boolean;
  /** Whether the branch lives in a fork. */
  isCrossRepository: boolean;
  updatedAt: string;
  url: string;
}

/** One commit that landed on the mainline since your branch left it. */
export interface Commit {
  sha: string;
  author: string;
  /** ISO 8601. */
  date: string;
  subject: string;
  /** The pull request it closed, when the subject still says so. */
  prNumber?: number;
}

/** One contiguous edit to a file. */
export interface Hunk {
  /** The lines replaced in the old version. Empty for an insertion. */
  start: number;
  end: number;
  /** Where the replacement sits in the new version. Empty for a deletion. */
  at: number;
  to: number;
  removed: string[];
  added: string[];
  /** Whether what was added ends the file without a newline, which git counts as different. */
  unterminated?: boolean;
}

/** One file that differs between two versions of the repository. */
export interface Change {
  /** Its path in the new version, or the old one when it was deleted. */
  path: string;
  /** Its path in the old version. Differs from `path` only for a rename. */
  from: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  /** What it holds on each side, as blob ids. Empty where there is no file. */
  oldId: string;
  newId: string;
}

/** A `Change` with its edits read. */
export interface FileDiff extends Omit<Change, 'status'> {
  hunks: Hunk[];
}

/** Somebody else's work: an open pull request, or whatever already landed on the mainline. */
export interface Source {
  /** Undefined for the mainline. */
  pr?: PullRequest;
  /** The commit this work and yours both started from. */
  base: string;
  tip: string;
  /** What it changes, by the path each file has at `base`. */
  changes: ReadonlyMap<string, Change>;
  /** For a pull request stacked on another: that one, with everything it changes. */
  parent?: Source;
}

export interface Mainline {
  branch: string;
  /** Where your branch left it, and where it is now. Equal when nothing has landed. */
  base: string;
  tip: string;
  /** What landed in between, newest first. */
  commits: readonly Commit[];
}

/** How somebody else's edit relates to your own work. */
export type Severity = 'ambient' | 'near' | 'collision';

/** Somebody else's edit, placed in your copy of the file. */
export interface Region {
  source: Source;
  change: Change;
  hunk: Hunk;
  severity: Severity;
  /** Lines to your nearest edit. 0 for a collision, Infinity when you have none. */
  distance: number;
  /** Where to draw it, in your copy. Equal when they inserted lines you do not have. */
  line: number;
  end: number;
  /** For the mainline: the commits that touched this file, newest first. */
  commits?: readonly Commit[];
}

/** Something that keeps GitRay from doing its job, in words for the sidebar. */
export interface Problem {
  message: string;
  /** Whether signing in to GitHub would fix it. */
  signIn?: boolean;
}
