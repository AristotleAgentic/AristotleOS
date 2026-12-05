import React, { useCallback, useEffect, useState } from "react";
import { Badge, Panel } from "./primitives.js";
import { isPublicDemoMode } from "./publicMode.js";
import type { EffectAttempt } from "../../../../shared/execution-control-runtime/src/effects.js";
import { GitHubIssueActions } from "./GitHubIssueActions.js";

type Snapshot = { items: EffectAttempt[]; reconciliation_enabled: boolean; allowed_methods: string[];
  integrations?: { id: string; label: string; available: boolean }[]; observable_attempt_ids?: string[] };
const BASE = "/v1/execution-control/effects";
const unresolved = (a: EffectAttempt) => !["CONFIRMED_EFFECT", "CONFIRMED_NO_EFFECT"].includes(a.state);
const labels: Record<EffectAttempt["state"], string> = {
  AUTHORIZED: "Authorized", IN_FLIGHT: "Dispatch unresolved", EFFECT_UNKNOWN: "Outcome unknown",
  CONFIRMED_EFFECT: "Effect confirmed", CONFIRMED_NO_EFFECT: "No effect confirmed"
};
const nextStep = (a: EffectAttempt) => a.state === "CONFIRMED_EFFECT"
  ? "Effect confirmed by a trusted observer. This operation cannot be dispatched again."
  : a.state === "CONFIRMED_NO_EFFECT"
  ? "Settled evidence confirms no effect. A new attempt requires a fresh action and Warrant; the consumed Warrant remains unusable."
  : a.state === "IN_FLIGHT"
  ? "Dispatch may still be active. Do not retry. Fence the dispatcher before operational recovery; a trusted observer may confirm a settled effect."
  : "Do not retry. Obtain signed, authoritative evidence of the outcome. An HTTP response alone does not establish an effect.";

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...(body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  }) });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message ?? data?.error ?? `Boundary returned ${response.status}`);
  if (!data || typeof data !== "object") throw new Error("Expected boundary JSON; check console authentication and routing.");
  return data as T;
}

