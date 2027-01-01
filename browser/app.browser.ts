import { test, expect, id } from "./fixtures";

test("changed file paths use the full row above their metadata", async ({ page, repository }) => {
  const path = "web/src/pages/client-tunnel-config-page/ClientTunnelConfigPage.tsx";
  const previousPath = "web/src/pages/client-tunnel-config-page/TunnelConfigPage.tsx";
  repository.files = [{ path, previousPath, status: "renamed", additions: 20, deletions: 14 }];
  await page.locator('[data-commit-index="0"]').click();
  const button = page.locator(".files button");
  await expect(button).toContainText(path);
  await page.locator(".files-panel").evaluate(element => {
    (element as HTMLElement).style.width = "320px";
  });
  const label = await button.locator("code").boundingBox();
  const metadata = await button.locator(".file-metadata").boundingBox();
  const row = await button.boundingBox();
  expect(label).not.toBeNull();
  expect(metadata).not.toBeNull();
  expect(row).not.toBeNull();
  expect(metadata!.y).toBeGreaterThanOrEqual(label!.y + label!.height);
  expect(label!.x + label!.width).toBeGreaterThan(row!.x + row!.width - 25);
  await expect(button.locator(".file-metadata")).toHaveText("renamed+20−14");
  await expect(button).toHaveAttribute("title", `${previousPath} → ${path}`);
  expect(await button.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("keyboard selection reveals and focuses offscreen virtualized commits", async ({ page, repository }) => {
  const first = page.locator('[data-commit-index="0"]');
  const last = page.locator('[data-commit-index="119"]');
  const scroll = page.locator(".commit-scroll");
  await expect(last).toHaveCount(0);
  await expect.poll(() => page.locator(".commits button").count()).toBeLessThan(40);
  await first.click();
  await page.keyboard.press("End");
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(10000);
  await expect(first).toHaveCount(0);
  await expect.poll(() => last.evaluate(element => {
    const row = element.getBoundingClientRect();
    const viewport = element.closest(".commit-scroll")!.getBoundingClientRect();
    return row.top >= viewport.top - 1 && row.bottom <= viewport.bottom + 1;
  })).toBe(true);
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 119");
  await expect.poll(() => repository.requests.filter(request => request.method === "commit").at(-1)?.input?.revision).toBe(id(119));
  await page.keyboard.press("Home");
  await expect(page.locator(".local-changes-row")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(0);
});

test("files-to-diff navigation moves actual focus and scrolls the selected diff", async ({ page, repository }) => {
  await page.locator('[data-commit-index="0"]').click();
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 0");
  const firstFile = page.locator('.files button[title="a.txt"]');
  const secondFile = page.locator('.files button[title="b.txt"]');
  const diff = page.getByRole("region", { name: "Diff content" });
  await expect(diff).toContainText("a.txt fixture line 79");
  await page.keyboard.press("l");
  await expect(firstFile).toBeFocused();
  await page.keyboard.press("j");
  await expect(secondFile).toBeFocused();
  await expect(secondFile).toHaveAttribute("aria-pressed", "true");
  await expect(diff).toContainText("b.txt fixture line 79");
  await page.keyboard.press("l");
  await expect(diff).toBeFocused();
  await page.keyboard.press("End");
  await expect.poll(() => diff.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("h");
  await expect(secondFile).toBeFocused();
  await page.keyboard.press("l");
  await page.keyboard.press("p");
  await expect(diff).toBeFocused();
  await expect(firstFile).toHaveAttribute("aria-pressed", "true");
  await expect(diff).toContainText("a.txt fixture line 79");
  await expect.poll(() => diff.evaluate(element => element.scrollTop)).toBe(0);
  expect(repository.requests.filter(request => request.method === "diff").map(request => request.input?.path)).toContain("b.txt");
});

test("pagination failure keeps loaded rows and retry appends the next snapshot page", async ({ page, repository }) => {
  repository.failPagination = true;
  await page.locator('[data-commit-index="0"]').click();
  await page.keyboard.press("End");
  await expect(page.getByRole("alert")).toContainText("Fixture pagination failed");
  await expect(page.locator('[data-commit-index="119"]')).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".commits li").first()).toHaveAttribute("aria-setsize", "140");
  expect(repository.paginationAttempts).toBe(2);
  const cursors = repository.requests.filter(request => request.method === "history" && request.input?.cursor).map(request => request.input?.cursor);
  expect(cursors).toEqual([{ snapshot: "fixture-snapshot", offset: 120 }, { snapshot: "fixture-snapshot", offset: 120 }]);
  await page.locator('[data-commit-index="119"]').click();
  await page.keyboard.press("End");
  await expect(page.locator('[data-commit-index="139"]')).toBeFocused();
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 139");
});

test("Right returns from empty references and moves the caret when typing", async ({ page, repository }) => {
  const commit = page.locator('[data-commit-index="2"]');
  const references = page.getByRole("combobox", { name: "References" });
  await page.locator('[data-commit-index="0"]').click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Control+ArrowDown");
  await expect(commit).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(references).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('.commits [aria-pressed="true"]')).toHaveCount(2);
  await expect(commit).toBeFocused();
  await expect(references).toHaveAttribute("aria-expanded", "false");
  await references.fill("feature");
  await references.press("Home");
  await references.press("ArrowRight");
  await expect(references).toBeFocused();
  await expect(references).toHaveJSProperty("selectionStart", 1);
});

test("reference changes reset selection and history, then clearing restores all references", async ({ page, repository }) => {
  await page.locator('[data-commit-index="0"]').click();
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 0");
  const references = page.getByRole("combobox", { name: "References" });
  await references.fill("feature");
  await references.press("Enter");
  await expect(page.locator('[data-commit-index="0"] strong')).toHaveText("Fixture commit 200");
  await expect(page.locator('.commits button[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.locator(".commit-summary")).toHaveCount(0);
  await references.press("Enter");
  await references.press("Enter");
  await expect(page.locator('[data-commit-index="0"]')).toBeFocused();
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 200");
  await page.getByRole("button", { name: "Show all references" }).click();
  await expect(page.locator('[data-commit-index="0"] strong')).toHaveText("Fixture commit 0");
  await expect(page.locator(".commit-summary")).toHaveCount(0);
  expect(repository.requests.some(request => request.method === "history" && request.input?.revision === "refs/heads/feature")).toBe(true);
});

test("live invalidation refreshes history without replacing older details or stealing diff focus", async ({ page, repository }) => {
  await page.locator('[data-commit-index="0"]').click();
  await page.keyboard.press("End");
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 119");
  await expect(page.locator(".commits li").first()).toHaveAttribute("aria-setsize", "140");
  const diff = page.getByRole("region", { name: "Diff content" });
  await expect(diff).toContainText("a.txt fixture line 79");
  await page.keyboard.press("l");
  await page.keyboard.press("l");
  await expect(diff).toBeFocused();
  await page.keyboard.press("End");
  await expect.poll(() => diff.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  const scrollTop = await diff.evaluate(element => element.scrollTop);
  const detailRequests = repository.requests.filter(request => ["commit", "diff"].includes(request.method)).length;
  await repository.invalidate(page);
  await expect(page.locator(".commits li").first()).toHaveAttribute("aria-setsize", "121");
  await expect(page.locator('.commits button[aria-pressed="true"] strong')).toHaveText("Fixture commit 119");
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 119");
  await expect(diff).toBeFocused();
  expect(await diff.evaluate(element => element.scrollTop)).toBe(scrollTop);
  expect(repository.requests.filter(request => ["commit", "diff"].includes(request.method))).toHaveLength(detailRequests);
  // Return to the top through real scrolling without changing the selected older commit.
  await page.locator(".commit-scroll").evaluate(element => element.scrollTo({ top: 0 }));
  await expect(page.locator('[data-commit-index="0"] strong')).toHaveText("Fixture commit 300");
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 119");
});

test("view preferences persist across commit switches and reloads", async ({ page, repository }) => {
  await page.locator('[data-commit-index="0"]').click();
  const options = page.getByRole("button", { name: "Ignore whitespace" });
  const wrap = page.getByRole("button", { name: "Wrap diff lines", exact: true });
  await options.click();
  await wrap.click();
  await expect.poll(() => page.evaluate(() => ({
    whitespace: localStorage.getItem("gitudium.diff-whitespace.v1"),
    wrap: localStorage.getItem("gitudium.diff-wrap.v1"),
  }))).toEqual({ whitespace: "all", wrap: "true" });
  await page.locator('[data-commit-index="1"]').click();
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 1");
  await expect(options).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await page.locator('[data-commit-index="0"]').click();
  await expect(options).toHaveAttribute("aria-pressed", "true");
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await options.click();
  await expect(options).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "Diff options" })).toHaveCount(0);
});

test("log exclusion settings save, reload, and combine with the reference selector", async ({ page, repository }) => {
  const gear = page.getByRole("button", { name: "Log settings", exact: true });
  await page.locator('[data-commit-index="0"]').click();
  await gear.click();
  const input = page.getByRole("textbox", { name: "Exclude refs" });
  await expect(input).toBeFocused();
  await input.fill("refs/agents/*, foo, bar");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".commit-summary")).toHaveCount(0);
  await expect.poll(() => repository.requests.filter(request => request.method === "history").at(-1)?.input?.exclude).toBe("refs/agents/*, foo, bar");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("gitudium.ref-exclusions.v1"))).toBe("refs/agents/*, foo, bar");
  const refs = page.getByRole("combobox", { name: "References" });
  await refs.fill("refs/heads/feature");
  await refs.press("Enter");
  await expect.poll(() => repository.requests.filter(request => request.method === "history").at(-1)?.input).toMatchObject({ revision: "refs/heads/feature", exclude: "refs/agents/*, foo, bar" });
  await gear.click();
  await input.fill("--all");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await input.press("Escape");
  await expect(gear).toBeFocused();
  await page.reload();
  await gear.click();
  await expect(input).toHaveValue("refs/agents/*, foo, bar");
  await input.fill("");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("gitudium.ref-exclusions.v1"))).toBe("");
  await expect.poll(() => repository.requests.filter(request => request.method === "history").at(-1)?.input?.exclude).toBeUndefined();
});

