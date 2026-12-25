import { createDiffComputer } from "@vscode/diff";
import { splitPatch } from "./diff";
import type { ContextSources } from "./diffContext";
import { modelFromRows, type DiffLine, type DiffRow, type DiffSegment } from "./diffModel";

const computer = createDiffComputer();
type Row = { left?: DiffLine; right?: DiffLine };

// The library returns offset edits. Shared newlines anchor the two columns.
// Between anchors, keep lines in source order without a second matching pass.
async function compare(before: string, after: string, oldStart = 1, newStart = 1): Promise<Row[]> {
  const { edits, hitTimeout } = (await computer).computeDiff(before, after, { maxComputationTimeMs: 500 });
  if (hitTimeout || edits.apply(before) !== after) throw new Error("Incomplete comparison");

  const rows: Row[] = [];
  function side(number: number, kind: "addition" | "deletion") {
    const lines: DiffLine[] = [];
    let segments: DiffSegment[] = [];
    function finish(noNewline = false) {
      lines.push({ text: segments.map(s => s.text).join(""), kind, number: number++, segments, noNewline });
      segments = [];
    }
    function append(text: string, changed: boolean) {
      for (const [i, part] of text.split("\n").entries()) {
        if (i) finish();
        if (part) segments.push({ text: part, changed });
      }
    }
    return { lines, append, pending: () => segments.length > 0, finish };
  }
  const left = side(oldStart, "deletion");
  const right = side(newStart, "addition");
  function flush() {
    for (let i = 0; i < Math.max(left.lines.length, right.lines.length); i++) {
      const a = left.lines[i], b = right.lines[i];
      if (a && b && a.text === b.text && a.noNewline === b.noNewline) {
        a.kind = b.kind = "context";
        a.segments = b.segments = undefined;
      }
      rows.push({ left: a, right: b });
    }
    left.lines.length = right.lines.length = 0;
  }
  function shared(text: string) {
    for (const chunk of text.split(/(?<=\n)/)) {
      left.append(chunk, false);
      right.append(chunk, false);
      if (chunk.endsWith("\n")) flush();
    }
  }
  let cursor = 0;
  for (const { range, newText } of edits.replacements) {
    shared(before.slice(cursor, range.start));
    left.append(before.slice(range.start, range.endExclusive), true);
    right.append(newText, true);
    if (!left.pending() && !right.pending()) flush();
    cursor = range.endExclusive;
  }
  shared(before.slice(cursor));
  if (left.pending()) left.finish(true);
  if (right.pending()) right.finish(true);
  flush();
  return rows;
}

// Keep three lines of surrounding context. Header coordinates let the existing
// context controls reveal the omitted lines from the original source buffers.
function hunks(rows: Row[]): DiffRow[] {
  const result: DiffRow[] = [];
  let start = 0;
  let end = 0;
  function emit() {
    if (start === end) return;
    const block = rows.slice(start, end);
    const range = (side: "left" | "right") => {
      const lines = block.flatMap(row => row[side] ? [row[side]] : []);
      return lines.length ? `${lines[0]!.number},${lines.length}` : "0,0";
    };
    result.push({ header: `@@ -${range("left")} +${range("right")} @@` });
    for (const row of block) result.push(row);
  }
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]!.left?.kind === "context") continue;
    if (i - 3 > end) {
      emit();
      start = i - 3;
    }
    end = Math.min(rows.length, i + 4);
  }
  emit();
  return result;
}

// Git's -w semantics include interior whitespace. Restrict VS Code to the
// remaining change blocks so hidden whitespace edits cannot reappear.
async function filteredRows(patch: string) {
  const result: DiffRow[] = [];
  const left: DiffLine[] = [], right: DiffLine[] = [];
  const text = (lines: DiffLine[]) => lines.map(line => line.text + (line.noNewline ? "" : "\n")).join("");
  async function flush() {
    if (!left.length && !right.length) return;
    const rows = await compare(text(left), text(right), left[0]?.number, right[0]?.number);
    for (const row of rows) result.push(row);
    left.length = right.length = 0;
  }
  for (const row of splitPatch(patch)) {
    if ("header" in row || "gap" in row || row.left?.kind === "context") {
      await flush();
      if ("header" in row && !row.header.startsWith("@@")) row.metadata = true;
      result.push(row);
    } else {
      if (row.left) left.push(row.left);
      if (row.right) right.push(row.right);
    }
  }
  await flush();
  return result;
}

export type DiffRequest = { sources: ContextSources; filteredPatch?: string };

export async function computeModel({ sources, filteredPatch }: DiffRequest) {
  const rows = filteredPatch !== undefined ? await filteredRows(filteredPatch)
    : hunks(await compare(sources.before?.text ?? "", sources.after?.text ?? ""));
  return modelFromRows(rows);
}
