import { test as base, expect, type Page } from "@playwright/test";
import type { CommitDetails, CommitSummary, HistoryPage, RepositoryMetadata, Reference, LocalChanges } from "../src/repository/types";
import { orderHistory } from "../src/repository/historyOrder";

export const id = (index: number) => (index + 1).toString(16).padStart(40, "0");
const author = { name: "Fixture Author", email: "fixture@example.test", date: "2026-01-01T12:00:00Z" };
export const summary = (index: number): CommitSummary => ({
  id: id(index), shortId: id(index).slice(-7), parents: [id(index + 1)],
  subject: `Fixture commit ${index}`, author, references: index === 0 ? ["refs/heads/main"] : [],
});
const details = (revision: string): CommitDetails => ({
  ...summary(parseInt(revision, 16) - 1), committer: author, message: `Details for ${revision}`,
  diffBase: id(parseInt(revision, 16)),
  files: ["a.txt", "b.txt"].map(path => ({ path, previousPath: null, status: "modified", additions: 80, deletions: 0 })),
});

export class RepositoryFixture {
  localChanges: LocalChanges = { available: true, head: id(0), version: "initial", files: [] };
  historyCommits: CommitSummary[] | null = null;
  historyTimestamps: Map<string, number> | null = null;
  private historySnapshots = new Map<string, CommitSummary[]>();
  historyPages: HistoryPage[] | null = null;
  head: string | null | undefined;
  localText = "working fixture";
  textSources = false;
  filesByRevision = new Map<string, CommitDetails["files"]>();
  files: CommitDetails["files"] | null = null;
  failPagination = false;
  paginationAttempts = 0;
  refreshed = false;
  requests: { method: string; input: Record<string, unknown> | undefined }[] = [];