test("Shift-click selects an inclusive range in either direction", async ({ page, repository }) => {
  const row = (index: number) => page.locator(`[data-commit-index="${index}"]`);
  await row(0).click();
  await row(2).click({ modifiers: ["Shift"] });
  await expect(page.getByText("Combined diff · 3 commits")).toBeVisible();
  await expect(page.locator('.commits [aria-pressed="true"]')).toHaveCount(3);
  for (const method of ["commit", "diff", "sources"]) {
    await expect.poll(() => repository.requests.filter(request => request.method === method).at(-1)?.input)
      .toMatchObject({ revision: id(0), rangeStart: id(2) });
  }
  await row(2).click();
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 2");
  await row(1).click({ modifiers: ["Shift"] });
  await expect(page.getByText("Combined diff · 2 commits")).toBeVisible();
});

test("Ctrl and Cmd toggle commits and compare each file over its own selected span", async ({ page, repository }) => {
  const row = (index: number) => page.locator(`[data-commit-index="${index}"]`);
  const files = (...paths: string[]) => paths.map(path => ({ path, previousPath: null, status: "modified" as const }));
  repository.filesByRevision.set(id(3), files("early", "shared"));
  repository.filesByRevision.set(id(2), files("skipped"));
  repository.filesByRevision.set(id(1), files("shared"));
  repository.filesByRevision.set(id(0), files("late"));
  repository.filesByRevision.set(id(3) + ":" + id(1), files("shared", "skipped"));
  await row(0).click();
  await row(3).click({ modifiers: ["Control"] });
  await row(1).click({ modifiers: ["Meta"] });
  await expect(page.getByText("Combined diff · 3 commits")).toBeVisible();
  await expect(page.locator('.commits [aria-pressed="true"]')).toHaveCount(3);
  await expect(page.locator(".files button")).toHaveCount(3);
  for (const [path, revision, rangeStart] of [["early", id(3)], ["shared", id(1), id(3)], ["late", id(0)]]) {
    await page.locator(`.files button[title="${path}"]`).click();
    for (const method of ["diff", "sources"]) {
      await expect.poll(() => {
        const input = repository.requests.filter(request => request.method === method).at(-1)?.input;
        return [input?.path, input?.revision, input?.rangeStart];
      }).toEqual([path, revision, rangeStart]);
    }
  }
  await row(1).click({ modifiers: ["Control"] });
  await expect(page.getByText("Combined diff · 2 commits")).toBeVisible();
  await row(3).click({ modifiers: ["Control"] });
  await expect(page.locator(".commit-summary h3")).toHaveText("Fixture commit 0");
});

