/**
 * Who changes what, and where that meets your copy.
 *
 * It learns in three steps, each cheaper to repeat than the one before: what everybody else
 * changes, which files your branch changes, and then, for the few files on both lists, the
 * edits themselves. Reading edits is left until last because there can be megabytes of them
 * and almost none matter; the files on both lists are where every conflict has to be.
 *
 * What a commit contains never changes, so anything read is kept under the ids of the file
 * versions it came from. A new commit or somebody's push then costs only what is new in it.
 */

import type { Change, Commit, Hunk, PullRequest, Region, Source } from '../core/types.js';
import type { Git, Span } from '../providers/git.js';
import { compare, without } from './collision.js';

/** Edits kept before starting over, by file version. Far more than a busy branch needs. */
const MAX_CACHED = 5_000;

export interface Tip {
  /** Undefined for the mainline. */
  pr?: PullRequest;
  tip: string;
  /** Whether this is what you pushed of the branch you are on, and so nobody else's work. */
  yours?: boolean;
}

/** Your copy of one file. */
interface Copy {
  path: string;
  /** Its path where your branch left the mainline. */
  from: string;
  /** Its content there, when that is known. */
  baseId?: string;
  /** Names the content it has now. */
  id: string;
  /** The content itself, when it has not been saved. */
  text?: string;
  /** What you changed. */
  own: readonly Hunk[];
}

/** A file you have, and one of the others who changes it. */
interface Meeting {
  copy: Copy;
  source: Source;
  change: Change;
}

type Versions = Pick<Change, 'oldId' | 'newId'>;

const spanId = ({ base, tip }: Span): string => `${base}..${tip}`;
const editId = ({ oldId, newId }: Versions): string => `${oldId}..${newId}`;

/** Who changes what, all of it as of one moment. */
interface View {
  /** The mainline, when it is known, and then every pull request that could be compared. */
  sources: readonly Source[];
  /** Who changes each file, by its path at the point where you parted ways. */
  touched: ReadonlyMap<string, readonly Source[]>;
  /** What your branch changes, by current path. */
  working: ReadonlyMap<string, Change>;
  /** The commit your own work is measured from. */
  workBase: string;
}

const NOTHING: View = { sources: [], touched: new Map(), working: new Map(), workBase: '' };

export class Analyzer {
  /** Replaced as a whole, so that work already under way never sees half of a new one. */
  private view = NOTHING;

  private head = '';
  /** Where each tip and HEAD part ways, or '' when they have nothing in common. */
  private bases: ReadonlyMap<string, string> = new Map();
  private listings = new Map<string, ReadonlyMap<string, Change>>();

  /** The edits between two stored versions of a file, and from one to your copy. */
  private readonly stored = new Map<string, readonly Hunk[]>();
  private readonly yours = new Map<string, readonly Hunk[]>();
  private readonly landed = new Map<string, Promise<Commit[]>>();

  constructor(private readonly git: Git) {}

  get sources(): readonly Source[] {
    return this.view.sources;
  }

  // --- Who changes what ---------------------------------------------------------------------

  /**
   * Look again at what everybody changes, you included, and return the files you do.
   *
   * Your work starts where your branch left the mainline. Measuring it from where a pull
   * request started instead would count everything that landed upstream since as yours.
   */
  async refresh(head: string, tips: readonly Tip[]): Promise<string[]> {
    const sources = await this.readSources(head, tips);
    const workBase = sources.find((source) => !source.pr)?.base ?? head;
    const changes = await this.git.working(workBase);

    const touched = new Map<string, Source[]>();
    for (const source of sources) {
      for (const from of source.changes.keys()) {
        const others = touched.get(from);
        if (others) others.push(source);
        else touched.set(from, [source]);
      }
    }
    const working = new Map(changes.map((change) => [change.path, change]));
    this.view = { sources, touched, working, workBase };
    return [...working.keys()];
  }

  /** There is nothing here to compare. */
  clear(): void {
    this.view = NOTHING;
  }

