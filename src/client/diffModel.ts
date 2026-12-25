import { splitPatch } from "./diff";

export type DiffSegment = { text: string; changed: boolean; color?: string };
export type DiffLine = { text: string; number?: number; kind: "context" | "addition" | "deletion"; noNewline?: boolean; segments?: DiffSegment[] };
export type DiffContextGap = { id: string; count: number };
export type DiffRow = { header: string; metadata?: boolean } | { gap: DiffContextGap } | { left?: DiffLine; right?: DiffLine };
export type UnifiedDiffLine = { text: string; noNewline?: boolean; metadata?: boolean; oldNumber?: number; newNumber?: number; prefix?: string; kind?: "addition" | "deletion" | "hunk"; segments?: DiffSegment[]; gap?: DiffContextGap };

/** Plain render data: segment text concatenates to line text; undefined segments mean whole-line fallback. */
export interface DiffModel {
  unified: UnifiedDiffLine[];
  split: DiffRow[];
}

/** The original Git patch stays readable during loading and on worker failure. */
export function buildDiffModel(patch: string): DiffModel {
  return modelFromRows(splitPatch(patch).map(row =>
    "header" in row && !row.header.startsWith("@@") ? { ...row, metadata: true } : row));
}

export function modelFromRows(rows: DiffRow[]): DiffModel {
  const unified: UnifiedDiffLine[] = [];
  const appendLine = (line: DiffLine, prefix: string, newNumber = line.number) => {
    unified.push({ text: line.text, prefix, oldNumber: prefix !== "+" ? line.number : undefined, newNumber: prefix !== "-" ? newNumber : undefined, kind: line.kind === "context" ? undefined : line.kind, segments: line.segments });
    if (line.noNewline) unified.push({ text: "\\ No newline at end of file", noNewline: true });
  };
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if ("header" in row) unified.push({ text: row.header, kind: "hunk", metadata: row.metadata });
    else if ("gap" in row) unified.push({ text: "", gap: row.gap });
    else if (row.left?.kind === "context" || row.right?.kind === "context") {
      const line = row.right ?? row.left!;
      unified.push({ text: line.text, prefix: " ", oldNumber: row.left?.number, newNumber: row.right?.number, segments: line.segments });
      if (line.noNewline) unified.push({ text: "\\ No newline at end of file", noNewline: true });
    }
    else {
      const block: typeof row[] = [row];
      while (i + 1 < rows.length) {
        const next = rows[i + 1]!;
        if ("header" in next || "gap" in next || next.left?.kind === "context" || next.right?.kind === "context") break;
        block.push(next); i++;
      }
      for (const changed of block) if (changed.left) appendLine(changed.left, "-");
      for (const changed of block) if (changed.right) appendLine(changed.right, "+");
    }
  }
  return { unified, split: rows };
}
