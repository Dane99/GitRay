# Changelog

## 0.2.0

GitRay had grown complicated. This version is built again around the one thing it is for,
telling you about a merge conflict while you are still writing it, in about a third of the code.

- **Collisions are what git says they are.** The old rule looked right and was not. On random
  edits it missed about one real conflict in eight, because it compared diffs made differently
  from the ones git's merge makes, and it reported a conflict wherever both sides had made the
  *same* change. Your own pull request, squashed into `main` while you were still on its
  branch, lit up from top to bottom. Both diffs now come from git, made the way its merge makes
  them, and the tests hold the answers to thousands of real merges.
- **Conflicts that used to go unmentioned:** in a pull request's files beyond the first
  hundred, in a file that either side moved, in a file you deleted, in one you both added, and
  in images.
- **Your refs really are left alone.** Fetching the mainline also moved your `origin/main`,
  which the README promised it would not, and overwrote `FETCH_HEAD`. It does neither now.
- **Faster where you wait for it.** Asking GitHub takes about a quarter of the time. A window
  opens with the marks it had when it closed. A slow connection no longer holds up what can be
  worked out locally. Committing, and changes made outside the editor, are noticed right away
  rather than at the next refresh.
- **More pull requests.** The hundred most recently updated ones are watched, up from thirty.
- **Stacked pull requests are reported once**, for the one that introduced the overlap.
- A session that GitHub rejects can be replaced by signing in again. It used to hand the same
  one back.

Removed:

- The Radar, the explorer badges, muting, checking out a pull request, and the offline fixture.
- Eight settings: `includeOwnPullRequests`, `maxPullRequests`, `proximityLines`,
  `fetchPullRequestRefs`, `mainline.trackDrift`, `mutedPullRequests`, `mutedAuthors`, and
  `maxRegionsPerFile`. Pull requests you had muted show up again.

## 0.1.16

- **Measured against real repositories, and fixed where it fell over.** A new benchmark,
  `npm run perf`, runs GitRay's real code against microsoft/vscode, kubernetes/kubernetes,
  facebook/react, and microsoft/TypeScript through a developer's day — startup, polling,
  refresh, opening a file, typing, moving the cursor, saving, committing — and fails when
  the editor is held up or the answers change. It found what small repositories never
  showed. Against 0.1.15, a refresh in microsoft/vscode went from 6.6 s to 0.6 s, a commit
  in kubernetes from 21 s to 2.6 s, and the longest freeze there from 342 ms to 45 ms.
  - **Scans look at the files you actually changed.** Your work was measured from each pull
    request's own merge base, so everything that landed upstream after an old pull request
    branched counted as yours — in kubernetes, 691 files to analyze for 40 you had edited,
    and a working-tree diff for each of dozens of merge bases. It is now measured from where
    your branch left the mainline, which is one diff and exactly your files.
  - **Lining up a large file no longer freezes the editor.** That work now runs on a
    separate thread. A file tens of thousands of lines long that has drifted far from its
    base takes a moment to show its indicators, and nothing else waits for it.
  - **Committing keeps what a commit cannot change.** A pull request's merge base only moves
    when it contains a commit you just gained, which after an ordinary commit it never does.
    A commit used to recompute everything — over a hundred git processes in a busy
    repository — and now costs a handful.
  - **One scan per sync, not four.** A sync changes several things over a few seconds, and
    each change used to start its own scan before the pull request heads had even arrived.
  - **Git work overlaps instead of queueing,** a few merge bases and diffs at a time, and
    reading very large generated files no longer slows down quadratically.

## 0.1.15

