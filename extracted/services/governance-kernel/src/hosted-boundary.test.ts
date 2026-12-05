import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startHostedBoundary, type HostedBoundaryConfig } from "./hosted-boundary.js";
import { createEphemeralDevSigner } from "@aristotle/execution-control-runtime";

async function freePort() {
  const server = createServer();
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(r => server.close(() => r()));
  return port;
}

test("hosted boundary persists uncertain effects and respects the kernel halt", async () => {
  const observer = createEphemeralDevSigner();
  const config: HostedBoundaryConfig = {
    port: await freePort(), dataDir: mkdtempSync(path.join(tmpdir(), "hosted-effects-")),
    operatorToken: "test-operator-token-".repeat(3),
    privateKeyPem: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    verificationReceiver: { port: await freePort(), token: "test-receiver-token-".repeat(3) },
    observerPolicy: { trustedObservers: { [observer.key_id]: observer.public_key_pem }, allowedMethods: ["receipt"] },
    ward: { ward_id: "release", name: "Release check", sovereignty_context: "verification", authority_domain: "http", policy_version: "1", permitted_subjects: ["agent:release"] },
    envelope: { envelope_id: "release-envelope", ward_id: "release", subject: "agent:release", allowed_actions: ["http.post", "http.get"], denied_actions: [], constraints: {}, expires_at: new Date(Date.now() + 3600000).toISOString(), issuer: "release-operator" }
  };
  const target = `http://127.0.0.1:${config.verificationReceiver!.port}/deployment-receipt`;
  config.envelope.constraints.allowed_targets = [target];
  let halted = false;
  let hosted = await startHostedBoundary(JSON.stringify(config), () => halted);
  const base = `http://127.0.0.1:${config.port}/v1/execution-control`;
  const call = async (route: string, body?: unknown) => {
    const response = await fetch(`${base}/${route}`, { method: body ? "POST" : "GET", headers: { connection: "close", authorization: `Bearer ${config.operatorToken}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return response.json();
  };
  const action = { action_id: "first", ward_id: "release", subject: "agent:release", action_type: "http.post", target, requested_at: new Date().toISOString(), params: { operation_id: "operation-1", headers: { "x-operation-id": "operation-1" }, body: {} } };
  try {
    assert.equal((await fetch(`${base}/effects`)).status, 401);
    const outside = await call("proxy", { action: { ...action, target: "https://example.com" } });
    assert.equal(outside.decision, "REFUSE");
    halted = true;
    const denied = await call("proxy", { action, killSwitchEngaged: false });
    assert.equal(denied.decision, "REFUSE"); assert.ok(denied.reason_codes.includes("KILL_SWITCH_ENGAGED"));
    halted = false;
    const result = await call("proxy", { action });
    assert.equal(result.effect_state, "EFFECT_UNKNOWN");
    const issuedKey = result.warrant.signing_key_id;
    const read = await call("proxy", { action: { ...action, action_id: "read", action_type: "http.get", params: { operation_id: "read-1", headers: { "x-operation-id": "operation-1" } } } });
    assert.equal(JSON.parse(read.response.body).dispatch_count, 1);
    await hosted!.close();
    hosted = await startHostedBoundary(JSON.stringify(config), () => halted);
    assert.equal((await call("effects")).items.length, 2);
    const duplicate = await call("proxy", { action: { ...action, action_id: "new-attempt" } });
    assert.equal(duplicate.dispatch_status, "NOT_ATTEMPTED");
    assert.equal(duplicate.warrant.signing_key_id, issuedKey);
  } finally { await hosted!.close(); }
});

test("hosted boundary remains disabled without explicit configuration", async () => {
  assert.equal(await startHostedBoundary(undefined, () => false), undefined);
  await assert.rejects(startHostedBoundary(JSON.stringify({}), () => false));
});
