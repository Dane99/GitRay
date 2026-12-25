# GitRay

See what your collaborators are changing, before git tells you.

GitRay reads your repository's open pull requests and marks them in your editor: a quiet ray
in the gutter where a teammate is working, and a clear collision mark where their work and
yours overlap. You find out about a merge conflict while you are writing it, not when you
merge.

It watches the mainline too. When a pull request merges, its overlap with your work stops
being a possibility and starts waiting for your next rebase, so that is when it matters most.

Your code is never sent anywhere. GitRay asks GitHub which pull requests are open, using the
sign-in VS Code already has, and does everything else with your local `git`.

## What you see

**In the editor**

| Mark | Meaning |
| --- | --- |
| `│` a thin ray | Somebody is changing these lines. No conflict with your work. |
| `▸` a wedge | They inserted lines here that you do not have. |
| `◇` a hollow diamond | Their change is within three lines of yours. |
| `◆` a solid diamond, on a tinted line | Their change collides with yours. Merging will need a decision. |

Everybody gets a colour of their own, so you learn who is who. Work that has already merged
is grey, and is only marked where it meets your own edits. Hover over a marked line to see
who, which pull request, and what they wrote, with links to compare it with your version, to
see their change by itself, or to open it on GitHub. `Alt+F8` and `Shift+Alt+F8` step through
your collisions.

What you do shows right away: as you type, before you save, and when you commit or switch
branches. What others do shows within a minute.

**In the sidebar**, in the order it deserves attention: whether the mainline has moved, what
collides with your work, and every open pull request with its files.

**In the status bar**: `5 ⑂ 12 ⟂ 2` is five open pull requests, twelve commits you do not have
yet, and two collisions.

## When is something a collision?

When git would say so. For each pull request and each file you have changed, GitRay:

1. finds the commit you both started from,
2. asks git for their edits and for yours since then, unsaved ones included, and
3. compares them by the rule git's merge uses: edits conflict when the lines they replace
   overlap or touch, unless both sides made the same edit.

Both diffs are made exactly the way git's merge makes them, so the answers are the same ones.
The tests hold GitRay to that. They make random edits to hundreds of files, really merge them,
and require the two to agree about every file. The benchmark does it again with the real
pull requests of three large repositories.

Some of what follows from doing it this way:

- **Only your own work counts as yours.** If a pull request already conflicts with something
  on the mainline, that is for its author to sort out, and you do not hear about it.
- **Moved files are followed**, whichever side moved them, as long as git can tell.
- **Stacked pull requests are reported once.** An overlap belongs to the pull request that
  introduced it, not to every one built on top.
- **Files too large to compare line by line**, and images, collide when both of you change them.

Two limits to know about. If a file was moved on the mainline *after* a pull request started,
GitRay does not connect that pull request's changes to the file's new name. And a new file of
yours counts from when you add it to git.

## Getting started

Install it, open a repository, and sign in to GitHub if the sidebar offers to. That is all.

You need `git` 2.30 or newer, VS Code 1.90 or newer, and a clone with its full history. In a
shallow clone there is no telling where branches parted; `git fetch --unshallow` fixes that.

**Forks.** If you have a remote called `upstream`, GitRay takes the pull requests from there
rather than from your fork. If yours is called something else, set `gitray.remote`.

**GitHub Enterprise.** Point VS Code's own `github-enterprise.uri` setting at your server and
sign in. The server has to be on the standard HTTPS port.

**Several repositories in one window** are each watched separately.

## What it does to your repository

It fetches the open pull requests and the mainline into refs of its own:

```
refs/gitray/pr/142
refs/gitray/mainline/main
```

These do not show up in `git branch`, and each one goes away when its pull request closes.
GitRay never merges, checks out, or pushes anything. It never touches your branches, your
working tree, or `origin/main`, so `git status` says what it always did.

*GitRay: Remove Local GitRay Refs* deletes them all, as does:

```sh
git for-each-ref --format='delete %(refname)' refs/gitray | git update-ref --stdin
```

Each refresh costs one request to GitHub, however many pull requests are open, and one
`git fetch` if anything is new. Refreshing pauses while the window is in the background. The
hundred most recently updated pull requests are watched.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `gitray.decorations.mode` | `ambient` | `ambient` marks everything, `collisionsOnly` marks only what collides with your work or comes close, and `off` marks nothing. *GitRay: Toggle Editor Marks* switches between them. |
| `gitray.decorations.showInlineAnnotations` | `true` | Notes at the ends of lines, on collisions and on marked lines under your cursor. |
| `gitray.refreshInterval` | `60` | Seconds between checks for what others are doing. `0` checks only when you ask. |
| `gitray.includeDrafts` | `false` | Include draft pull requests. |
| `gitray.ignoreGlobs` | lock files, build output | Files to leave out. |
| `gitray.remote` | | The remote the pull requests are on. Empty means `upstream`, `github`, or `origin`, whichever exists first. |
| `gitray.mainline.branch` | | The branch your work will be merged into. Empty means the repository's default branch. |

## Development

```sh
npm install
npm run watch      # then press F5 to open a window with GitRay in it
npm run check      # typecheck, lint, and test
npm run perf       # measure it on large, real repositories
```

The code follows the question it answers:

- `src/providers/` asks git and GitHub for facts.
- `src/model/` works out who changes what and where that meets your copy. `collision.ts` is
  the conflict rule, and `analyzer.ts` is everything around it.
- `src/session.ts` keeps one repository up to date and decides when to look again.
- `src/ui/` shows it.

`test/host.ts` is a stand-in for VS Code that can be typed in, and `test/world.ts` is a
repository on GitHub with people working in it. Most tests put the two together and check what
ends up on screen. They need git 2.40 or newer, for `git merge-tree`. The random edits in `agreement.test.ts` are the same on every run; set
`GITRAY_SEED` to try others.

To see a collision without waiting for one, open a busy repository with GitRay and run
`npx tsx scripts/demo-collision.ts <path to it>`, which changes a line that an open pull
request changes too. Add `--revert` to undo it.

## License

MIT