- **GitRay is fast again.** It worked, but in a busy repository it was slow enough to get in
  the way of typing. Nothing about what it shows has changed; it just does far less work to
  show it.
  - **Moving the cursor no longer repaints the whole file.** Every selection change — which
    includes every keystroke — rebuilt every hover card and resent every gutter mark to the
    editor. Now only the end-of-line note is redrawn, and only when the cursor changes line.
  - **Git is asked in bulk instead of once per file.** A collision scan used to spawn a diff
    per file per pull request, a log per file for the mainline, and a `git show` per base
    copy, one after another — up to about a thousand processes per scan. A pull request's
    diff is now read once for every file it touches, the mainline once for the whole range,
    and file contents come through a single long-lived `git cat-file --batch`.
  - **A burst of changes is handled once.** A sync can change several things in a row, and
    each change used to repaint every surface and start its own scan. They are now gathered
    for a moment and handled together, a scan that finds nothing new announces nothing, and
    the explorer is told only about the files whose badge actually changed.
  - **Large, heavily edited files cannot freeze the editor.** Lining up your copy of a file
    against its base could take seconds on a file with thousands of changed lines. That work
    now stops after a quarter of a second, and the file falls back to a file-level indicator
    until it is saved.
  - **An idle poll costs a handful of git calls rather than dozens.** Which pull request heads
    are already local is read in one call instead of one per pull request, and the remote
    list and shallow-clone check are read once per pass.
  - **Caches survive a scan.** They were smaller than a single scan and evicted oldest-first,
    so every scan started cold. They now hold a full scan and evict least-recently-used.

## 0.1.14

- **The README's account of degraded mode was wrong about two of its three cases.** It said
  that without credentials, a GitHub remote, or full history GitRay falls back to file-level
  indicators. Only the last is true: the file-level index arrives with the pull request list,
  so a shallow clone, a failed fetch, or `gitray.fetchPullRequestRefs` turned off keeps it
  and loses only the line-level work. Missing credentials or a GitHub remote takes the list
  away too — what survives there is mainline drift, which is plain git. No behaviour changed;
  the documentation now describes what the code does.

## 0.1.13

- **The GitHub CLI is gone; the editor's own sign-in is the only transport.** GitRay used to
  prefer `gh` whenever it was installed and logged in, and fall back to the editor's session
  otherwise. Two transports answering the same question meant two sets of failure modes, two
  ways to resolve a repository, and behaviour that differed between machines for reasons a
  user could not see — a colleague's `gh repo set-default` was enough to change which
  repository their sidebar described. There is now one path, and it needs nothing installed.
  - **GitHub Enterprise works through the editor instead of through `gh`.** Set
    `github-enterprise.uri` to your server and sign in; GitRay reads the host from your
    remote and talks to that server's `/api/graphql` rather than github.com. When the
    setting does not name the host your remote is on, the sidebar says so and names the
    setting — the previous advice was to install a CLI.
  - **Checking out a pull request is GitRay's own now**, and no longer needs `gh` installed.
    A fork's head comes from `refs/pull/<n>/head` on the base remote, which is the only copy
    that exists there, and the new branch is wired to push back to the fork when the pull
    request allows maintainer edits — and to the read-only pull ref when it does not, rather
    than to a remote that would refuse the push. An existing branch of the same name is
    fast-forwarded, never reset: a branch carrying commits the pull request does not have is
    refused *before* the checkout switches, so you are left where you were reading the error
    rather than parked on somebody else's branch.
  - **The sidebar's sign-in row knows which repository it belongs to.** It used to sign in to
    whichever host the active editor's repository was on, which is the wrong account in the
    one workspace where it matters: a github.com repository open beside an Enterprise one
    shows two sign-in rows, and clicking either while reading a file from the other opened a
    dialog that could not help.
  - **Remote selection lost its best input and does not pretend otherwise.** `gh` did fork
    base-repo resolution, and nothing here can replace it: asking GitHub which repository a
    fork came from returns a repository your clone may well have no remote for, and the
    refs still have to be fetched from a remote that exists. Selection is now
    `gitray.remote`, then `upstream`, `github`, `origin`. If your pull requests live
    somewhere the convention does not find, the setting is the answer and the sidebar names
    it when a fetch fails.
  - Opening a pull request GitRay has not seen — a number typed into the palette, or one
    that closed while the sidebar was open — derives the URL from the remote instead of
    asking `gh` for a redirect. The file anchor survives that path now, where before it was
    dropped; when nothing knows which repository the number belongs to, that is said rather
    than silently doing nothing.

## 0.1.12

