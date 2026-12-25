# The benchmark

`npm run perf` runs the real extension against large public repositories, through a
developer's day, and fails when it gets in the way or gets an answer wrong. Run it before a
release, and whenever somebody says GitRay is slow.

```
npm run perf                          react, vscode, and kubernetes, this working tree
npm run perf -- --testbed vscode      one of them (or several, separated by commas)
npm run perf -- --all                 TypeScript too, for its enormous files
npm run perf -- --src <ref>           measure another version
npm run perf -- --compare <summary>   show the numbers of an earlier run alongside
npm run perf -- --profile             write a CPU profile of every phase
npm run perf -- --refresh             record the open pull requests again
```

The first run of each repository clones it, which takes a few minutes and a gigabyte or more.
Everything is kept in `%LOCALAPPDATA%\gitray-perf`, or `~/.cache/gitray-perf`, or wherever
`GITRAY_PERF_DIR` says. Recording needs a GitHub token, from `GITHUB_TOKEN` or `gh auth token`.

## What happens

You are on a branch 40 commits behind, with edits in the files the most pull requests touch,
half of them committed. The window opens, you refresh, open the most contested file, type in
it, move around, save, and commit. Each step is measured from what sets it off until the
extension has stopped reacting to it.

The open pull requests were recorded once and are replayed, so two runs do the same work.

## What is measured

- **Held** is the longest the extension host's thread was unavailable at a stretch. Every
  extension shares that thread, so this is the freeze somebody could feel, and the number to
  watch. On Windows a timer runs up to 15 ms late by itself; each run prints that floor.
- **Wall** is how long it took for everything to be on screen. Mostly waiting for git, which
  holds up nobody.
- **Git** is how many processes were started. When it grows with the size of the repository,
  something is being asked one at a time.
- **Input p95** is how long a keystroke or cursor movement held the thread, and **settle** is
  how long after the last key the marks were right again.

The limits are in [`testbeds.ts`](testbeds.ts).

## What is checked

Among other things, that GitRay is right. Every recorded pull request is really merged into
your work with `git merge-tree`, and the files in conflict have to be the ones GitRay said.

## Finding out why

`--profile` writes a `.cpuprofile` for each phase, which VS Code opens as a flame chart. Each
run also leaves the extension's log next to its results.
