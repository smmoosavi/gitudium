import { createHash } from "node:crypto";
import { RepositoryError } from "./types";
import { HISTORY_CHUNK_SIZE } from "./limits";
import { LocalChangesReader } from "./local";
import type { LocalScope } from "./types";
import type {
  ChangedFile, CommitDetails, DiffResult, HistoryPage,
  HistoryQuery, Reference, RepositoryMetadata, RepositoryReader, SourceFile, SourceResult, WhitespaceMode,
} from "./types";

import { SUMMARY_FORMAT, DETAILS_FORMAT, parseReferences, referenceNames, parseSummaries, parseTopology, parseDetails, parseChangedFiles, parseNumstat } from "./parsers";
import { orderHistory, isHistoryOrderMode, type HistoryOrderMode } from "./historyOrder";
import { GitRunner, MAX_OUTPUT } from "./runner";
import { isRevision, isHistoryExpression, isRefExclusions, refExclusionPatterns, isLiteralPath } from "./validation";
const MAX_DIFF = 1024 * 1024;
const MAX_TIPS = 4096;
const MAX_HISTORY_SNAPSHOTS = 128;
const MAX_HISTORY_SNAPSHOT_COMMITS = 1_000_000;
const MAX_TOPOLOGY_OUTPUT = 64 * 1024 * 1024;

interface HistorySnapshot {
  order: HistoryOrderMode;
  ids: readonly string[];
  refs: Map<string, string[]>;
}

function invalid(message: string): never {
  throw new RepositoryError("INVALID_INPUT", message);
}

function validateRevision(value: string): void {
  if (!isRevision(value) || value.length > 1024) {
    invalid("Expected a non-option revision naming one commit.");
  }
}

function validatePath(path: string): void {
  if (!isLiteralPath(path)) {
    invalid("Expected a repository-relative literal file path.");
  }
}

export class GitRepositoryReader implements RepositoryReader {
  private readonly runner: GitRunner;
  private readonly local: LocalChangesReader;
  private readonly historySnapshots = new Map<string, HistorySnapshot>();

  private constructor(cwd: string) {
    this.runner = new GitRunner(cwd);
    this.local = new LocalChangesReader(cwd, this.run.bind(this));
  }

  localChanges(signal?: AbortSignal) { return this.local.changes(signal); }
  localDiff(scope: LocalScope, path: string, signal?: AbortSignal, whitespace?: WhitespaceMode) { return this.local.diff(scope, path, signal, whitespace); }
  localSources(scope: LocalScope, path: string, signal?: AbortSignal) { return this.local.sources(scope, path, signal); }

  static async discover(cwd: string, signal?: AbortSignal): Promise<GitRepositoryReader> {
    const reader = new GitRepositoryReader(cwd);
    try {
      await reader.run(["rev-parse", "--absolute-git-dir"], signal);
    } catch (error) {
      if (error instanceof RepositoryError && error.code === "GIT_FAILED") {
        throw new RepositoryError("NOT_A_REPOSITORY", "The launch directory is not inside a Git repository.");
      }
      throw error;
    }
    const bare = (await reader.run(["rev-parse", "--is-bare-repository"], signal)).trim() === "true";
    const root = (await reader.run(bare ? ["rev-parse", "--absolute-git-dir"] : ["rev-parse", "--show-toplevel"], signal)).trim();
    return new GitRepositoryReader(root);
  }

  private run(args: string[], signal?: AbortSignal, limit = MAX_OUTPUT, input?: string): Promise<string> {
    return this.runner.run(args, signal, limit, input);
  }