  private async readSources(head: string, tips: readonly Tip[]): Promise<Source[]> {
    if (head !== this.head || tips.some(({ tip }) => !this.bases.has(tip))) {
      const commits = [...new Set(tips.map(({ tip }) => tip))];
      const bases = await this.git.mergeBases(commits);
      this.bases = new Map(commits.map((commit) => [commit, bases.get(commit) ?? '']));
      this.head = head;
    }

    const spans = tips.flatMap((tip) => {
      const base = this.bases.get(tip.tip);
      // Histories that never meet have no common ground to compare on.
      return base ? [{ ...tip, base }] : [];
    });

    const unread = spans.filter((span) => span.base !== span.tip && !this.listings.has(spanId(span)));
    const read = await this.git.changes(unread);
    for (const span of unread) {
      const changes = read.get(span.tip) ?? [];
      this.listings.set(spanId(span), new Map(changes.map((change) => [change.from, change])));
    }
    const wanted = new Set(spans.map(spanId));
    for (const id of this.listings.keys()) if (!wanted.has(id)) this.listings.delete(id);

    const all = spans.map((span) => ({
      ...span,
      changes: this.listings.get(spanId(span)) ?? new Map<string, Change>()
    }));
    return all
      .filter(({ yours }) => !yours)
      .map(({ pr, base, tip, changes }): Source => {
        const source = { pr, base, tip, changes };
        const parent = all.find((other) => isStackedOn(source, other));
        if (!parent) return source;
        // It contains everything its parent does. Its own files are the ones it takes further.
        const further = [...changes].filter(([from, { newId }]) => parent.changes.get(from)?.newId !== newId);
        return { ...source, changes: new Map(further), parent };
      });
  }

  /** Does anybody else change this file, by whatever name it had when you parted ways? */
  isTouched(file: string): boolean {
    return this.view.touched.has(this.view.working.get(file)?.from ?? file);
  }

  /** What you call a file now, given its path where you parted ways. */
  yourPath(from: string): string {
    for (const change of this.view.working.values()) if (change.from === from) return change.path;
    return from;
  }

  // --- Where they meet ----------------------------------------------------------------------

  /** Place everybody's edits in these files, given the text of any that are unsaved. */
  async analyze(files: ReadonlyMap<string, string | undefined>): Promise<Map<string, Region[]>> {
    const { view } = this;
    const copies = await this.readCopies(files, view);
    const meetings = copies.flatMap((copy) =>
      (view.touched.get(copy.from) ?? []).map(
        (source): Meeting => ({ copy, source, change: source.changes.get(copy.from) as Change })
      )
    );
    const [yoursFor] = await Promise.all([this.readYours(meetings), this.readStored(meetings, view)]);

    const found = new Map<string, Region[]>();
    for (const file of files.keys()) found.set(file, []);
    for (const { copy, source, change } of meetings) {
      const yours = yoursFor(copy, change);
      for (const edit of compare(this.editsOf(source, change), yours, this.mineOf(yours, copy, change))) {
        // An open pull request earns a quiet mark, because somebody is at work there. What has
        // already merged is history, and only worth one where it meets your work.
        if (!source.pr && edit.severity === 'ambient') continue;
        const commits = source.pr ? undefined : await this.commitsBehind(source, change);
        found.get(copy.path)?.push({ source, change, ...edit, commits });
      }
    }
    // A stable sort, so the mainline stays ahead of pull requests on the same line.
    for (const regions of found.values()) regions.sort((a, b) => a.line - b.line);
    return found;
  }

  /** What this source changed itself, rather than what it was built on. */
  private editsOf(source: Source, change: Change): readonly Hunk[] {
    const edits = this.stored.get(editId(change)) ?? [];
    const earlier = source.parent?.changes.get(change.from);
    return earlier ? without(edits, this.stored.get(editId(earlier)) ?? []) : edits;
  }

  /**
   * What you changed yourself, out of everything that is different in your copy.
   *
   * Told apart by what the edits are, not by where they ended up: when upstream worked on the
   * same lines there can be several ways to line the versions up, and a position in one of
   * them says nothing about another.
   */
  private mineOf(yours: readonly Hunk[], copy: Copy, { oldId }: Change): readonly Hunk[] {
    if (copy.own.length === 0) return [];
    if (copy.baseId === undefined || copy.baseId === oldId) return yours;
    return without(yours, this.stored.get(editId({ oldId, newId: copy.baseId })) ?? []);
  }

  /** Read your side of these files: the saved ones together, each unsaved one on its own. */
  private async readCopies(
    files: ReadonlyMap<string, string | undefined>,
    { working, workBase }: View
  ): Promise<Copy[]> {
    const saved = [...files]
      .filter(([file, text]) => text === undefined && working.has(file))
      .map(([file]) => namesOf(working.get(file) as Change));
    const patches = this.git
      .workingPatch(workBase, saved)
      .then((diffs) => new Map(diffs.map((diff) => [diff.path, diff])));

    return Promise.all(
      [...files].map(async ([file, text]): Promise<Copy> => {
        const change = working.get(file);
        const from = change?.from ?? file;
        if (text !== undefined) {
          const baseId = change?.oldId ?? (await this.git.resolve(`${workBase}:${from}`)) ?? '';
          const own = await this.git.bufferPatch(baseId, text);
          return { path: file, from, baseId, id: '', text, own };
        }
        const diff = (await patches).get(file);
        // Not yours, so it is whatever that commit says, and saying so is as good as an id.
        if (!diff) return { path: file, from, id: `${workBase}:${file}`, own: [] };
        return { path: file, from, baseId: diff.oldId, id: diff.newId, own: diff.hunks };
      })
    );
  }

