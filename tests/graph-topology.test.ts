import { checkTopology } from "./helpers/graph";
import {orderHistory} from "../src/repository/historyOrder";
import { expect, test } from "bun:test";
import type { CommitGraph } from "../src/client/graph";
import type { CommitSummary } from "../src/repository/types";

const commit = (id: string, parents: string[] = []): CommitSummary => ({
  id, parents, references: [], shortId: id, subject: id, author: { name: "Test", email: "", date: "" },
});

test("relationship paths avoid unrelated dots in the reported history and partial pages", () => {
  const commits = [commit("46324b3", ["83dbdee"]), commit("83dbdee", ["cfc68e0"]),
    commit("cfc68e0", ["e02d6f0"]), commit("5ce8a37", ["e02d6f0"]),
    commit("e02d6f0", ["e2a8b1f"]), commit("e2a8b1f")];
  commits[3]!.references = ["HEAD"];
  for (let length = 1; length <= commits.length; length++) checkTopology(commits.slice(0, length));
});

test("deterministic fork histories preserve topology in alternate topological orders", () => {
  for (let size = 1; size <= 12; size++) {
    const left = Array.from({ length: size }, (_, index) => commit(`l${index}`, [index + 1 < size ? `l${index + 1}` : "root"]));
    const right = Array.from({ length: size }, (_, index) => commit(`r${index}`, [index + 1 < size ? `r${index + 1}` : "root"]));
    for (const branches of [[left, right], [right, left]]) {
      const commits = branches[0]!.flatMap((node, index) => [node, branches[1]![index]!]);
      commits.push(commit("root"), commit("disconnected"));
      for (let length = 1; length <= commits.length; length++) checkTopology(commits.slice(0, length));
    }
  }
});


test("merge routes skip unrelated nodes on both the target and source spines", () => {
  for (const commits of [
    [commit("merge", ["a", "root"]), commit("a", ["root"]), commit("root")],
    [commit("merge", ["a", "b", "root"]), commit("b", ["root"]), commit("a", ["root"]), commit("root")],
    [commit("merge", ["a", "b"]), commit("b1", ["b"]), commit("a", ["ar"]), commit("b"), commit("ar")],
  ]) {
    for (let length = 1; length <= commits.length; length++) checkTopology(commits.slice(0, length));
  }
});

test("small seeded DAGs preserve every merge relationship across pages and orders", () => {
  let seed = 1729;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 8;
  };
  for (let sample = 0; sample < 80; sample++) {
    const commits = Array.from({ length: 9 }, (_, index) => {
      const parents = Array.from({ length: 8 - index }, (_, offset) => index + offset + 1)
        .filter(() => random() % 4 === 0).slice(0, 3).map(parent => String(parent));
      return commit(String(index), parents);
    });
    commits[random() % commits.length]!.references = ["refs/heads/main"];
    let previous: CommitGraph | undefined;
    for (let length = 1; length <= commits.length; length++) previous = checkTopology(commits.slice(0, length), previous);
    const remaining = [...commits];
    const reordered: CommitSummary[] = [];
    while (remaining.length) {
      const ready = remaining.filter(node => !remaining.some(other => other.parents.includes(node.id)));
      const next = ready[random() % ready.length]!;
      reordered.push(next);
      remaining.splice(remaining.indexOf(next), 1);
    }
    checkTopology(reordered);
  }
});

test("overlapping VyOS merges preserve every parent and the first-parent spine as pages load", () => {
  // vyos/vyos-build at 3ba8b0ca, in Git topo order. Several PRs share
  // cedaea6e as their base, while others extend beyond this sample.
  const node = (id: string, committerTimestamp: number, ...parents: string[]) => ({
    ...commit(id, parents), committerTimestamp,
  });
  const source = [
    node("3ba8b0ca", 1798016980, "a8e2a83f", "f09cac31"),
    node("f09cac31", 1797795778, "cedaea6e"),
    node("a8e2a83f", 1797939208, "d2a17bbe", "cdf370ae"),
    node("cdf370ae", 1797938847, "d2a17bbe"),
    node("d2a17bbe", 1797938261, "15357122", "4ab05058"),
    node("4ab05058", 1797782265, "2c42426c"),
    node("15357122", 1797931793, "92fd6f15", "7af724f1"),
    node("7af724f1", 1797885286, "cedaea6e"),
    node("92fd6f15", 1797843011, "f26d5c7b", "8762d6dc"),
    node("8762d6dc", 1797833250, "cedaea6e"),
    node("f26d5c7b", 1797796595, "a84153aa", "52dcf337"),
    node("52dcf337", 1797257926, "$(git -C /tmp/gitudium-vyos-* log -1 --format=%p 52dcf337)"),
    node("a84153aa", 1797796147, "cedaea6e", "1828e14a"),
    node("1828e14a", 1797665240, "bf73ac88"),
    node("cedaea6e", 1797785954, "2c42426c", "0ac0f51b"),
    node("0ac0f51b", 1797785316, "2c42426c"),
    node("2c42426c", 1797701216, "bf73ac88", "eb2fa908"),
  ];
  const head = source[0]!.id;
  const byId = new Map(source.map(node => [node.id, node]));
  for (const mode of ["structural", "recent"] as const) {
    const commits = orderHistory({ source, head }, mode).map(id => byId.get(id)!);
    let previous: CommitGraph | undefined;
    for (let length = 1; length <= commits.length; length++) {
      previous = checkTopology(commits.slice(0, length), previous, head);
      for (const row of previous.rows) {
        if (byId.get(row.id)!.parents.length === 2) expect(row.lane).toBe(0);
      }
    }
  }
});
