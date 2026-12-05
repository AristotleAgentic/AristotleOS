import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { githubIssuesIntegration, type GitHubIssuesConfig } from "./github-issues.js";
import { createEphemeralDevSigner, CredentialBroker, createExecutionControlRuntimeServer, verifyEffectEvidence, SqliteEffectStore } from "@aristotle/execution-control-runtime";

const base = "https://api.github.com/repos/AristotleAgentic/AristotleOS/issues";
const config: GitHubIssuesConfig = {
  repository: "AristotleAgentic/AristotleOS", credentialEnv: "TEST_GITHUB_TOKEN",
  ward: { ward_id: "github", name: "GitHub issues", sovereignty_context: "test", authority_domain: "github-issues", policy_version: "1", permitted_subjects: ["agent:github"] },
  envelope: { envelope_id: "github-issues", ward_id: "github", subject: "agent:github", allowed_actions: ["http.post", "http.patch"], denied_actions: [], constraints: { allowed_targets: [base] }, expires_at: "2099-01-01T00:00:00Z", issuer: "test" }
};

test("GitHub lost reply, durable readback, signed reconciliation and close use the existing boundary", async () => {
  const signer = createEphemeralDevSigner();
  const dir = mkdtempSync(path.join(tmpdir(), "github-effects-"));
  const originalFetch = globalThis.fetch;
  let issue: any; let posts = 0; let patches = 0; let inconclusive = false; let halted = false;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (!url.startsWith(base)) return originalFetch(input, init);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-secret");
    if (init?.method === "POST") {
      posts++;
      issue = { ...JSON.parse(String(init.body)), id: 123, number: 42, state: "open", url: `${base}/42`, html_url: "https://github.com/AristotleAgentic/AristotleOS/issues/42" };
      throw new Error("reply lost after GitHub accepted the issue");
    }
    if (init?.method === "PATCH") { patches++; issue.state = "closed"; issue.closed_at = new Date().toISOString(); }
    return Response.json(url.includes("?") ? (inconclusive ? [] : [issue]) : issue);
  }) as typeof fetch;
  const github = githubIssuesIntegration(config, signer, { TEST_GITHUB_TOKEN: "fixture-secret" });
  const policy = { trustedObservers: { [github.observerKeyId]: signer.public_key_pem }, allowedMethods: ["github-issue-readback"] };
  let store = new SqliteEffectStore(path.join(dir, "effects.sqlite"), signer);
  const boot = async () => {
    const server = createExecutionControlRuntimeServer({ ward: config.ward,
      // Raw proxy requests cannot acquire the integration's repository authority.
      authorityEnvelope: { ...config.envelope, allowed_actions: [], constraints: {} },
      ledgerPath: path.join(dir, "admission.jsonl"), signer, effectStore: store, effectObserverPolicy: policy,
      broker: new CredentialBroker(github.rules, { TEST_GITHUB_TOKEN: "fixture-secret" }),
      integrations: { "github-issues": github.integration }, isHalted: () => halted,
      operators: [{ token: "operator", role: "operator", subject: "operator:test" }, { token: "viewer", role: "viewer", subject: "viewer:test" }]
    }).server;
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    return server;
  };
  let server = await boot();
  const call = async (route: string, body?: unknown, token = "operator") => {
    const response = await originalFetch(`http://127.0.0.1:${(server.address() as any).port}/v1/execution-control/${route}`, {
      method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", connection: "close" }, ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, data: await response.json() };
  };
  const close = () => new Promise<void>(r => server.close(() => r()));
  const create = { integration_id: "github-issues", operation: "create", operation_id: "test-operation-123", title: "[TEST] boundary verification", body: "Temporary verification issue" };
  try {
    assert.equal((await call("proxy", create, "viewer")).status, 403);
    assert.equal((await call("proxy", { ...create, operation: "delete" })).status, 400);
    halted = true;
    assert.equal((await call("proxy", create)).data.decision, "REFUSE");
    assert.equal(posts, 0); halted = false;
    const sent = (await call("proxy", { ...create, target: "https://evil.example", action: { target: "https://evil.example" } })).data;
    assert.equal(sent.effect_state, "EFFECT_UNKNOWN"); assert.equal(posts, 1);
    assert.equal((await call("proxy", create)).data.dispatch_status, "NOT_ATTEMPTED"); assert.equal(posts, 1);
    const attemptId = sent.effect_attempt.attempt_id;
    assert.equal((await call("effects/observe", { attempt_id: attemptId }, "viewer")).status, 403);
    inconclusive = true;
    assert.equal((await call("effects/observe", { attempt_id: attemptId })).data.attempt.state, "EFFECT_UNKNOWN");
    inconclusive = false;
    await close(); store.close(); store = new SqliteEffectStore(path.join(dir, "effects.sqlite"), signer); server = await boot();
    const context = store.action(attemptId);
    assert.equal(context.params.body, undefined); assert.equal(typeof context.params.body_hash, "string");
    assert.equal((await call("effects/observe", { attempt_id: attemptId })).data.attempt.state, "CONFIRMED_EFFECT");
    assert.equal(posts, 1);
    const closed = (await call("proxy", { integration_id: "github-issues", operation: "close", operation_id: "close-operation-123", issue_number: 42 })).data;
    assert.equal(closed.effect_state, "EFFECT_UNKNOWN"); assert.equal(patches, 1);
    assert.equal((await call("effects/observe", { attempt_id: closed.effect_attempt.attempt_id })).data.attempt.state, "CONFIRMED_EFFECT");
    const inventory = (await call("effects")).data;
    assert.ok(inventory.items.every((a:any) => a.state === "CONFIRMED_EFFECT"));
    const evidence = (await call("effects/evidence")).data;
    assert.equal(verifyEffectEvidence(evidence.records, { ...policy, trustedLedgerKeys: { [signer.key_id]: signer.public_key_pem }, expectedTipHash: evidence.tip_hash }).status, "PASS");
    assert.ok(!readFileSync(path.join(dir, "admission.jsonl"), "utf8").includes("fixture-secret"));
  } finally { await close(); store.close(); globalThis.fetch = originalFetch; }
});

test("GitHub configuration and observers fail closed", async () => {
  const signer = createEphemeralDevSigner();
  assert.throws(() => githubIssuesIntegration({ ...config, repository: "owner/repo/issues" }, signer));
  assert.throws(() => githubIssuesIntegration({ ...config, envelope: { ...config.envelope, constraints: {} } }, signer));
  assert.equal(githubIssuesIntegration(config, signer, {}).integration.available(), false);
  const github = githubIssuesIntegration(config, signer, { TEST_GITHUB_TOKEN: "fixture" }, async () => Response.json({ id: 12, state: "open", pull_request: {} }));
  await assert.rejects(github.integration.prepare({ operation: "close", operation_id: "test-operation", issue_number: 5 }), /OPEN_ISSUE/);
  await assert.rejects(github.integration.prepare({ operation: "close", operation_id: "test-operation", issue_number: "5/../6" }), /NUMBER_INVALID/);
});