  private async resolve(revision: string, signal?: AbortSignal): Promise<string> {
    validateRevision(revision);
    try {
      return (await this.run(["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`], signal)).trim();
    } catch (error) {
      if (error instanceof RepositoryError && error.code === "GIT_FAILED") {
        throw new RepositoryError("REVISION_NOT_FOUND", "Revision does not resolve to a commit.");
      }
      throw error;
    }
  }

  async metadata(signal?: AbortSignal): Promise<RepositoryMetadata> {
    const bare = (await this.run(["rev-parse", "--is-bare-repository"], signal)).trim() === "true";
    const gitDirectory = (await this.run(["rev-parse", "--absolute-git-dir"], signal)).trim();
    const commonDirectory = (await this.run(["rev-parse", "--path-format=absolute", "--git-common-dir"], signal)).trim();
    const root = bare ? null : (await this.run(["rev-parse", "--show-toplevel"], signal)).trim();
    const objectFormat = (await this.run(["rev-parse", "--show-object-format"], signal)).trim();
    if (objectFormat !== "sha1" && objectFormat !== "sha256") throw new RepositoryError("GIT_FAILED", "Unsupported Git object format.");
    let head: string | null = null;
    try { head = await this.resolve("HEAD", signal); } catch (error) {
      if (!(error instanceof RepositoryError) || error.code !== "REVISION_NOT_FOUND") throw error;
    }
    let branch: string | null = null;
    try { branch = (await this.run(["symbolic-ref", "--quiet", "--short", "HEAD"], signal)).trim(); } catch (error) {
      if (!(error instanceof RepositoryError) || error.code !== "GIT_FAILED") throw error;
    }
    return { root, gitDirectory, commonDirectory, bare, head, branch, objectFormat, capabilities: { history: true, firstParentDiffs: true } };
  }

  async references(signal?: AbortSignal): Promise<Reference[]> {
    const output = await this.run(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)", "refs/"], signal);
    return parseReferences(output);
  }

  private async allHistoryTips(signal?: AbortSignal, exclusions: string[] = []): Promise<string[]> {
    const output = await this.run(["rev-parse", ...exclusions.map(pattern => `--exclude=${pattern}`), "--all"], signal);
    const ids = [...new Set(output.trim() ? output.trim().split("\n") : [])];
    const tips: string[] = [];
    if (ids.length) {
      const peeled = await this.run(["cat-file", "--batch-check=%(objectname) %(objecttype)"], signal, MAX_OUTPUT,
        ids.map(id => `${id}^{}`).join("\n") + "\n");
      for (const line of peeled.trim().split("\n")) {
        const [id, type] = line.split(" ");
        if (type === "commit") tips.push(id);
        if (tips.length > MAX_TIPS) throw new RepositoryError("OUTPUT_LIMIT", "Too many history tips.");
      }
    }
    try { tips.push(await this.resolve("HEAD", signal)); } catch (error) {
      if (!(error instanceof RepositoryError) || error.code !== "REVISION_NOT_FOUND") throw error;
    }
    return tips;
  }

  private async historyTips(expression: string, signal?: AbortSignal, exclude = ""): Promise<string[]> {
    if (!isHistoryExpression(expression)) invalid("Expected a history revision expression.");
    if (!isRefExclusions(exclude)) invalid("Expected comma-separated ref exclusion patterns.");
    const exclusions = refExclusionPatterns(exclude).map(pattern => pattern.startsWith("refs/") ? pattern : `refs/heads/${pattern}`);
    const terms = expression.trim() ? expression.split(",").map(term => term.trim()) : [];
    const positive = new Set<string>();
    const negative = new Set<string>();
    if (!terms.some(term => !term.startsWith("!"))) {
      for (const id of await this.allHistoryTips(signal, exclusions)) positive.add(id);
    }
    let refs: Reference[] | undefined;
    for (const term of terms) {
      const excluded = term.startsWith("!");
      const revision = excluded ? term.slice(1) : term;
      const selected = excluded ? negative : positive;
      if (revision === "all") {
        for (const id of await this.allHistoryTips(signal, excluded ? [] : exclusions)) selected.add(id);
      } else if (/[*?\[]/.test(revision)) {
        refs ??= await this.references(signal);
        const glob = new Bun.Glob(revision);
        for (const ref of refs) {
          const shorthand = ref.name.replace(/^refs\/(?:heads|remotes|tags)\//, "");
          const matches = (value: string) => glob.match(value)
            || revision.endsWith("/*") && value.startsWith(revision.slice(0, -1));
          if (matches(ref.name) || matches(shorthand)) {
            // Resolve the full ref to peel nested annotated tags, too.
            try { selected.add(await this.resolve(ref.name, signal)); } catch (error) {
              if (!(error instanceof RepositoryError) || error.code !== "REVISION_NOT_FOUND") throw error;
            }
          }
        }
      } else {
        selected.add(await this.resolve(revision, signal));
      }
    }
    if (positive.size + negative.size > MAX_TIPS) throw new RepositoryError("OUTPUT_LIMIT", "Too many history tips.");
    // Signed immutable object IDs capture both reachability roots and exclusions.
    return [...positive].sort().concat([...negative].sort().map(id => `^${id}`));
  }

  async history(query: HistoryQuery = {}, signal?: AbortSignal): Promise<HistoryPage> {
    const limit = query.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_CHUNK_SIZE) invalid(`History limit must be between 1 and ${HISTORY_CHUNK_SIZE}.`);
    if (query.order !== undefined && !isHistoryOrderMode(query.order)) invalid("Unknown history order.");
    if (query.cursor && (query.revision !== undefined || query.exclude !== undefined || query.order !== undefined)) invalid("Use either a cursor or revision/exclusion/order settings, not both.");
    let snapshot: string;
    let saved: HistorySnapshot;
    let offset = 0;
    if (query.cursor) {
      const cursor = query.cursor;
      if (typeof cursor.snapshot !== "string" || !/^[a-f0-9]{64}$/.test(cursor.snapshot) || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > 1_000_000) invalid("Invalid history cursor.");
      snapshot = cursor.snapshot;
      const existing = this.historySnapshots.get(snapshot);
      if (!existing) invalid("History cursor expired; reload history to start a new snapshot.");
      saved = existing;
      this.historySnapshots.delete(snapshot);
      this.historySnapshots.set(snapshot, saved);
      offset = cursor.offset;
    } else {
      const order = query.order ?? "structural";
      const revision = query.revision === undefined ? "" : query.revision;
      const exclude = query.exclude ?? "";
      const tips = await this.historyTips(revision, signal, exclude);
      if (!tips.some(tip => !tip.startsWith("^"))) return { commits: [], nextCursor: null };
      const exclusions = refExclusionPatterns(exclude).map(pattern => pattern.startsWith("refs/") ? pattern : `refs/heads/${pattern}`);
      const explicit = revision.split(",").map(term => term.trim()).filter(term => term && term !== "all" && !term.startsWith("!"));
      const matcher = (pattern: string) => {
        const glob = new Bun.Glob(pattern);
        return (name: string) => glob.match(name) || pattern.endsWith("/*") && name.startsWith(pattern.slice(0, -1));
      };
      const excludedRefs = exclusions.map(matcher);
      const selectedRefs = explicit.map(matcher);
      const refs = referenceNames((await this.references(signal)).filter(ref => {
        const shorthand = ref.name.replace(/^refs\/(?:heads|remotes|tags)\//, "");
        return !excludedRefs.some(matches => matches(ref.name)) || selectedRefs.some(matches => matches(ref.name) || matches(shorthand));
      }));
      let head: string | null = null;
      try { head = await this.resolve("HEAD", signal); } catch (error) {
        if (!(error instanceof RepositoryError) || error.code !== "REVISION_NOT_FOUND") throw error;
      }
      const output = await this.run(["log", "--topo-order", "-z", "--format=%H%x00%P%x00%ct", ...tips, "--"], signal, MAX_TOPOLOGY_OUTPUT);
      const ids = orderHistory({ source: parseTopology(output, refs), head }, order);
      if (ids.length > MAX_HISTORY_SNAPSHOT_COMMITS) throw new RepositoryError("OUTPUT_LIMIT", "History topology exceeded the configured commit limit.");
      snapshot = createHash("sha256").update(JSON.stringify({ tips, revision, exclude, order, head, refs: [...refs], ids })).digest("hex");
      saved = this.historySnapshots.get(snapshot) ?? { ids, refs, order };
    }
    const ids = saved.ids.slice(offset, offset + limit);
    if (!ids.length) return { commits: [], nextCursor: null };
    const output = await this.run(["log", "--no-walk=unsorted", "--stdin", "-z", `--format=${SUMMARY_FORMAT}`, "--"], signal, MAX_OUTPUT, ids.join("\n") + "\n");
    const summaries = new Map(parseSummaries(output, saved.refs).map(commit => [commit.id, commit]));
    const commits = ids.map(id => {
      const commit = summaries.get(id);
      if (!commit) throw new RepositoryError("GIT_FAILED", "Missing commit in history snapshot.");
      return commit;
    });
    if (offset + limit >= saved.ids.length) return { commits, nextCursor: null };
    this.historySnapshots.delete(snapshot);
    this.historySnapshots.set(snapshot, saved);
    let cachedCommits = [...this.historySnapshots.values()].reduce((total, entry) => total + entry.ids.length, 0);
    while (this.historySnapshots.size > MAX_HISTORY_SNAPSHOTS || cachedCommits > MAX_HISTORY_SNAPSHOT_COMMITS) {
      const oldest = this.historySnapshots.keys().next().value!;
      cachedCommits -= this.historySnapshots.get(oldest)!.ids.length;
      this.historySnapshots.delete(oldest);
    }
    return { commits, nextCursor: { snapshot, offset: offset + limit } };
  }

  private async comparison(id: string, signal?: AbortSignal, rangeStart?: string): Promise<string[]> {
    const start = rangeStart === undefined ? id : await this.resolve(rangeStart, signal);
    const parents = (await this.run(["log", "-1", "--format=%P", start, "--"], signal)).trim();
    if (!parents && start !== id) {
      const empty = await this.run(["hash-object", "-t", "tree", "--stdin"], signal, undefined, "");
      return [empty.trim(), id];
    }
    return parents ? [parents.split(" ")[0], id] : [id];
  }

  private async files(comparison: string[], signal?: AbortSignal): Promise<ChangedFile[]> {
    const args = ["diff-tree", "--root", "--no-commit-id", "-r", "-z", "--no-ext-diff", "--no-textconv", "--find-renames", "--find-copies", "--find-copies-harder", "-l1000"];
    const output = await this.run([...args, "--name-status", ...comparison, "--"], signal);
    const counts = parseNumstat(await this.run([...args, "--numstat", ...comparison, "--"], signal));
    const files = parseChangedFiles(output);
    if (files.length !== counts.size) throw new RepositoryError("GIT_FAILED", "Inconsistent Git file counts.");
    return files.map(file => {
      const count = counts.get(file.path);
      if (!count) throw new RepositoryError("GIT_FAILED", "Missing Git file counts.");
      return { ...file, ...count };
    });
  }

  async commit(revision: string, signal?: AbortSignal, rangeStart?: string): Promise<CommitDetails> {
    const id = await this.resolve(revision, signal);
    const output = await this.run(["log", "-1", "-z", `--format=${DETAILS_FORMAT}`, id, "--"], signal);
    const details = parseDetails(output, referenceNames(await this.references(signal)));
    const comparison = await this.comparison(id, signal, rangeStart);
    return { ...details, diffBase: comparison.length === 2 ? comparison[0] : null, files: await this.files(comparison, signal) };
  }

  /** Sources are restricted to exact changed-file destinations, never arbitrary tree paths. */
  async sources(revision: string, path: string, signal?: AbortSignal, rangeStart?: string): Promise<SourceResult> {
    validatePath(path);
    const id = await this.resolve(revision, signal);
    const comparison = await this.comparison(id, signal, rangeStart);
    const file = (await this.files(comparison, signal)).find(file => file.path === path);
    if (!file) invalid("Expected an exact changed-file path for this commit.");
    const base = comparison.length === 2 ? comparison[0] : null;
    const sides: { revision: string; path: string }[] = [];
    if (base && file.status !== "added") sides.push({ revision: base, path: file.previousPath ?? path });
    if (file.status !== "deleted") sides.push({ revision: id, path });
    const blobs: { revision: string; path: string; objectId: string; size: number }[] = [];
    for (const side of sides) {
      const entry = await this.run(["ls-tree", "-z", "--full-tree", side.revision, "--", side.path], signal);
      const match = /^(\d+) (\w+) ([a-f0-9]+)\t([\s\S]*)\0$/.exec(entry);
      if (!match || match[4] !== side.path || match[2] !== "blob") return { state: "unavailable" };
      const size = Number((await this.run(["cat-file", "-s", match[3]], signal)).trim());
      if (!Number.isSafeInteger(size) || size < 0) throw new RepositoryError("GIT_FAILED", "Malformed Git blob size.");
      blobs.push({ ...side, objectId: match[3], size });
    }
    if (blobs.some(blob => blob.size > MAX_DIFF)) return { state: "oversized", limitBytes: MAX_DIFF };
    const sources: SourceFile[] = [];
    for (const blob of blobs) {
      try {
        const text = await this.run(["cat-file", "blob", blob.objectId], signal, MAX_DIFF);
        if (text.includes("\0")) return { state: "binary" };
        sources.push({ revision: blob.revision, path: blob.path, text });
      } catch (error) {
        if (error instanceof RepositoryError && error.code === "OUTPUT_LIMIT") return { state: "oversized", limitBytes: MAX_DIFF };
        throw error;
      }
    }
    return {
      state: "text",
      before: base && file.status !== "added" ? sources[0] : null,
      after: file.status !== "deleted" ? sources[sources.length - 1] : null,
    };
  }

  async diff(revision: string, path?: string, signal?: AbortSignal, whitespace: WhitespaceMode = "none", rangeStart?: string): Promise<DiffResult> {
    if (path !== undefined) validatePath(path);
    const id = await this.resolve(revision, signal);
    const comparison = await this.comparison(id, signal, rangeStart);
    const whitespaceFlags = whitespace === "trailing" ? ["--ignore-space-at-eol"]
      : whitespace === "all" ? ["--ignore-all-space"]
      : whitespace === "all-and-blank-lines" ? ["--ignore-all-space", "--ignore-blank-lines"] : [];
    const file = path === undefined ? undefined : (await this.files(comparison, signal)).find(file => file.path === path);
    // A destination-only pathspec hides the rename/copy source from Git's tree diff.
    const args = file?.previousPath && comparison.length === 2
      ? ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--full-index", "--diff-algorithm=myers", ...whitespaceFlags, `${comparison[0]}:${file.previousPath}`, `${id}:${file.path}`, "--"]
      : ["diff-tree", "--no-commit-id", "-r", "-p", "--root", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--no-relative", "--full-index", "--diff-algorithm=myers", ...whitespaceFlags, ...comparison, "--", ...(path === undefined ? [] : [path])];
    try {
      const patch = await this.run(args, signal, MAX_DIFF);
      return /^Binary files .* differ$/m.test(patch) ? { state: "binary" } : { state: "text", patch };
    } catch (error) {
      if (error instanceof RepositoryError && error.code === "OUTPUT_LIMIT") return { state: "oversized", limitBytes: MAX_DIFF };
      throw error;
    }
  }
}
