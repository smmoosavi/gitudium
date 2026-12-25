import { expect, test } from "bun:test";
import { computeModel } from "../src/client/vscodeDiff";
import { expandDiffContext } from "../src/client/diffContext";

const lines = Array.from({ length: 60 }, (_, i) => "line " + i + "\n");
const cases = [
  ["a red flower\n", "a blue flower\n"],
  ["سلام دنیا 👋\n", "سلام جهان 🌍\n"],
  ["<Card />\n", "<Box><Card /></Box>\n"],
  ["const x = [a,b];\n", "const x = [\n  a,\n  b\n];\n"],
  ["a", "a\n"], ["one\n\n", "one"], ["\n", ""], ["", "new\n"],
  ["a\r\nb\r\n", "a\nb\n"], ["a\nb\n", "a\nnew\nb\n"],
  [lines.join(""), [...lines.slice(0, 14), "new\n", ...lines.slice(16, 39), "added\n", ...lines.slice(39)].join("")],
];

for (const [i, [before, after]] of cases.entries()) {
  test("VS Code preserves both sources through context expansion " + i, async () => {
    const sources = { before: { text: before! }, after: { text: after! } };
    const base = await computeModel({ sources });
    const full = expandDiffContext(base, sources, {}, true);
    for (const side of ["left", "right"] as const) {
      const rows = full.split.flatMap(row => "header" in row || "gap" in row || !row[side] ? [] : [row[side]!]);
      expect(rows.map(row => row.text + (row.noNewline ? "" : "\n")).join("")).toBe(side === "left" ? before : after);
      rows.forEach((row, index) => {
        expect(row.number).toBe(index + 1);
        if (row.segments) expect(row.segments.map(s => s.text).join("")).toBe(row.text);
      });
    }
  });
}

test("filtered edits retain Git coordinates and omitted whitespace changes", async () => {
  const sources = { before: { text: "a b\nold text\n" }, after: { text: "ab\nnew text\n" } };
  const base = await computeModel({ sources, filteredPatch: "@@ -2 +2 @@\n-old text\n+new text\n" });
  expect(base.unified.filter(l => l.prefix).map(l => l.segments?.filter(s => s.changed).map(s => s.text))).toEqual([["old"], ["new"]]);
  expect(expandDiffContext(base, sources, {}, true, true).split[0]).toMatchObject({ left: { text: "a b" }, right: { text: "ab" } });
});
