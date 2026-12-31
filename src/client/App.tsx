import { useEffect, useMemo, useRef, useState } from "react";
import type { CommitListHandle } from "./CommitList";
import { defaultLayout } from "./layout";
import { ViewToggle, layoutOptions } from "./ViewToggle";
import { ResizeHandle } from "./ResizeHandle";
import type { FocusedPane } from "./navigation";
import { useKeyboardNavigation, type DetailNavigationAdapter } from "./useKeyboardNavigation";
import { api, token } from "./api";
import { Failure } from "./Failure";
import { CommitView } from "./CommitView";
import { HistoryPane } from "./HistoryPane";
import { useRepositoryQueries } from "./useRepositoryQueries";
import { useLiveConnection } from "./useLiveConnection";
import { useViewerPreferences } from "./useViewerPreferences";
import { viewerPreferences } from "./preferences";
import { usePreference } from "./usePreference";
import { useCommitSelection } from "./useCommitSelection";
import { useSyntaxService } from "./useSyntaxService";
import { useQuery } from "@tanstack/react-query";
import type { LocalScope, CommitSummary } from "../repository/types";
import { LOCAL_CHANGES_ID } from "./localChanges";

export function App() {
  const { wrap, setWrap, filesMode, setFilesMode, diffMode, setDiffMode, layout, setLayout } = useViewerPreferences();
  const viewerRef = useRef<HTMLDivElement>(null);
  const { mode } = layout;
  const sizes = layout.sizes[mode];
  const resize = (axis: "primary" | "secondary", value: number) => setLayout(current => ({
    ...current, sizes: { ...current.sizes, [current.mode]: { ...current.sizes[current.mode], [axis]: value } },
  }));
  const split = (value: number) => `minmax(0, ${value}fr) 6px minmax(0, ${100 - value}fr)`;
  const columns = mode === "columns"
    ? `minmax(0, ${sizes.primary}fr) 6px minmax(0, ${(100 - sizes.primary) * sizes.secondary / 100}fr) 6px minmax(0, ${(100 - sizes.primary) * (100 - sizes.secondary) / 100}fr)`
    : split(sizes.primary);
  const [revision, setRevision] = useState("");
  const [selected, setActive] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const localSelected = selected === LOCAL_CHANGES_ID;

  const [localScope, setLocalScope] = useState<LocalScope>("all");
  const syntaxService = useSyntaxService();
  const [focusedPane, setFocusedPane] = useState<FocusedPane>("commits");
  const historyRef = useRef<HTMLElement>(null);
  const commitListRef = useRef<CommitListHandle>(null);
  const connection = useLiveConnection(token!);
  const [refExclusions, setRefExclusions] = usePreference(viewerPreferences.refExclusions);
  const [historyOrder, setHistoryOrder] = usePreference(viewerPreferences.historyOrder);
  const revealSelection = useRef(false);
  const { metadata, references, history, commits, loadMoreHistory } = useRepositoryQueries(revision, refExclusions, historyOrder);
  const extending = anchor && selected && anchor !== selected;
  const range = useMemo(() => extending ? commitRange(commits, anchor, selected) : null, [commits, anchor, selected, extending]);
  const picks = useMemo(() => picked ? commits.filter(commit => picked.has(commit.id)).map(commit => commit.id) : null, [commits, picked]);
  const setSelected = (id: string | null, extend = false, toggle = false) => {
    setCursor(null);
    if (toggle && id && selected && !localSelected) {
      const next = new Set(picked ?? range?.ids ?? [selected]);
      if (!next.delete(id)) next.add(id);
      const active = next.has(id) ? id : [...next].at(-1) ?? null;
      setPicked(next.size > 1 ? next : null);
      setAnchor(active);
      setActive(active);
      return;
    }
    setPicked(null);
    if (!extend || !anchor || localSelected) setAnchor(id);
    setActive(id);
  };
  const detailId = useCommitSelection(localSelected ? null : range?.end ?? selected);
  const localChanges = useQuery({ queryKey: ["localChanges"], enabled: metadata.isSuccess && !metadata.data.bare,
    queryFn: ({ signal }) => api.localChanges.query(undefined, { signal }), refetchInterval: 2000, retry: false });
  const hasLocalRow = metadata.isSuccess && !metadata.data.bare;
  const commitOffset = hasLocalRow ? 1 : 0;
  const focusedId = cursor ?? selected;
  const selectedCommitIndex = commits.findIndex(commit => commit.id === focusedId);

  useEffect(() => {
    if (!revealSelection.current) return;
    if (selected === null || localSelected) { revealSelection.current = false; return; }
    if (selectedCommitIndex >= 0) {
      commitListRef.current?.reveal(selectedCommitIndex, false);
      revealSelection.current = false;
    } else if (history.hasNextPage && !history.isFetching && !history.isError) loadMoreHistory();
    else if (history.isSuccess && !history.hasNextPage && !history.isFetching) revealSelection.current = false;
  }, [selected, localSelected, selectedCommitIndex, history.data, history.isFetching, history.isError, history.isSuccess, history.hasNextPage, loadMoreHistory]);
  const revealHistory = (index: number, focus: boolean) => {
    if (hasLocalRow && index === 0) {
      if (focus) historyRef.current?.querySelector<HTMLButtonElement>(".local-changes-row")?.focus({ preventScroll: true });
    } else commitListRef.current?.reveal(index - commitOffset, focus);
  };
  const detailNavigationRef = useRef<DetailNavigationAdapter | null>(null);
  useKeyboardNavigation({
    focusedPane,
    commits: {
      count: commits.length + commitOffset,
      selectedIndex: localSelected ? 0 : selectedCommitIndex < 0 ? -1 : selectedCommitIndex + commitOffset,
      select: index => setSelected(hasLocalRow && index === 0 ? LOCAL_CHANGES_ID : commits[index - commitOffset]!.id),
      applySelection: ({ index, kind }) => {
        const commit = commits[index];
        if (!commit) return;
        if (kind !== "focus") setSelected(commit.id, kind === "extend", kind === "toggle");
        if (kind === "focus" || kind === "toggle") setCursor(commit.id);
      },
      reveal: revealHistory,
    },
    details: detailNavigationRef,
    focusReferences: () => historyRef.current?.querySelector<HTMLInputElement>("#reference")?.focus(),
  });
  useEffect(() => {
    // Refreshes can move the selected ID to a different row. Follow it while
    // navigating history without scrolling history when another pane is active.
    if (focusedPane !== "commits" || revealSelection.current || historyRef.current?.contains(document.activeElement) && !document.activeElement?.closest("[data-commit-id], .local-changes-row")) return;
    const index = localSelected ? 0 : selectedCommitIndex < 0 ? -1 : selectedCommitIndex + commitOffset;
    revealHistory(index, focusedId !== null);
  }, [focusedId, focusedPane, selectedCommitIndex, hasLocalRow]);
  const repositoryPath = metadata.data?.root ?? metadata.data?.gitDirectory;
  const repositoryName = repositoryPath?.split(/[\\/]/).filter(Boolean).at(-1);
  return <main className="app-shell">
    <header className="app-header">
      <div className="brand-mark" aria-hidden="true">G</div><h1>Gitudium</h1><span className="header-divider" />
      <span className="project-name">{repositoryName ?? "Git workspace"}</span>
    </header>
    <div className="workspace-bar">
      <div className="repository-info">
        {metadata.isPending ? <p role="status">Loading repository…</p> : metadata.isError ? <Failure error={metadata.error} retry={() => void metadata.refetch()} /> : <p className="repository"><span className="repository-path" title={repositoryPath}>{repositoryPath}</span><span className="ref-label" title={metadata.data.branch ?? undefined}>{metadata.data.branch ?? (metadata.data.head ? "Detached HEAD" : "No commits yet")}</span>{metadata.data.bare && <span className="muted">Bare repository</span>}</p>}
      </div>
      <div className="layout-control"><span>Layout</span><ViewToggle label="Viewer layout" value={mode} options={layoutOptions} onChange={mode => setLayout(current => ({ ...current, mode }))} /></div>
    </div>
    <div ref={viewerRef} className={`viewer layout-${mode}`} style={{ gridTemplateColumns: columns, gridTemplateRows: mode === "columns" ? "minmax(0, 1fr)" : split(sizes.secondary) }}>
      <HistoryPane historyRef={historyRef} commitListRef={commitListRef} focusedPane={focusedPane} onPaneFocus={setFocusedPane}
        order={historyOrder} onOrderChange={value => { revealSelection.current = true; setSelected(selected); setHistoryOrder(value); }}
        refExclusions={refExclusions} onRefExclusionsChange={value => { setRefExclusions(value); setSelected(null); setFocusedPane("commits"); }}
        revision={revision} onRevisionChange={value => { setRevision(value); setSelected(null); setFocusedPane("commits"); }}
        references={references.data} referencesPending={references.isPending} referencesSuccess={references.isSuccess}
        referencesError={references.isError ? references.error : null} onReferencesRetry={() => void references.refetch()}
        historyPending={history.isPending} historySuccess={history.isSuccess} historyError={history.isError ? history.error : null}
        onHistoryRetry={() => void (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch())}
        commits={commits} head={metadata.data?.head} selected={selected} cursor={cursor} rangeIds={picked ?? range?.ids} onSelect={setSelected}
        localChanges={hasLocalRow ? { count: localChanges.data?.files.length, selected: localSelected, pending: localChanges.isPending, error: localChanges.isError, onSelect: () => { setSelected(LOCAL_CHANGES_ID); if (localChanges.isError) void localChanges.refetch(); } } : undefined}
        canLoadMore={history.hasNextPage && !history.isFetching && !history.isError} onLoadMore={loadMoreHistory} fetchingNextPage={history.isFetchingNextPage} />
      <ResizeHandle className="primary-resizer" axis="vertical" viewer={viewerRef} value={sizes.primary} initial={defaultLayout().sizes[mode].primary} label="Resize commit log" onChange={value => resize("primary", value)} />
      <ResizeHandle className="secondary-resizer" axis={mode === "columns" ? "vertical" : "horizontal"} viewer={viewerRef} offset={mode === "columns" ? sizes.primary : 0} value={sizes.secondary} initial={defaultLayout().sizes[mode].secondary} label={mode === "columns" ? "Resize files and diff" : "Resize upper panes and diff"} onChange={value => resize("secondary", value)} />
      {localSelected && localChanges.data ? <CommitView key={LOCAL_CHANGES_ID} syntaxService={syntaxService} navigationRef={detailNavigationRef} id={LOCAL_CHANGES_ID}
        local={{ changes: localChanges.data, scope: localScope, onScopeChange: setLocalScope, refreshing: localChanges.isFetching, onRefresh: () => void localChanges.refetch() }}
        diffMode={diffMode} onDiffModeChange={setDiffMode} filesMode={filesMode} onFilesModeChange={setFilesMode} wrap={wrap} onWrapChange={setWrap} focusedPane={focusedPane} onPaneFocus={setFocusedPane} />
      : localSelected ? <><section className="files-panel" aria-label="Local changes">{localChanges.isError ? <Failure error={localChanges.error} retry={() => void localChanges.refetch()} /> : <p className="empty-hint" role="status">Loading local changes…</p>}</section><section className="diff-panel" aria-label="File diff" /></>
      : extending && !range ? <><section className="files-panel"><p className="empty-hint" role="status">Select commits on the same first-parent chain in the loaded history.</p></section><section className="diff-panel" aria-label="File diff" /></>
      : picks && picks.length !== picked?.size ? <><section className="files-panel"><p role="status">Some selected commits are outside the loaded history.</p></section><section className="diff-panel" aria-label="File diff" /></>
      : detailId ? <CommitView picks={picks} key={picks ? "picks:" + picks.join(":") : range ? range.start + detailId : detailId} range={range} syntaxService={syntaxService} navigationRef={detailNavigationRef} id={detailId} diffMode={diffMode} onDiffModeChange={setDiffMode} filesMode={filesMode} onFilesModeChange={setFilesMode} wrap={wrap} onWrapChange={setWrap} focusedPane={focusedPane} onPaneFocus={setFocusedPane} /> : <>
        <section className="files-panel" aria-label="Commit details and changed files" aria-busy={selected !== null}>{!selected && <><div className="panel-heading"><h2>Commit details</h2></div><p className="empty-hint">Select a commit to inspect its changed files. Shift-click for a range or Ctrl/Cmd-click to toggle individual commits.</p></>}</section>
        <section className="diff-panel" aria-label="File diff" aria-busy={selected !== null}>{!selected && <><div className="panel-heading"><h2>File diff</h2></div><div className="empty-state"><span className="brand-mark empty-icon" aria-hidden="true">G</span><h3>Explore your repository</h3><p>Select a commit from the log to inspect its<br />changed files and diffs.</p></div></>}</section>
      </>}
    </div>
    <footer className="status-bar"><span className={`connection ${connection}`} role="status"><span className="status-dot" aria-hidden="true" />{connection === "connected" ? "Live updates connected" : connection === "connecting" ? "Connecting live updates…" : "Disconnected — reconnecting. Displayed data may be stale."}</span></footer>
  </main>;
}

function commitRange(commits: CommitSummary[], anchor: string, active: string) {
  const parents = new Map(commits.map(commit => [commit.id, commit.parents[0]]));
  for (const end of [anchor, active]) {
    const start = end === anchor ? active : anchor;
    const ids = new Set<string>();
    for (let id: string | undefined = end; id && parents.has(id); id = parents.get(id)) {
      ids.add(id);
      if (id === start) return { start, end, ids };
    }
  }
  return null;
}
