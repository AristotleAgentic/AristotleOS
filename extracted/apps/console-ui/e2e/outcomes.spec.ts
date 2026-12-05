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

for (const lostReply of [false, true]) test(`GitHub form workflow with lost reply=${lostReply}`, async ({ page }) => {
  const items: any[] = []; const submissions: any[] = []; let reads = 0;
  await page.route("**/v1/execution-control/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/proxy")) {
      const input = route.request().postDataJSON(); submissions.push(input);
      expect(input.integration_id).toBe("github-issues");
      expect(input).not.toHaveProperty("target"); expect(input).not.toHaveProperty("ward");
      const item = { ...attempt, attempt_id: `attempt-${submissions.length}`, operation_id: `github:AristotleAgentic/AristotleOS:${input.operation}:${input.operation_id}` };
      items.push(item);
      if (lostReply && input.operation === "create") return route.abort();
      return route.fulfill({ json: { effect_attempt: item, effect_state: "EFFECT_UNKNOWN", response: { status: 201, body: JSON.stringify({ number: 42 }) } } });
    }
    if (path.endsWith("/observe")) {
      reads++; const item = items.find(a => a.attempt_id === route.request().postDataJSON().attempt_id);
      item.state = "CONFIRMED_EFFECT";
      return route.fulfill({ json: { attempt: item } });
    }
    if (path.endsWith("/effects")) return route.fulfill({ json: { items, reconciliation_enabled: true,
      allowed_methods: ["github-issue-readback"], observable_attempt_ids: items.map(a => a.attempt_id),
      integrations: [{ id: "github-issues", label: "GitHub issues: AristotleAgentic/AristotleOS", available: true }] } });
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto("/console");
  await page.getByRole("button", { name: "Action outcomes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create GitHub issue" })).toBeDisabled();
  await page.getByLabel("Issue title", { exact: true }).fill("[TEST] Operator form");
  await page.getByLabel("Issue body", { exact: true }).fill("Temporary verification");
  await page.getByRole("button", { name: "Create GitHub issue" }).click();
  await expect(page.getByRole("button", { name: "Start another action" })).toBeDisabled();
  expect(submissions).toHaveLength(1);
  expect(submissions[0].title).toBe("[TEST] Operator form");
  expect(submissions[0].body).toBe("Temporary verification");
  if (lostReply) {
    await expect(page.getByText(/Submission response was lost/)).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Action outcomes", exact: true }).click();
    await expect(page.getByText(new RegExp(submissions[0].operation_id)).first()).toBeVisible();
    expect(submissions).toHaveLength(1);
  } else await expect(page.getByRole("link", { name: "Open GitHub issue #42" })).toHaveAttribute("href", "https://github.com/AristotleAgentic/AristotleOS/issues/42");
  await page.getByRole("button", { name: "Review submitted attempt" }).click();
  await page.getByRole("button", { name: "Check provider outcome" }).click();
  await expect(page.getByText("Outcome evidence is settled. You can start another action.")).toBeVisible();
  await page.getByRole("button", { name: "Start another action" }).click();
  await page.getByLabel("Issue action", { exact: true }).selectOption("close");
  await page.getByLabel("Issue number", { exact: true }).fill("0");
  await expect(page.getByRole("button", { name: "Close GitHub issue" })).toBeDisabled();
  await page.getByLabel("Issue number", { exact: true }).fill("42");
  await page.getByRole("button", { name: "Close GitHub issue" }).click();
  await page.getByRole("button", { name: "Check provider outcome" }).click();
  await expect(page.getByText("Outcome evidence is settled. You can start another action.")).toBeVisible();
  expect(submissions).toHaveLength(2); expect(reads).toBe(2);
  expect(submissions[1].issue_number).toBe(42); expect(submissions[1].operation).toBe("close");
  expect(submissions[1].operation_id).not.toBe(submissions[0].operation_id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(2);
});

test("GitHub forms disable unavailable integration and display governed refusal", async ({ page }) => {
  let available = false; let sends = 0;
  await page.route("**/v1/execution-control/**", route => {
    if (route.request().url().endsWith("/proxy")) {
      sends++;
      return route.fulfill({ status: 409, json: { decision: "REFUSE", dispatch_status: "NOT_ATTEMPTED", reason_codes: ["KILL_SWITCH_ENGAGED"] } });
    }
    return route.fulfill({ json: { items: [], reconciliation_enabled: true, allowed_methods: [],
      integrations: [{ id: "github-issues", label: "GitHub issues: AristotleAgentic/AristotleOS", available }] } });
  });
  await page.goto("/console");
  await page.getByRole("button", { name: "Action outcomes", exact: true }).click();
  await expect(page.getByLabel("Issue title", { exact: true })).toBeDisabled();
  available = true; await page.getByRole("button", { name: "Refresh outcomes", exact: true }).click();
  await page.getByLabel("Issue title", { exact: true }).fill("[TEST] refusal");
  await page.getByRole("button", { name: "Create GitHub issue" }).click();
  await expect(page.getByText("Action was not dispatched: KILL_SWITCH_ENGAGED.")).toBeVisible();
  expect(sends).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem("aristotle.github-issue-submission.v1"))).toBeNull();
});
