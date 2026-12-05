import React, { useRef, useState } from "react";
import { Panel } from "./primitives.js";
import type { EffectAttempt } from "../../../../shared/execution-control-runtime/src/effects.js";

const STORAGE = "aristotle.github-issue-submission.v1";
type Pending = { id: string; operation: "create" | "close"; issue?: number };
function restore(): Pending | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE) ?? "null");
    return value && /^[a-f0-9-]{36}$/.test(value.id) && ["create", "close"].includes(value.operation) ? value : null;
  } catch { return null; }
}

export function GitHubIssueActions({ available, label, items, busy, refresh, select }: {
  available: boolean; label: string; items: EffectAttempt[]; busy: boolean;
  refresh: () => Promise<void>; select: (id: string) => void;
}) {
  const [operation, setOperation] = useState<"create" | "close">("create");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [issue, setIssue] = useState("");
  const [pending, setPending] = useState<Pending | null>(restore);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const inFlight = useRef(false);
  const attempt = pending && items.find(a => a.operation_id.endsWith(`:${pending.operation}:${pending.id}`));
  const settled = attempt && ["CONFIRMED_EFFECT", "CONFIRMED_NO_EFFECT"].includes(attempt.state);
  const repository = /^GitHub issues: ([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(label)?.[1];
  const locked = busy || sending || !available;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (locked || pending || inFlight.current) return;
    if (operation === "close" && (!Number.isSafeInteger(Number(issue)) || Number(issue) < 1)) return;
    if (operation === "create" && !title.trim()) return;
    inFlight.current = true; setSending(true); setNotice("");
    const submission: Pending = { id: crypto.randomUUID(), operation, ...(operation === "close" ? { issue: Number(issue) } : {}) };
    try {
      // Persist only the correlation reference before dispatch. Never persist issue text or credentials.
      localStorage.setItem(STORAGE, JSON.stringify(submission));
    } catch {
      setNotice("Browser storage is unavailable. Submission was not sent; enable storage to preserve its recovery reference.");
      inFlight.current = false; setSending(false); return;
    }
    setPending(submission);
    try {
      const response = await fetch("/v1/execution-control/proxy", {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(45000),
        body: JSON.stringify({ integration_id: "github-issues", operation, operation_id: submission.id,
          ...(operation === "create" ? { title: title.trim(), body } : { issue_number: Number(issue) }) })
      });
      const result = await response.json();
      if (result.effect_attempt?.attempt_id) select(result.effect_attempt.attempt_id);
      if (result.response?.body) {
        try {
          const receipt = JSON.parse(result.response.body);
          if (Number.isSafeInteger(receipt.number) && receipt.number > 0) {
            submission.issue = receipt.number;
            setPending({ ...submission });
            localStorage.setItem(STORAGE, JSON.stringify(submission));
            setIssue(String(receipt.number));
          }
        } catch { /* The receipt is optional and never confirms an effect. */ }
      }
      if (result.dispatch_status === "NOT_ATTEMPTED" && !result.effect_attempt) {
        localStorage.removeItem(STORAGE); setPending(null);
        setNotice(`Action was not dispatched: ${(result.reason_codes ?? [result.error ?? result.decision]).join(", ")}.`);
      } else {
        setNotice("Submission recorded. Check its provider outcome before treating the action as complete. No automatic retry is performed.");
        if (!response.ok && !result.effect_attempt) setNotice(`Submission could not be confirmed (${response.status}). Refresh outcomes and review the operation reference before taking further action.`);
      }
    } catch {
      setNotice("Submission response was lost. The issue may have changed. Refresh outcomes and check provider evidence; do not submit the same change again.");
    } finally {
      await refresh(); inFlight.current = false; setSending(false);
    }
  }

  function nextAction() {
    try { localStorage.removeItem(STORAGE); }
    catch { setNotice("Could not clear the saved reference. Enable browser storage before continuing."); return; }
    setPending(null); setAcknowledged(false); setNotice(""); setTitle(""); setBody("");
  }

  return <Panel title="GitHub issue actions">
    <p>{label}. Actions use the configured repository authority and are recorded in Action outcomes.</p>
    {!available && <p role="status">Issue actions require a connected integration and operator access.</p>}
    {pending ? <div style={{ overflowWrap: "anywhere" }}>
      <p>Submitted operation: {pending.operation}. Reference: <code>{pending.id}</code></p>
      {pending.issue && repository && <p><a href={`https://github.com/${repository}/issues/${pending.issue}`} target="_blank" rel="noreferrer">Open GitHub issue #{pending.issue}</a> · A provider receipt alone does not confirm the outcome.</p>}
      <p>{settled ? "Outcome evidence is settled. You can start another action." : "Outcome needs review. Refresh outcomes to recover a missing response, then check provider evidence."}</p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button className="ac-btn" disabled={locked} onClick={() => void refresh()}>Refresh submission outcome</button>
        {attempt && <button className="ac-btn" disabled={locked} onClick={() => select(attempt.attempt_id)}>Review submitted attempt</button>}
      </div>
      {!settled && <label style={{ display: "block", marginTop: 12 }}><input type="checkbox" checked={acknowledged} disabled={locked} onChange={e => setAcknowledged(e.target.checked)} /> I reviewed this unresolved submission. My next action is a different change, not a retry.</label>}
      <button className="ac-btn" style={{ marginTop: 12 }} disabled={locked || (!settled && !acknowledged)} onClick={nextAction}>Start another action</button>
    </div> : <form onSubmit={e => void submit(e)} style={{ display: "grid", gap: 12 }}>
      <label>Issue action <select aria-label="Issue action" value={operation} disabled={locked} onChange={e => setOperation(e.target.value as "create" | "close")}><option value="create">Create issue</option><option value="close">Close issue</option></select></label>
      {operation === "create" ? <>
        <label>Issue title<input aria-label="Issue title" required maxLength={256} value={title} disabled={locked} onChange={e => setTitle(e.target.value)} style={{ display: "block", width: "100%", boxSizing: "border-box" }} /></label>
        <label>Issue body<textarea aria-label="Issue body" maxLength={60000} rows={4} value={body} disabled={locked} onChange={e => setBody(e.target.value)} style={{ display: "block", width: "100%", boxSizing: "border-box" }} /></label>
      </> : <>
        <label>Issue number<input aria-label="Issue number" type="number" required min={1} step={1} value={issue} disabled={locked} onChange={e => setIssue(e.target.value)} /></label>
        <p>This closes the specified open issue in the configured repository. Pull requests are excluded.</p>
      </>}
      <button className="ac-btn" type="submit" disabled={locked || (operation === "create" ? !title.trim() : !Number.isSafeInteger(Number(issue)) || Number(issue) < 1)}>{sending ? "Submitting…" : operation === "create" ? "Create GitHub issue" : "Close GitHub issue"}</button>
    </form>}
    {notice && <p role="status">{notice}</p>}
  </Panel>;
}
