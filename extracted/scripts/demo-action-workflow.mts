import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createEphemeralDevSigner, createExecutionControlRuntimeServer, effectObservationMaterial,
  sha256, verifyEffectEvidence, verifyGelRecords, type EffectObservation
} from '../shared/execution-control-runtime/src/index.js';

// Local receiver fixture only. No real credentials or external systems are used.
const dir = mkdtempSync(path.join(tmpdir(), 'aristotle-action-workflow-'));
const signer = createEphemeralDevSigner();
const observer = createEphemeralDevSigner();
const now = new Date().toISOString();
const receipts = new Map<string, string>();
let dispatches = 0;
const receiver = createServer((req, res) => {
  dispatches++;
  receipts.set('change-42', 'change-42:applied');
  // The business effect is committed, but its HTTP acknowledgment is lost.
  req.resume(); res.destroy();
});
const listen = (server: Server) => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const base = (server: Server) => `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
await listen(receiver);
const ward = { ward_id: 'demo-http', name: 'Local change workflow', sovereignty_context: 'demo', authority_domain: 'http', policy_version: '1', permitted_subjects: ['agent:demo'] };
const authorityEnvelope = { envelope_id: 'demo-envelope', ward_id: ward.ward_id, subject: 'agent:demo', allowed_actions: ['http.post'], denied_actions: [], constraints: {}, expires_at: new Date(Date.now() + 3600000).toISOString(), issuer: 'demo-root' };
const policy = { trustedObservers: { [observer.key_id]: observer.public_key_pem }, allowedMethods: ['receiver-commit-log'] };
const options = { ward, authorityEnvelope, ledgerPath: path.join(dir, 'admission.jsonl'), signer, now, apiKey: 'local-demo-only', effectObserverPolicy: policy };
let runtime = createExecutionControlRuntimeServer(options).server;
await listen(runtime);
const request = async (route: string, body?: unknown) => {
  const response = await fetch(`${base(runtime)}/v1/execution-control/${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer local-demo-only', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return response.json();
};
const action = { action_id: 'change-attempt-1', ward_id: ward.ward_id, subject: authorityEnvelope.subject, action_type: 'http.post', target: `${base(receiver)}/changes`, params: { operation_id: 'change-42', body: { change: 'fixture-only' } }, requested_at: now };
try {
  const denied = await request('proxy', { action: { ...action, action_type: 'http.delete' } });
  assert.equal(denied.decision, 'REFUSE'); assert.equal(dispatches, 0);
  console.log('PASS denied action refused before transport');
  const sent = await request('proxy', { action });
  assert.equal(sent.decision, 'ALLOW'); assert.equal(sent.effect_state, 'EFFECT_UNKNOWN'); assert.equal(dispatches, 1);
  console.log('PASS Warrant consumed; receiver committed; reply lost; outcome unknown');
  const list = await request('effects');
  assert.equal(list.items[0].state, 'EFFECT_UNKNOWN');
  writeFileSync(path.join(dir, 'uncertain-outcomes.json'), JSON.stringify(list, null, 2));
  const duplicate = await request('proxy', { action: { ...action, action_id: 'blind-retry' } });
  assert.equal(duplicate.dispatch_status, 'NOT_ATTEMPTED'); assert.equal(dispatches, 1);
  console.log('PASS fresh authorization cannot blindly repeat the operation');
  const a = sent.effect_attempt;
  assert.equal(receipts.get(a.operation_id), 'change-42:applied');
  const observation: EffectObservation = {
    version: 'aristotle.effect-observation.v1', observation_id: 'demo-observation',
    operation_id: a.operation_id, attempt_id: a.attempt_id, warrant_id: a.warrant_id,
    authority_envelope_id: a.authority_envelope_id, canonical_action_hash: a.canonical_action_hash,
    ward_id: a.ward_id, subject: a.subject, target: a.target, state_fingerprint: a.state_fingerprint,
    outcome: 'CONFIRMED_EFFECT', finality: 'settled', observed_at: now, method: 'receiver-commit-log',
    external_evidence_hash: sha256(receipts.get(a.operation_id)!), observer_key_id: observer.key_id, signature: ''
  };
  observation.signature = observer.sign(effectObservationMaterial(observation));
  const reconciled = await request('effects/reconcile', { observation });
  assert.equal(reconciled.attempt.state, 'CONFIRMED_EFFECT'); assert.equal(dispatches, 1);
  console.log('PASS signed receiver observation confirms effect without dispatch');
  await close(runtime);
  runtime = createExecutionControlRuntimeServer(options).server; await listen(runtime);
  assert.equal((await request('effects')).items[0].state, 'CONFIRMED_EFFECT');
  console.log('PASS outcome survives runtime restart');
  const evidence = await request('effects/evidence');
  const trust = { ...policy, trustedLedgerKeys: { [signer.key_id]: signer.public_key_pem }, expectedTipHash: evidence.tip_hash };
  assert.equal(verifyEffectEvidence(evidence.records, trust).status, 'PASS');
  assert.equal(verifyGelRecords(evidence.admission_records).ok, true);
  writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(evidence, null, 2));
  writeFileSync(path.join(dir, 'effects.json'), JSON.stringify(evidence.records, null, 2));
  writeFileSync(path.join(dir, 'demo-trust.json'), JSON.stringify(trust, null, 2));
  console.log(`PASS both evidence chains verify. Demo artifacts: ${dir}`);
  console.log('Demo trust/checkpoint is local test material, not independent production assurance.');
} finally { await close(runtime); await close(receiver); }