  async mount(page: Page) {
    // A controlled streaming response exercises the real SSE parser without reconnect timers or a repository watcher.
    await page.addInitScript(() => {
      const original = window.fetch.bind(window);
      let controller: ReadableStreamDefaultController<Uint8Array>;
      Object.assign(window, { emitInvalidation: () => controller.enqueue(new TextEncoder().encode("event: invalidation\ndata: {}\n\n")) });
      const fixtureFetch = (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== "/api/events") return original(input, init);
        const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
        return Promise.resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
      };
      Object.assign(window, { fetch: fixtureFetch });
    });
    await page.route("**/api/trpc/**", async route => {
      const url = new URL(route.request().url());
      const methods = url.pathname.split("/").at(-1)!.split(",");
      const batch = url.searchParams.get("batch") === "1";
      const inputs = JSON.parse(url.searchParams.get("input") ?? "null");
      const responses = methods.map((method, index) => {
        const input = (batch ? inputs?.[index] : inputs) as Record<string, unknown> | undefined;
        this.requests.push({ method, input });
        if (method === "history" && input?.cursor) {
          this.paginationAttempts++;
          if (this.failPagination && this.paginationAttempts === 1) return { error: {
            message: "Fixture pagination failed", code: -32603,
            data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500, path: method },
          } };
        }
        return { result: { data: this.response(method, input) } };
      });
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(batch ? responses : responses[0]) });
    });
    await page.goto(`/#token=${"a".repeat(64)}`);
    await expect(page.locator('[data-commit-index="0"]')).toBeVisible();
    await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  }

  private response(method: string, input: Record<string, unknown> | undefined): unknown {
    switch (method) {
      case "localChanges": return this.localChanges;
      case "localDiff": return { state: "text", patch: `--- a/${input!.path}\n+++ b/${input!.path}\n@@ -1 +1 @@\n-${input!.scope === "unstaged" ? "staged fixture" : "head fixture"}\n+${input!.scope === "staged" ? "staged fixture" : this.localText}\n` };
      case "localSources": return { state: "text", before: { revision: "before", path: input!.path, text: `${input!.scope === "unstaged" ? "staged fixture" : "head fixture"}\n` }, after: { revision: this.localChanges.version, path: input!.path, text: `${input!.scope === "staged" ? "staged fixture" : this.localText}\n` } };
      case "metadata": return {
        root: "/fixtures/workspace", gitDirectory: "/fixtures/workspace/.git", commonDirectory: "/fixtures/workspace/.git",
        bare: false, head: this.head === undefined ? id(this.refreshed ? 300 : 0) : this.head, branch: "main", objectFormat: "sha1",
        capabilities: { history: true, firstParentDiffs: true },
      } satisfies RepositoryMetadata;
      case "references": return ["main", "feature"].map(name => ({
        name: `refs/heads/${name}`, kind: "branch", objectId: id(name === "main" ? (this.refreshed ? 300 : 0) : 200),
        commitId: id(name === "main" ? (this.refreshed ? 300 : 0) : 200), symbolicTarget: null,
      } satisfies Reference));
      case "history": {
        if (this.historyTimestamps && this.historyCommits) {
          const cursor = input?.cursor as { snapshot: string; offset: number } | undefined;
          const snapshot = cursor?.snapshot ?? `fixture-${input?.order ?? "structural"}`;
          if (!cursor) {
            const source = this.historyCommits.map(commit => ({ ...commit, committerTimestamp: this.historyTimestamps!.get(commit.id) ?? 0 }));
            const byId = new Map(this.historyCommits.map(commit => [commit.id, commit]));
            this.historySnapshots.set(snapshot, orderHistory({ source, head: this.head ?? id(0) }, input?.order === "recent" ? "recent" : "structural").map(id => byId.get(id)!));
          }
          const commits = this.historySnapshots.get(snapshot)!;
          const offset = cursor?.offset ?? 0;
          const end = offset + 120;
          return { commits: commits.slice(offset, end), nextCursor: end < commits.length ? { snapshot, offset: end } : null } satisfies HistoryPage;
        }
        if (this.historyPages) {
          const offset = (input?.cursor as { offset: number } | undefined)?.offset ?? 0;
          let start = 0;
          for (const page of this.historyPages) {
            if (start === offset) return page;
            start += page.commits.length;
          }
          throw new Error(`Unknown fixture history offset: ${offset}`);
        }
        if (this.historyCommits) return { commits: this.historyCommits, nextCursor: null } satisfies HistoryPage;
        if (input?.revision === "refs/heads/feature") return { commits: [summary(200), summary(201)], nextCursor: null } satisfies HistoryPage;
        if (input?.cursor) return { commits: Array.from({ length: 20 }, (_, i) => summary(i + 120)), nextCursor: null } satisfies HistoryPage;
        const commits = Array.from({ length: 120 }, (_, i) => summary(i));
        if (this.refreshed) {
          commits[0]!.references = [];
          commits.unshift({ ...summary(300), parents: [id(0)], references: ["refs/heads/main"] });
        }
        return { commits, nextCursor: { snapshot: "fixture-snapshot", offset: 120 } } satisfies HistoryPage;
      }
      case "commit": {
        const commit = details(input!.revision as string);
        return { ...commit, files: this.filesByRevision.get(input!.rangeStart ? input!.rangeStart + ":" + commit.id : commit.id) ?? this.files ?? commit.files };
      }
      case "diff": return { state: "text", patch: `diff --git a/${input!.path} b/${input!.path}\n--- a/${input!.path}\n+++ b/${input!.path}\n@@ -1,1 +1,81 @@\n context\n${Array.from({ length: 80 }, (_, i) => `+${input!.path} fixture line ${i}`).join("\n")}\n` };
      case "sources": return this.textSources ? { state: "text", before: null, after: {
        revision: input!.revision, path: input!.path,
        text: `context\n${Array.from({ length: 80 }, (_, i) => `${input!.path} fixture line ${i}`).join("\n")}\n`,
      } } : { state: "unavailable" };
      default: throw new Error(`Unexpected fixture method: ${method}`);
    }
  }

  async invalidate(page: Page) {
    this.refreshed = true;
    await page.evaluate(() => (window as unknown as { emitInvalidation: () => void }).emitInvalidation());
  }
}

export const test = base.extend<{ repository: RepositoryFixture }>({
  repository: async ({ page }, use) => {
    const repository = new RepositoryFixture();
    await repository.mount(page);
    await use(repository);
  },
});
export { expect };
