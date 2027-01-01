# Changelog

<!-- next-header -->
## [Unreleased]

## [0.6.0] - 2027-01-01

- Review a combined diff for a range of commits or individual commits selected across the log.
- Keep your commit selection when moving between the log, changed files, and reference selector.

## [0.5.2] - 2026-12-25

- Choose **Branch structure** (the default) to group branches near shared ancestors or **Recent activity** to see newer commits first while preserving ancestry. Log settings remember your choice, and switching order keeps the selected commit in view.
- Fixed misleading graph connections around overlapping merges and improved branch ordering when filtering history or loading more commits.
- Switched to VS Code’s diff engine for line alignment and inline highlights in unified and side-by-side views, including plain text files.
- Replaced the diff settings menu with an **Ignore whitespace** button. Manual Git algorithm selection and syntax-aware line matching are no longer available.

## [0.5.1] - 2026-10-28

No user-facing changes.

## [0.5.0] - 2026-10-28

- Added a pinned **Local Changes** entry to review staged and unstaged changes together or separately.
- Added syntax-aware line matching and a diff settings menu for choosing line alignment, Git’s diff algorithm, and whitespace filtering.
- Fixed diffs for renamed and copied files and gave long file paths more room in the changed files pane.
- Fixed graph lines that joined before reaching their shared parent commit.

## [0.4.0] - 2026-10-10

- Added grouped autocomplete and selection expressions to the reference selector. Log settings now remember excluded refs, and the selector can override those exclusions.
- Added per-file change counts, line numbers in unified diffs, syntax highlighting, and highlights for changed words.
- Added options to expand context, view the full file, pair related lines, and ignore whitespace.
- Press Left or `h` from the commit log to focus the reference selector. Press Enter after completing a selection to return to the log.
- Reduced flicker when moving quickly between commits or toggling whitespace filtering.

## [0.3.0] - 2026-10-06

- Added a compact commit graph that adjusts its width as you scroll through branches and merges.
- Large histories now load more commits automatically as you scroll. Fixed a failure that could prevent loading the next page of complex histories.

## [0.2.0] - 2026-10-05

- Added arrow-key and `h`, `j`, `k`, `l` navigation across the commit log, changed files, and diff. Use `n` and `p` to change the selection in the parent pane without moving focus.
- Added keyboard shortcuts to scroll diffs by page or jump to the beginning or end.
- Switching commits now selects the first changed file automatically. Keyboard navigation keeps selections visible.

## [0.1.0] - 2026-10-04

- Released Gitudium as a standalone, read-only browser viewer for local Git repositories. The viewer refreshes automatically when the repository changes.
- Browse commit history, inspect changed files as a tree or list, and review unified or side-by-side diffs.
- Resize panes and choose a layout, file view, diff view, and line wrapping preference. Gitudium remembers your choices.
- Configure the viewer with command-line options or environment variables.

<!-- next-url -->
[Unreleased]: https://github.com/smmoosavi/gitudium/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/smmoosavi/gitudium/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/smmoosavi/gitudium/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/smmoosavi/gitudium/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/smmoosavi/gitudium/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/smmoosavi/gitudium/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/smmoosavi/gitudium/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/smmoosavi/gitudium/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/smmoosavi/gitudium/releases/tag/v0.1.0
