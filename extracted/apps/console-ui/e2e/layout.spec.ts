import { test, expect, type Page } from "@playwright/test";

for (const [section, heading] of [
  ["verticals", "Industry Verticals"],
  ["commit", "Commit Gate Console"],
  ["builder", "Visual Governance Builder"],
  ["not-a-section", "Command Overview"]
]) {
  test(`public dashboard entry ${section} preserves read-only mode`, async ({ page }) => {
    await page.goto(`/public?section=${section}`);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page.getByText("PUBLIC DEMO", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Actions", exact: true })).toHaveCount(0);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(2);
  });
}

// Runs at both desktop (1280×800) and mobile (Pixel 5) viewports — see the
// projects in playwright.config.ts. The check is intentionally simple and
// high-signal: each surface renders and does not overflow horizontally (the most
// common responsive-layout break). Surfaces are reached via the real user flow
// from the marketing site.

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test("marketing site renders without horizontal overflow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Try the playground" }).first()).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(2);
});

test("playground (Try) renders without horizontal overflow", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Try the playground" }).first().click();
  // The app shell's back button confirms we left the marketing site.
  await expect(page.getByRole("button", { name: /AristotleOS/ })).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(2);
});

test("Command Center renders without horizontal overflow", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Launch Command Center" }).first().click();
  await expect(page.getByRole("button", { name: /AristotleOS/ })).toBeVisible();
  // Command Center's section rail proves the dashboard mounted.
  await expect(page.getByRole("button", { name: "Overview" })).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(2);
});

// Deep links must resolve to the Try view on a fresh load, not fall through to
// the marketing site. Both the hash form (#playground) and the path form (/try)
// are entry points, so each is guarded. The app shell's back button confirms we
// are inside the app; the absence of the marketing "Try the playground" CTA
// confirms we did not land on the marketing site.
for (const route of ["/#playground", "/try"]) {
  test(`deep link ${route} renders the playground, not the marketing site`, async ({ page }) => {
    await page.goto(route);
    await expect(page.getByRole("button", { name: /AristotleOS/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try the playground" })).toHaveCount(0);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(2);
  });
}