- **Unmuting a pull request brings its indicators back.** Muting deletes the local
  `refs/gitray/*` head; unmuting re-fetches it. But the pull request returns to the open
  list *before* the fetch lands — `setPullRequests` fires synchronously and the fetch is
  awaited after it — so the repaint it triggers ran against a ref that was not on disk yet.
  Both answers computed in that window were then cached against the pull request's head oid,
  which does not change when the ref comes back:
  - `mergeBaseFor` cached the `undefined` merge base. That cache is cleared only when HEAD
    moves, so the file was written off for the rest of the session.
  - `regionsFor` cached the empty diff — the one that actually fires, because muting prunes
    a pull request's cached regions while leaving its merge base warm, so the diff is what
    meets the missing ref.

  Neither is an answer worth remembering: a head that is not on disk yet is a transient
  state, not a statement that the histories do not meet. Both now return without caching,
  while a genuinely unrelated history is still remembered so the question is asked once.
  A successful fetch also announces itself, so the surfaces recompute as soon as the objects
  land rather than waiting out the poll interval.

  Reachable without muting anything — it is the same race on the first sync after any pull
  request head changes — but muting and unmuting hit it every time.

- **Multi-root workspaces see every repository, not just the first.** GitRay attached to the
  first workspace folder backed by a git repository and stopped looking. Everything below
  that decision — the store, the poll loop, the collision scan, every badge, every diff —
  was built for that one repository, so a workspace holding a service and its client, or a
  fork checked out beside its upstream, went dark everywhere but one folder. It went dark
  quietly: no row, no status, no log line to say the other repositories were there. Each git
  folder now gets its own session, and the surfaces the editor only lets an extension
  register once read across all of them.
  - The sidebar puts a row per repository above the usual sections, with the same three
    counts the status bar totals, so a number can be traced back to where it came from
    without expanding anything. A single repository keeps the flat shape it had.
  - Everything that is about a file follows the file — hover cards, badges, `Alt+F8`, and
    the diff commands all act on the repository the document belongs to, so a shared path
    like `src/app.ts` can no longer be read out of the wrong one. Diff URIs carry their
    repository for the same reason. A repository nested inside another workspace folder
    claims its own files.
  - Refresh and *Unmute All* act on the window from the palette or the view title, and on
    one repository from its row. The Radar is per repository and retargets rather than
    opening a second panel, since ranking files across repositories would produce a top
    entry that means nothing.
  - Every `gitray.*` setting is now folder-scoped, so each repository can point at its own
    remote or mainline. Mutes are written to the folder they were made in: the workspace
    list is shared by every folder, so a mute of #5 used to silence an unrelated #5 next
    door.
  - Sessions are reconciled rather than rebuilt when folders come and go, so adding a second
    folder does not restart the first one's sync or re-fetch heads it already has. Folder
    events are serialized: two arriving while a pass was suspended in git used to attach the
    same folder twice, orphaning a session that kept polling until the window closed. A pass
    suspended in git when the extension shuts down is abandoned rather than finishing into a
    disposed workspace, since `deactivate` also runs on disable and update — where the host
    keeps running and an orphan's poll timer would outlive the extension.
  - Hover card links carry their repository. A card is markdown, so its arguments are frozen
    when it is painted and cannot consult anything later — the fallback they would otherwise
    land on is the *focused* editor's repository, which is the wrong one whenever the card is
    over a split you are not focused in.
  - A restored Radar panel survives a reload. VS Code hands panels back the moment the
    serializer is registered, before the first repository has been discovered, so reading the
    session list there found it empty and threw the tab away — single-repository windows
    included.
  - The status bar stays visible whenever any repository is degraded, even when the healthy
    ones have nothing to report. Otherwise the only notice of the breakage was hidden by the
    counts being zero.

## 0.1.11