test("selected renames follow the original path and cancelled additions disappear", async ({ page, repository }) => {
  const added = { path: "temporary", previousPath: null, status: "added" as const };
  const renamed = { path: "new", previousPath: "old", status: "renamed" as const };
  repository.filesByRevision.set(id(2), [added, renamed]);
  repository.filesByRevision.set(id(0), [
    { ...added, status: "deleted" },
    { path: "new", previousPath: null, status: "modified" },
  ]);
  repository.filesByRevision.set(id(2) + ":" + id(0), [renamed]);
  await page.locator('[data-commit-index="2"]').click();
  await page.locator('[data-commit-index="0"]').click({ modifiers: ["Control"] });
  await expect(page.getByText("Combined diff · 2 commits")).toBeVisible();
  await expect(page.locator(".files button")).toHaveAttribute("title", "old → new");
});

test("keyboard range, independent focus, toggling and Escape work together", async ({ page, repository }) => {
  const row = (index: number) => page.locator(`[data-commit-index="${index}"]`);
  const selected = page.locator('.commits [aria-pressed="true"]');
  await row(1).click();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(row(2)).toBeFocused();
  await expect(selected).toHaveCount(2);
  await page.keyboard.press("Shift+ArrowUp");
  await expect(selected).toHaveCount(1);
  await page.keyboard.press("Control+ArrowDown");
  await page.keyboard.press("Meta+ArrowDown");
  await expect(row(3)).toBeFocused();
  await expect(row(1)).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveCount(1);
  await page.keyboard.press("Control+Space");
  await expect(page.getByText("Combined diff · 2 commits")).toBeVisible();
  await page.keyboard.press("Meta+Space");
  await expect(row(3)).toBeFocused();
  await expect(row(3)).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+ArrowUp");
  await page.keyboard.press("Escape");
  await expect(row(2)).toBeFocused();
  await expect(row(2)).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveCount(1);
  await page.keyboard.press("Control+Space");
  await expect(selected).toHaveCount(0);
  await expect(row(2)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row(3)).toHaveAttribute("aria-pressed", "true");
});

for (const mode of ["range", "individual"]) {
  test(`returning from files preserves the ${mode} selection until plain arrow navigation`, async ({ page, repository }) => {
    const row = (index: number) => page.locator(`[data-commit-index="${index}"]`);
    const selected = page.locator('.commits [aria-pressed="true"]');
    await row(0).click();
    const move = mode === "range" ? "Shift+ArrowDown" : "Control+ArrowDown";
    await page.keyboard.press(move);
    await page.keyboard.press(move);
    if (mode === "individual") await page.keyboard.press("Control+Space");
    const count = mode === "range" ? 3 : 2;
    await expect(page.getByText(`Combined diff · ${count} commits`)).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    const file = page.locator('.files button[title="b.txt"]');
    await expect(file).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(row(2)).toBeFocused();
    await expect(selected).toHaveCount(count);
    await expect(file).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press(mode === "range" ? "ArrowUp" : "ArrowDown");
    await expect(selected).toHaveCount(1);
    await expect(row(mode === "range" ? 1 : 3)).toHaveAttribute("aria-pressed", "true");
  });
}
