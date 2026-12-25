import { test, expect, type Page } from "@playwright/test";
import { RepositoryFixture, id, summary } from "./fixtures";

async function openPatch(page: Page, path: string, before: string, after: string, patch: string) {
  const repository = new RepositoryFixture();
  await repository.mount(page);
  await page.route("**/api/trpc/**", async route => {
    const url = new URL(route.request().url());
    const method = url.pathname.split("/").at(-1);
    if (!["commit", "diff", "sources"].includes(method!)) return route.fallback();
    const input = JSON.parse(url.searchParams.get("input") ?? "{}");
    const data = method === "commit" ? {
      ...summary(0), committer: summary(0).author, message: "syntax fixture", diffBase: id(1),
      files: [{ path, previousPath: null, status: "modified", additions: after.trimEnd().split("\n").length, deletions: before.trimEnd().split("\n").length }],
    } : method === "diff" ? { state: "text", patch } : {
      state: "text", before: { revision: id(1), path, text: before },
      after: { revision: input.revision, path, text: after },
    };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data } }) });
  });
  await page.locator('[data-commit-index="0"]').click();
  const content = page.locator(".diff-content");
  await expect(content).toContainText(patch.split("\n").find(line => line.startsWith("+") && !line.startsWith("+++") && line.slice(1).trim())!.slice(1).trim());
  await page.getByRole("button", { name: "Side-by-side" }).click();
  return content;
}

test("full-file edits pair an insertion and color a renamed identifier in both views", async ({ page }) => {
  const content = await openPatch(page, "file.ts", "getUserCount();\n", "start();\ngetTeamCount();\n",
    "@@ -1 +1,2 @@\n-getUserCount();\n+start();\n+getTeamCount();\n");
  await expect(content.locator("mark").filter({ hasText: "Team" })).toHaveCount(1);
  await expect(content.locator(".split-side").first().locator(".split-line").first()).toHaveClass(/placeholder/);
  await expect(content.locator(".syntax-token").first()).toBeVisible();
  await page.getByRole("button", { name: "Unified" }).click();
  await expect(content.locator("mark").filter({ hasText: "User" })).toHaveCount(1);
  await expect(content.locator("mark").filter({ hasText: "Team" })).toHaveCount(1);
});

test("plain text gets inline edits without a grammar, including when whitespace is ignored", async ({ page }) => {
  const content = await openPatch(page, "notes.txt", "a red flower\n", "a blue flower\n",
    "@@ -1 +1 @@\n-a red flower\n+a blue flower\n");
  await expect(content.locator("mark")).toHaveText(["red", "blue"]);
  await page.getByRole("button", { name: "Ignore whitespace" }).click();
  await expect(content.locator("mark")).toHaveText(["red", "blue"]);
  await expect(content.locator(".syntax-token")).toHaveCount(0);
});

test("worker failure keeps the original patch readable", async ({ page }) => {
  const failure = page.waitForEvent("requestfailed", request => request.url().includes("diff.worker.ts"));
  await page.route("**/diff.worker.ts*", route => route.abort());
  const content = await openPatch(page, "notes.txt", "old text\n", "new text\n", "@@ -1 +1 @@\n-old text\n+new text\n");
  await failure;
  await expect(content).toContainText("old text");
  await expect(content).toContainText("new text");
});

test("oversized comparisons keep the patch and disable full-file rendering", async ({ page }) => {
  const tail = "unchanged\n".repeat(20_000);
  const content = await openPatch(page, "notes.txt", "old text\n" + tail, "new text\n" + tail,
    "@@ -1 +1 @@\n-old text\n+new text\n");
  await expect(page.getByRole("button", { name: "Full file" })).toBeDisabled();
  await expect(content).toContainText("old text");
  await expect(content).toContainText("new text");
  await expect(content.locator("mark")).toHaveCount(0);
});