- **"Compare" no longer buries their change in yours.** The diff put your working file on
  the left, so their edit arrived interleaved with every change of your own — on a file you
  had been working in, the one thing the command exists to show was the hardest thing in it
  to find. Two new commands put the common ancestor on the left instead: `Show Only Their
  Change` for a pull request, `Show Only What Landed on the Mainline` for merged work. Both
  are on the hover card next to Compare, and on the context menu of any file row.
  - Both sides come out of the local object store, so this costs one `git show` per side and
    no network. The merge base is the one the analyzer already computed, which is what keeps
    the diff and the gutter indicators from ever disagreeing about which commit the base is.
  - The old command is unchanged and is still what the sidebar's file rows open. The two
    views answer different questions — your copy on the left is what shows whether their
    change lands on yours, the ancestor is what shows what they wrote — and neither one can
    do both. What would do both is a three-way merge view, which VS Code does not expose to
    extensions.
  - The new views are in ancestor coordinates, so with edits of your own above their hunk
    the line numbers match nothing in your buffer. GitRay's own indicators do not paint
    there either: both sides are virtual documents, and decorations only attach to real
    files. In a shallow clone or after a force push there may be no common ancestor at all,
    and rather than diff against the wrong commit it says so and leaves Compare to you.
- **A diff opened from a collision row now opens that row's file.** The rows under *Collisions*
  keep their path inside `analysis` rather than at the top level, and the argument reader
  only looked at the top level — so the command found no file and fell back to the active
  editor, quietly diffing whatever happened to be focused instead. Nothing errored, which is
  what made it survive: you got a real diff of the wrong file. Present since the mainline
  compare shipped, and newly worth fixing now that the same menu carries three entries.

## 0.1.10

- **Hover links land on the file, not at the top of the pull request.** "Open PR" opened the
  discussion and left you to find the file you had just been reading, in a diff that might
  be forty files long — the one action on the card that made you redo work the card had
  already done for you. GitHub names each file on a Files tab with an anchor derived from
  the sha256 of its path, so the destination is computable without asking GitHub anything:
  the link now opens that file's changes directly, and so does `Open #N` on merged work.
  - The anchor matches only when your checkout and the diff spell the path the same way, so
    a rename between them misses — the pull request renaming the file itself, or a rename
    landed since it merged. Either way the browser stays at the top of the Files tab, which
    is where the link used to land. The miss costs a scroll, never a wrong destination.
  - Only the surfaces that are about a file pass one. Opening a pull request from the
    palette or from its row in the sidebar still opens the pull request, rather than
    guessing a file from whichever editor happens to be focused.

## 0.1.9

- **The fork workflow works.** `origin` was hardcoded everywhere a remote was needed, which
  is the wrong remote for the setup GitRay is most useful in: fork a repository and `origin`
  is *your* copy, while the pull requests and the mainline live on `upstream`. Neither half
  failed out loud. `refs/pull/*` does not exist on a fork, so head fetches found nothing and
  line-level indicators never appeared; a fork's default branch is frozen wherever its last
  sync left it, so drift measured as zero. `gh` resolved the base repository correctly the
  whole time, which made the extension half-work — harder to notice than an outright failure.
  - GitRay now works the remote out instead of assuming one. `gitray.remote` decides when it
    is set; otherwise the remote pointing at whatever repository `gh` resolved, since gh
    already does fork base-repo resolution including `gh repo set-default`; otherwise the
    name preference gh itself falls back to — `upstream`, then `github`, then `origin`.
  - `gitray.remote` is honoured even when it names a remote that does not exist. The sidebar
    says which name was not found rather than quietly falling back to one that answers,
    because on a plain clone that fallback is indistinguishable from a working setup.
  - The editor's GitHub session now asks about the same repository the refs are fetched from.
    Previously it parsed `origin` while gh resolved the base repo, so the two transports
    could describe different repositories on the same machine.
  - A failed head fetch names the remote it tried and points at `gitray.remote`, which is
    what the fork case looks like from the outside. Without `gh` the same typo is reported
    at the probe instead, and it names the setting there too rather than reporting itself as
    "no GitHub repository" and sending the reader to look at their remotes.
  - Both fixes work without a reload. Repointing `gitray.remote` re-probes, so the metadata
    follows the refs instead of listing pull requests from the repository it settled on at
    startup; and the remote list is re-read every pass, so `git remote add upstream …` — the
    fix the failure message asks for — takes effect on the next refresh.
  - The host is compared alongside `owner/name` when matching a remote to what `gh`
    resolved, so an Enterprise repository is not satisfied by a public mirror of the same
    name. `gh repo view` reports it in the request GitRay was already making.
  - Nothing in the git layer defaults to `origin` any more — every remote is passed in, so
    the assumption cannot quietly return. `scripts/demo-collision.ts` resolves it the same
    way the extension does.

