# Ideas from IntelliJ IDEA’s VCS Log

**Exploratory notes. No features, priorities, shortcuts, or release targets have been selected.** The sections group ideas by the questions a user might ask. Each idea can be evaluated independently.

The starting point is JetBrains’ [VCS Log source](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log). The links below point to examples worth studying. The interactions and trade-offs described here are possibilities for Gitudium, including some extensions of those examples.

Gitudium is a local, read-only Git viewer. These ideas use its existing commit log, changed-files pane, diff, and keyboard navigation. Staging, committing, interactive rebasing, and conflict resolution are outside this exploration.

## How did I get here?

- **Follow a parent or child.** Moving one row can land on an unrelated branch in either log order. An ancestry command could jump directly when there is one destination and offer a numbered chooser with short hashes and subjects when there are several. For a merge, identify the first parent. A destination outside the loaded page may need more history. A destination hidden by a filter needs a way to reveal it without silently changing the filter.
- **Go back and forward.** After jumping across the graph or opening file history, return to the previous commit, file, scroll position, and focus. Decide which deliberate jumps deserve a history entry so that holding down a row-navigation key doesn't fill the stack.
- **Jump to a hash or ref.** Resolve a pasted hash, abbreviated hash, branch, or tag even when its row hasn't loaded. Show candidates for ambiguous prefixes. Keep jumping to a row distinct from changing which refs the log includes.

Possible bindings from the discussion were Alt+Down for parent, Alt+Up for child, and Alt+Left/Right for back and forward. Browser and OS conflicts need checking, especially for back and forward.

JetBrains examples include [parent and child navigation](https://github.com/JetBrains/intellij-community/blob/master/platform/vcs-log/impl/src/com/intellij/vcs/log/ui/actions/GoToParentOrChildAction.kt) and [jumping to a hash or ref](https://github.com/JetBrains/intellij-community/blob/master/platform/vcs-log/impl/src/com/intellij/vcs/log/ui/actions/GoToHashOrRefAction.java).

## When did this file or line change?

- **File history.** Open history from a changed file, keep that file selected while moving through commits, and show each revision’s diff in the existing panes. One possible interaction is H to enter and Escape to restore the previous log and selection. Follow renames using the path at each revision. Renames across merges, copies, deletions, and paths reused for unrelated files complicate the history.
- **Blame.** Annotate lines in a full-file view with the responsible commit and author. Selecting an annotation could jump to the introducing change and let the user return to the same line. The selected revision and side of the diff determine which file to annotate.
- **History filters.** Combine author, date, message, and path criteria with the existing ref selector. Make active filters visible and individually removable. A path filter might answer “what touched this directory?” while file history follows a specific file across renames. Decide how to display ancestry when intermediate commits are hidden.

See JetBrains’ [file history implementation](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log/impl/src/com/intellij/vcs/log/history) and [filter models](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log/impl/src/com/intellij/vcs/log/ui/filter).

## What changed between two points?

A user could select two commits with Ctrl+Click or a keyboard action, then inspect the changed files and diff. Showing the base and target explicitly would make direction clear even when the log order changes.

| Question | Comparison |
| --- | --- |
| How do two snapshots differ? | Compare the trees at A and B directly. |
| How does this revision differ from my checkout’s commit? | Compare A with HEAD, excluding local edits. |
| What did the topic branch change since divergence? | Compare the merge base of main and topic with the topic tip. |
| What is the combined effect of a selected range? | Compare the first parent of the range start with the range end. |

The last row describes Gitudium’s existing [range comparison](../src/repository/git.ts). For example, on a linear history A → B → C, comparing snapshots B and C shows only C’s change. Selecting the inclusive range B through C also includes B’s change. Reusing the range calculation for snapshot comparison would give a misleading result.

Open questions include how to swap endpoints, how to handle unrelated histories or multiple merge bases, and whether a moving ref should update an open comparison.

See JetBrains’ [Compare Revisions action](https://github.com/JetBrains/intellij-community/blob/master/platform/vcs-log/impl/src/com/intellij/vcs/log/ui/actions/CompareRevisionsFromLogAction.kt).

## Which branch contains this work?

- **Highlight branch differences.** When comparing feature/login with main, distinguish commits reachable only from feature/login, only from main, and from both. Keep shared history visible with reduced emphasis. This preserves graph context during a pre-rebase review.
- **List containing branches.** For a selected commit, show local and remote-tracking branches whose tips descend from it. This answers “has this commit reached main?” even when no branch label sits on its row.
- **Highlight unpushed commits.** Compare a local branch with its configured upstream. Explain when no upstream exists and that remote-tracking refs only reflect the last fetch.

These are ancestry questions. A cherry-pick or rebase can put an equivalent patch on another branch under a different commit ID. A reachability highlight alone cannot establish whether the patch is present.

See JetBrains’ [containing branches lookup](https://github.com/JetBrains/intellij-community/blob/master/platform/vcs-log/impl/src/com/intellij/vcs/log/data/ContainingBranchesGetter.kt) and [row highlighters](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log/impl/src/com/intellij/vcs/log/ui/highlighters).

## How can I keep my place in a large log?

- **Bookmarks.** A command such as B could toggle a marker on a commit. A bookmarks filter could bring those commits back into view. Browser storage could keep markers local to each repository, although changing the server port changes the browser origin. Rewritten commits may become unreachable.
- **Row highlighting.** Optional cues could identify the current user’s commits, merges, current-branch history, bookmarks, unpushed commits, and branch differences. Consider multiple author identities and overlapping cues. Keep keyboard focus and selection legible, and provide cues beyond color.
- **Collapse linear history.** Replace an uninterrupted chain with an expandable row showing the hidden commit count. Decide whether labels, bookmarks, search hits, or the selected commit prevent collapse. Preserve branch and merge points so the graph still communicates ancestry.

See JetBrains’ [bookmark provider](https://github.com/JetBrains/intellij-community/blob/master/platform/vcs-log/impl/bookmarks/src/com/intellij/platform/vcs/log/impl/bookmarks/VcsLogBookmarkProvider.kt) and [graph implementation](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log/graph).

## Architecture worth studying

Gitudium already separates [repository topology](../src/repository/commitTopology.ts), [history ordering](../src/repository/historyOrdering.ts), [graph routing](../src/client/graphRouting.ts), and [viewport handling](../src/client/graphViewport.ts). The [graph specification](../specs/graph.md) describes the ordering and pagination guarantees that any experiment would need to preserve.

| IntelliJ concept | Possible application in Gitudium |
| --- | --- |
| Permanent graph | Reuse ancestry data across changes to the view, with a defined lifetime for each repository snapshot. |
| Visible graph | Derive displayed rows and edges from filters, ordering, and collapsed segments. Keep actual Git parents distinguishable from the next visible ancestors. |
| Graph controllers | Isolate transformations so filtering and collapsing can be tested together, including across page boundaries. |
| Log highlighters | Let independent rules contribute cues to a row, with explicit precedence for selection and focus. |
| History indexing | Measure repeated searches on large repositories before considering a persistent index. Account for startup cost, disk use, ref changes, and rewritten history. |

Useful starting points are JetBrains’ [graph API](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log/graph-api), [graph implementation](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log/graph), and [log data layer](https://github.com/JetBrains/intellij-community/tree/master/platform/vcs-log/impl/src/com/intellij/vcs/log/data).