export function ActionOutcomesConsole() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [observation, setObservation] = useState("");
  const [filter, setFilter] = useState("unresolved");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const demo = isPublicDemoMode();
  const refresh = useCallback(async () => {
    if (demo) return;
    setRefreshing(true);
    try {
      const result = await request<Snapshot>(BASE);
      if (!Array.isArray(result.items) || !Array.isArray(result.allowed_methods)) throw new Error("Invalid outcome inventory response.");
      setSnapshot(result); setError("");
    }
    catch (e) { setError(String(e)); setSnapshot(null); }
    finally { setRefreshing(false); }
  }, [demo]);
  useEffect(() => { void refresh(); }, [refresh]);
  const selected = snapshot?.items.find(a => a.attempt_id === selectedId);
  const items = snapshot?.items.filter(a => filter === "all" || unresolved(a)) ?? [];
  async function reconcile() {
    if (!selected) return;
    setBusy(true); setMessage("");
    try {
      const value = JSON.parse(observation);
      if (value.attempt_id !== selected.attempt_id) throw new Error("Observation must identify the selected attempt.");
      await request(BASE + "/reconcile", { observation: value });
      setObservation(""); await refresh();
      setMessage("Signed observation accepted. No action was dispatched.");
    } catch (e) { setMessage(`Could not confirm reconciliation: ${String(e)}. Refresh outcomes before resubmitting.`); }
    finally { setBusy(false); }
  }
  async function exportEvidence() {
    setBusy(true);
    try {
      const data = await request(BASE + "/evidence");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = "aristotle-effect-evidence.json";
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Exported admission and effect chains. Verify with independently trusted keys and checkpoints.");
    } catch (e) { setMessage(`Export failed: ${String(e)}`); }
    finally { setBusy(false); }
  }
  async function observeProvider() {
    if (!selected) return;
    setBusy(true); setMessage("");
    try {
      const result = await request<{ attempt: EffectAttempt; message?: string }>(BASE + "/observe", { attempt_id: selected.attempt_id });
      await refresh();
      setMessage(result.message ?? "Provider evidence verified and recorded. No action was dispatched.");
    } catch (e) { setMessage(`Provider check failed: ${String(e)}. Outcome remains unresolved; do not retry.`); }
    finally { setBusy(false); }
  }
  return <div className="ac-grid" style={{ gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
    {!demo && snapshot?.integrations?.find(i => i.id === "github-issues") && <GitHubIssueActions
      available={snapshot.integrations.find(i => i.id === "github-issues")!.available}
      label={snapshot.integrations.find(i => i.id === "github-issues")!.label}
      items={snapshot.items} busy={busy || refreshing} refresh={refresh}
      select={id => { setSelectedId(id); setFilter("all"); setMessage(""); setObservation(""); }} />}
    <Panel title="Action outcomes" right={<Badge tone="amber">{snapshot ? snapshot.items.filter(unresolved).length : "—"} unresolved</Badge>}>
      <p>Authorization permits an attempt. Only trusted outcome evidence confirms what happened.</p>
      {snapshot?.integrations?.map(i => <p key={i.id}>{i.label}: {i.available ? "Connected" : "Unavailable: credential or operator access required"}</p>)}
      {demo ? <p role="status">Live action outcomes are unavailable in the public demo. Connect an authenticated operator console.</p> : <>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <label>Show <select aria-label="Outcome filter" value={filter} onChange={e => setFilter(e.target.value)}><option value="unresolved">Unresolved</option><option value="all">All attempts</option></select></label>
          <button className="ac-btn" disabled={busy || refreshing} onClick={() => void refresh()}>{refreshing ? "Refreshing…" : "Refresh outcomes"}</button>
          <button className="ac-btn" disabled={busy || !snapshot} onClick={() => void exportEvidence()}>Export evidence</button>
        </div>
        {error && <p role="alert">Live outcomes unavailable: {error}. No sample outcomes are substituted.</p>}
        {!snapshot && !error && <p role="status">Loading live outcomes…</p>}
        {snapshot && !items.length && <p>No {filter === "unresolved" ? "unresolved " : ""}attempts recorded.</p>}
        <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
          {items.map(a => <button className="ac-btn" key={a.attempt_id} aria-pressed={selectedId === a.attempt_id}
            style={{ display: "block", textAlign: "left", whiteSpace: "normal", overflowWrap: "anywhere", height: "auto", padding: 14 }}
            onClick={() => { setSelectedId(a.attempt_id); setObservation(""); setMessage(""); }}>
            <strong>{a.operation_id}</strong> · {labels[a.state]}<br />{a.subject} · {a.target}<br />Updated {a.updated_at}
          </button>)}
        </div>
      </>}
    </Panel>
    {selected && <Panel title={<>Attempt details · {labels[selected.state]}</>}>
      <p>{nextStep(selected)}</p>
      <dl style={{ overflowWrap: "anywhere" }}>
        {(["operation_id", "attempt_id", "ward_id", "subject", "target", "authority_envelope_id", "warrant_id", "canonical_action_hash", "state_fingerprint", "admission_record_hash", "started_at", "updated_at"] as const)
          .map(key => <React.Fragment key={key}><dt style={{ color: "var(--ac-muted)", marginTop: 10 }}>{key.replaceAll("_", " ")}</dt><dd style={{ margin: 0 }}>{selected[key]}</dd></React.Fragment>)}
      </dl>
      <p>Warrant consumed permanently. No retry is performed by this view.</p>
      {unresolved(selected) && <>
        {snapshot?.observable_attempt_ids?.includes(selected.attempt_id) && <p><button className="ac-btn" disabled={busy} onClick={() => void observeProvider()}>Check provider outcome</button></p>}
        <label htmlFor="effect-observation">Signed observer evidence (JSON)</label>
        <textarea id="effect-observation" value={observation} onChange={e => setObservation(e.target.value)} rows={10}
          disabled={!snapshot?.reconciliation_enabled || busy} spellCheck={false}
          style={{ width: "100%", boxSizing: "border-box", marginTop: 8, background: "var(--ac-bg)", color: "inherit" }} />
        <p>{snapshot?.reconciliation_enabled ? `Accepted observation methods: ${snapshot.allowed_methods.join(", ")}. Observer keys are configured on the server.` : "Reconciliation unavailable: an operator role and configured observer policy are required."}</p>
        <button className="ac-btn" disabled={busy || !observation.trim() || !snapshot?.reconciliation_enabled} onClick={() => void reconcile()}>Validate and reconcile observation</button>
      </>}
    </Panel>}
    {message && <p role="status">{message}</p>}
  </div>;
}