## 0.1.8

- **The GitHub CLI is no longer required.** It was the largest thing standing between
  installing GitRay and seeing anything: a user without `gh` got a sidebar row telling them
  to go and install a CLI, for the sake of one metadata request per minute. VS Code already
  ships a GitHub authentication provider, and GitRay now falls back to it.
  - `gh` is still preferred whenever it is installed and logged in. It costs GitRay no
    permission of its own and it already understands Enterprise hosts, host config, and
    fork base repositories — none of which a parsed `origin` URL knows about.
  - The fallback asks GitHub's GraphQL API for exactly the fields `gh pr list --json` asks
    for, so both transports produce the same pull requests, sorted and trimmed identically.
    It is still one request per refresh, still 1 GraphQL point, still metadata only.
  - `gitray.maxPullRequests` now stops at 100 rather than 200, and is clamped to it rather
    than merely validated. One request returns one page of a hundred, and GitRay does not
    paginate; the old ceiling was a setting that could only be honoured on machines with
    `gh`, which is the same repository showing two different numbers on two machines.
  - No token is stored. It is borrowed from the editor's session for the length of one
    request. Nothing on a timer can open a sign-in dialog: the silent lookup is the only
    one polling ever makes, and the interactive one lives behind an explicit command.
  - Being signed out is now an actionable sidebar row rather than an instruction —
    clicking it runs `GitRay: Sign in to GitHub`, and the next refresh follows immediately.
  - Two things still need `gh`, and both say so plainly instead of failing: GitHub
    Enterprise hosts, because the editor's provider signs in to github.com only, and
    *Check Out Pull Request Branch*, because checking out a fork head needs a ref that does
    not exist on `origin` and a push configuration a local branch would get wrong. The
    checkout gate asks whether gh can actually act, not merely whether it is installed —
    "installed but logged out, with the editor's session carrying the extension" is a state
    the fallback made reachable, and it used to fail with gh's raw stderr in a popup.
  - A session that expires mid-session now re-probes on the next pass rather than surfacing
    as an error, so the CLI can take over from a dead session, or the reverse, with no reload.

## 0.1.7

- **Muting is a whole feature now.** It had grown lopsided in both directions:
  `gitray.mutedAuthors` was read by the sync engine but no command ever wrote it, so muting
  a person meant hand-editing settings.json; and muting a pull request was one click with
  no way back except *Unmute All*, because nothing anywhere showed you what was muted.
  - A collapsed **Muted** section at the bottom of the sidebar lists every muted author and
    pull request, each with an inline unmute button. Muted pull requests keep their title
    and author, so the row can be judged without opening GitHub.
  - Entries GitRay is no longer tracking — a number whose pull request merged long ago —
    still get a row rather than being stranded in the settings forever.
  - Added `GitRay: Mute Author`, `GitRay: Unmute Pull Request`, and `GitRay: Unmute
    Author`. All of them, plus `Mute Pull Request`, now appear in the command palette and
    prompt for their target.
  - Muted logins are stored as GitHub spells them and matched case-insensitively.
- Fixed: commands invoked from a sidebar context menu ignored the row they were invoked
  from. VS Code hands a context menu the tree node, not the argument object the hover card
  passes, so *Mute* on a pull request opened a quick pick asking which pull request you
  meant — having just been told.

## 0.1.6