  /**
   * Read the edits everybody else makes to these files, all in one process: the other side's,
   * and for a file you changed as well, whatever landed on it before you branched.
   */
  private async readStored(meetings: readonly Meeting[], { workBase }: View): Promise<void> {
    if (this.stored.size > MAX_CACHED) this.stored.clear();
    const wanted = new Map<string, { span: Span; names: string[] }>();
    const want = (versions: Versions, span: Span, names: string[]) => {
      if (!this.stored.has(editId(versions))) wanted.set(editId(versions), { span, names });
    };
    for (const { copy, source, change } of meetings) {
      want(change, source, namesOf(change));
      const earlier = source.parent?.changes.get(change.from);
      if (source.parent && earlier) want(earlier, source.parent, namesOf(earlier));
      if (copy.own.length > 0 && copy.baseId !== undefined && copy.baseId !== change.oldId) {
        const versions = { oldId: change.oldId, newId: copy.baseId };
        want(versions, { base: source.base, tip: workBase }, [copy.from]);
      }
    }
    if (wanted.size === 0) return;

    const reads = [...wanted.values()];
    const spans = new Map(reads.map(({ span }) => [spanId(span), span]));
    const files = new Map(reads.map(({ names }) => [names.join('\0'), names]));
    for (const diff of await this.git.patches([...spans.values()], [...files.values()])) {
      this.stored.set(editId(diff), diff.hunks);
    }
    // Some changes have no edits to show, such as a new file mode. Not to be asked again.
    for (const id of wanted.keys()) if (!this.stored.has(id)) this.stored.set(id, []);
  }

  /**
   * Read your copies again from where each of the others started.
   *
   * Usually the file was the same there as where you started, and what is already known will
   * do. It differs when work landed on it in between.
   */
  private async readYours(
    meetings: readonly Meeting[]
  ): Promise<(copy: Copy, change: Change) => readonly Hunk[]> {
    if (this.yours.size > MAX_CACHED) this.yours.clear();
    const unsaved = new Map<string, readonly Hunk[]>();
    const key = (copy: Copy, change: Change) => `${change.oldId}..${copy.id || copy.path}`;

    const asked = new Set<string>();
    const saved = new Map<Source, Meeting[]>();
    const reading: Promise<void>[] = [];
    for (const meeting of meetings) {
      const { copy, source, change } = meeting;
      const id = key(copy, change);
      const known = change.oldId === copy.baseId || (copy.text === undefined && this.yours.has(id));
      if (known || asked.has(id)) continue;
      asked.add(id);
      if (copy.text === undefined) {
        const group = saved.get(source);
        if (group) group.push(meeting);
        else saved.set(source, [meeting]);
      } else {
        const read = this.git.bufferPatch(change.oldId, copy.text);
        reading.push(read.then((hunks) => void unsaved.set(id, hunks)));
      }
    }
    for (const [source, group] of saved) {
      const files = group.map(({ copy, change }) => [...new Set([copy.path, change.from])]);
      reading.push(
        this.git.workingPatch(source.base, files).then((diffs) => {
          for (const { copy, change } of group) {
            const diff = diffs.find(({ from }) => from === change.from);
            this.yours.set(key(copy, change), diff?.hunks ?? []);
          }
        })
      );
    }
    await Promise.all(reading);

    return (copy, change) => {
      if (change.oldId === copy.baseId) return copy.own;
      const known = copy.text === undefined ? this.yours : unsaved;
      return known.get(key(copy, change)) ?? [];
    };
  }

  /** The commits that landed on one file, newest first. */
  private commitsBehind(mainline: Source, change: Change): Promise<Commit[]> {
    const id = `${spanId(mainline)} ${change.path}`;
    let commits = this.landed.get(id);
    if (!commits) {
      if (this.landed.size > MAX_CACHED) this.landed.clear();
      commits = this.git.log(mainline, namesOf(change));
      this.landed.set(id, commits);
      commits.catch(() => this.landed.delete(id));
    }
    return commits;
  }
}

/** Is one pull request's branch based on the other's, with nothing in between? */
function isStackedOn(span: Tip & Span, other: Tip & Span): boolean {
  if (!span.pr || !other.pr || other.pr.isCrossRepository) return false;
  return other.pr.headRefName === span.pr.baseRefName && other.base === span.base;
}

/** Both names of a renamed file, because git can only pair them when it is shown both. */
function namesOf({ path, from }: Pick<Change, 'path' | 'from'>): string[] {
  return path === from ? [path] : [path, from];
}
