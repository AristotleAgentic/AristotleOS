import { test, expect } from "@playwright/test";

const attempt = {
  operation_id: "change-42", attempt_id: "attempt-1", state: "EFFECT_UNKNOWN", consumed: true,
  subject: "agent:operator", ward_id: "infrastructure", target: "https://service.example/changes",
  warrant_id: "warrant-1", authority_envelope_id: "envelope-1", canonical_action_hash: "a".repeat(64),
  state_fingerprint: "b".repeat(64), admission_record_hash: "c".repeat(64),
  started_at: "2026-12-04T12:00:00Z", updated_at: "2026-12-04T12:00:01Z"
};

test("uncertain outcome review reconciles evidence without redispatch", async ({ page }) => {
  let reconciled = false; let mutations = 0;
  await page.route("**/v1/execution-control/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      mutations++;
      expect(path).toBe("/v1/execution-control/effects/reconcile");
      expect(route.request().postDataJSON().observation.attempt_id).toBe(attempt.attempt_id);
      reconciled = true;
      return route.fulfill({ json: { attempt: { ...attempt, state: "CONFIRMED_EFFECT" } } });
    }
    if (path.endsWith("/effects")) return route.fulfill({ json: {
      items: [{ ...attempt, state: reconciled ? "CONFIRMED_EFFECT" : "EFFECT_UNKNOWN" }],
      reconciliation_enabled: true, allowed_methods: ["authoritative-status"]
    } });
    return route.fulfill({ status: 503, json: { error: "fixture_unavailable" } });
  });
  await page.goto("/console");
  await page.getByRole("button", { name: "Action outcomes", exact: true }).click();
  await page.getByRole("button", { name: /change-42/ }).click();
  await expect(page.getByText(/Do not retry. Obtain signed/)).toBeVisible();
  await expect(page.getByText("warrant-1", { exact: true })).toBeVisible();
  await page.locator(".ac-main").evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: `test-results/outcomes-uncertain-${test.info().project.name}.png`, fullPage: true });
  await page.getByLabel("Signed observer evidence (JSON)").fill(JSON.stringify({ attempt_id: attempt.attempt_id }));
  await page.getByRole("button", { name: "Validate and reconcile observation" }).click();
  await expect(page.getByText("Signed observation accepted. No action was dispatched.")).toBeVisible();
  await expect(page.getByText("No unresolved attempts recorded.")).toBeVisible();
  await page.getByLabel("Outcome filter").selectOption("all");
  await expect(page.getByRole("button", { name: /change-42.*Effect confirmed/ })).toBeVisible();
  expect(mutations).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: `test-results/outcomes-${test.info().project.name}.png`, fullPage: true });
});

test("unavailable outcomes are never replaced with sample results", async ({ page }) => {
  await page.route("**/v1/execution-control/**", route => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
  await page.goto("/console");
  await page.getByRole("button", { name: "Action outcomes", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Live outcomes unavailable");
  await expect(page.getByText("No unresolved attempts recorded.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export evidence" })).toBeDisabled();
});

test("public demo exposes no live outcome actions", async ({ page }) => {
  let calls = 0;
  await page.route("**/v1/execution-control/effects**", route => { calls++; return route.abort(); });
  await page.goto("/public");
  await page.getByRole("button", { name: "Action outcomes", exact: true }).click();
  await expect(page.getByText(/Live action outcomes are unavailable in the public demo/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Export evidence" })).toHaveCount(0);
  expect(calls).toBe(0);
});

test("provider readback reconciles without a dispatch request", async ({ page }) => {
  let confirmed = false; let reads = 0;
  await page.route("**/v1/execution-control/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      expect(path).toBe("/v1/execution-control/effects/observe");
      expect(route.request().postDataJSON()).toEqual({ attempt_id: attempt.attempt_id });
      reads++; confirmed = true;
      return route.fulfill({ json: { attempt: { ...attempt, state: "CONFIRMED_EFFECT" } } });
    }
    if (path.endsWith("/effects")) return route.fulfill({ json: {
      items: [{ ...attempt, state: confirmed ? "CONFIRMED_EFFECT" : "EFFECT_UNKNOWN" }],
      reconciliation_enabled: true, allowed_methods: ["github-issue-readback"],
      integrations: [{ id: "github-issues", label: "GitHub issues: AristotleAgentic/AristotleOS", available: true }],
      observable_attempt_ids: [attempt.attempt_id]
    } });
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto("/console");
  await page.getByRole("button", { name: "Action outcomes", exact: true }).click();
  await expect(page.getByText("GitHub issues: AristotleAgentic/AristotleOS: Connected")).toBeVisible();
  await page.getByRole("button", { name: /change-42/ }).click();
  await page.getByRole("button", { name: "Check provider outcome" }).click();
  await expect(page.getByText("Provider evidence verified and recorded. No action was dispatched.")).toBeVisible();
  await expect(page.getByText("No unresolved attempts recorded.")).toBeVisible();
  expect(reads).toBe(1);
});