- **GitRay now flags conflicts with work that has already merged.** Until now only *open*
  pull requests were watched, which left a hole at the worst possible place: the moment a
  colleague's branch merged it vanished from every surface — at exactly the moment its
  overlap with your work stopped being hypothetical and started waiting for you at your
  next rebase. The mainline is now treated as one more collaborator, and the verdict reads
  `main has moved under you`.
  - Marks appear only where the drift meets your own edits. Ambient mainline activity is
    deliberately not drawn: a merged commit is history, and marking every line the mainline
    has moved since you branched would light up half the repository.
  - The hover leads with the commits that landed and says *your next rebase will stop
    here*, and links back to the original pull request when the merge left its number in
    the subject.
  - Drift is plain git, so it keeps working with `gh` missing, unauthenticated, or offline.
  - The sidebar, status bar, explorer badges, and radar all report it, so a day with
    nothing open is no longer a day where GitRay has nothing to say.
  - The mainline is re-read when a pull request leaves the open list — that *is* the merge
    event — and otherwise at most every five minutes.
  - Its copy lives at `refs/gitray/mainline/<branch>`, never `refs/remotes/origin/<branch>`:
    advancing the latter would make `git status` start reporting a "behind" count you did
    not ask for.
  - Configurable with `gitray.mainline.trackDrift` and `gitray.mainline.branch`.
- Added `GitRay: Compare With the Mainline`, which diffs a file against the exact commit
  the indicators were computed from.

## 0.1.5

- Documented what `ambient` and `collisionsOnly` each show and hide — including that
  `collisionsOnly` still shows near misses — in a README section the settings table now
  links to.

## 0.1.4

- The exponential backoff for unreachable remotes now actually engages. The sync engine
  swallowed its own failures, so the scheduler's failure counter never moved and a dead
  network was retried at full cadence forever, despite the README promising otherwise.
- The collision scanner no longer reuses stale line alignments for files with unsaved
  edits. It passed a constant document version into the analyzer's cache, so the sidebar,
  status bar, and explorer badges could disagree with the editor gutter about the same
  file until the next save.
- Being offline is now reported as GitHub being unreachable instead of telling a
  logged-in user to run `gh auth login`.
- `Check Out Pull Request Branch` goes through `gh pr checkout`, so it works for pull
  requests from forks, whose branches do not exist on `origin`.
- Quiet polls no longer repaint every surface: a sync that returns the same pull requests
  in the same state fires no change event and triggers no rescan.
- HEAD watching now resolves the real `.git` directory, so it works in linked worktrees.
- Walking collisions backwards from a file outside the hot list no longer skips the last
  file.
- Replaced literal NUL bytes in two source files with `\0` escapes. The bytes made git
  and code-search tools treat `store.ts` and `analyzer.ts` as binary; a test now guards
  against raw control bytes in source.
- Removed dead code (`authorIsBot`, the unused `syncing` status, several unused exports)
  and corrected README claims that had drifted from the implementation.

## 0.1.3

- Documented `gitray.maxRegionsPerFile`, which the README settings table had omitted since
  the first release, and rewrote that table so each entry says what the setting does
  instead of trailing off into a fragment.

## 0.1.2

- `gitray.includeOwnPullRequests` now defaults to `true`. Excluding your own work only
  made sense while you were standing on that branch; the moment you switched away, your
  own open pull request was as invisible as anyone else's, and on a repository where you
  are the only author GitRay had nothing to show at all. Set it to `false` for the old
  behaviour.

## 0.1.1

- Fixed the sidebar sitting on "GitRay is starting up." forever. The view had one static
  welcome message and no empty state, so any repository with nothing to track — including
  every repository where you are the only pull request author, since your own are hidden
  by default — looked like an extension that never finished launching. The view now
  reports what it actually found: still starting, nothing to track, or not a git
  repository.

## 0.1.0

First release.

- Collaborator change indicators in the editor gutter, derived from the repository's open
  pull requests: ambient rays, insertion seams, near-miss markers, and collision marks.
- Conflict prediction computed in merge-base coordinates, matching git's own rule that
  overlapping *or adjacent* changes conflict. Verified against real `git merge` runs.
- Hover cards with the pull request, author, a diff of the change, and actions.
- GitRay sidebar with a collisions section and every open pull request.
- Explorer file badges and a status bar summary.
- Radar panel: hot spots ranked by contention, plus a lane per pull request.
- Compare a collaborator's version of a file against yours in a real VS Code diff.
- Offline fixture mode for development.

Metadata comes from the user's own `gh` CLI; all file content is read from local git. One
API request per refresh regardless of pull request count.
