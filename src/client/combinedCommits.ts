import type { ChangedFile, CommitDetails } from "../repository/types";

export interface FileComparison {
  revision: string;
  rangeStart?: string;
}

// History is newest first. Follow selected renames forward, without consuming
// the source of a copy. A skipped commit can contribute edits inside a span.
export async function combinedCommits(ids: string[], read: (input: FileComparison) => Promise<CommitDetails>) {
  const spans = new Map<string, { first: string; last: string; file: ChangedFile; original: string }>();
  let latest!: CommitDetails;
  for (const revision of [...ids].reverse()) {
    latest = await read({ revision });
    for (const file of latest.files) {
      const from = file.status === "renamed" ? file.previousPath! : file.path;
      const prior = spans.get(from);
      if (from !== file.path) spans.delete(from);
      spans.set(file.path, { first: prior?.first ?? revision, last: revision, file, original: prior?.original ?? from });
    }
  }

  const ranges = new Map<string, Map<string, ChangedFile>>();
  const comparisons = new Map<string, FileComparison>();
  const files: ChangedFile[] = [];
  for (const { first, last, file, original } of spans.values()) {
    const input: FileComparison = { revision: last };
    let change = file;
    if (first !== last) {
      input.rangeStart = first;
      const key = first + ":" + last;
      let changes = ranges.get(key);
      if (!changes) {
        changes = new Map((await read(input)).files.map(item => [item.path, item]));
        ranges.set(key, changes);
      }
      const net = changes.get(file.status === "deleted" ? original : file.path);
      if (!net) continue; // The selected changes cancelled out.
      change = net;
    }
    comparisons.set(change.path, input);
    files.push(change);
  }
  return { ...latest, files, comparisons };
}
