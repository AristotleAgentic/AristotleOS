# HTTP effect accounting v1

The HTTP proxy keeps admission separate from external outcome. Its existing
`decision`, `forwarded`, `response`, and admission `gel_record` fields remain.
New fields are `dispatch_status`, `effect_state`, and `effect_attempt`.
`forwarded` means a response was fully received; it never proves a business effect.

- `NOT_ATTEMPTED`: this invocation did not dispatch. A duplicate operation may
  still have an unknown effect from its earlier attempt.
- `ATTEMPTED_UNKNOWN`: transport/response processing failed after dispatch began.
- `RESPONSE_RECEIVED`: an HTTP response was received, including error/redirect
  responses. The business outcome still needs authoritative observation.

By default the proxy opens `ledgerPath + '.effects.sqlite'`. An explicitly
configured `SqliteEffectStore` can instead be shared by callers. The store uses
SQLite WAL, FULL synchronous durability and an immediate transaction to persist
Warrant/nonce consumption, operation ownership, and signed AUTHORIZED/IN_FLIGHT
events before dispatch. It never releases consumed Warrant/nonce identities.
Do not delete the sidecar when restarting or restoring the admission ledger.

The operation ID is `action.params.operation_id`, falling back to `action_id`.
It is scoped by Ward and subject and included in the admitted canonical action.
Clients must keep the same operation ID across retries. A new action ID, request
timestamp, or Warrant does not free an existing operation ID. Arbitrary different
IDs cannot be recognized as the same real-world business effect without a
domain-specific business identity policy.

Both a lost reply and a successful HTTP exchange move the attempt to
EFFECT_UNKNOWN. HTTP status alone cannot establish either effect or no effect.
If finalization fails or the process exits, the durable IN_FLIGHT attempt still
blocks dispatch. Opening another connection never resets it. Recovery must fence
the old dispatcher before treating it as no longer live; use `markUnknown` only
after that operational precondition is established. A delayed external commit
must still be excluded by settled observer evidence before confirming no effect.

## Reconciliation and verification

`SqliteEffectStore.reconcile` accepts an Ed25519-signed
`aristotle.effect-observation.v1` object. The operator supplies trusted observer
keys and allowed observation methods. The observation binds operation, attempt,
Warrant, envelope, canonical action hash, Ward, subject, exact target, state
fingerprint, observation time and external evidence hash. Confirmed outcomes
require `finality: settled`. A no-effect observation must exclude future delayed
commit, not merely say that a read currently finds nothing.

The method has no transport callback. It rejects mismatched, stale, untrusted,
non-final and conflicting observations. Identical observations are idempotent;
competing writes serialize. Confirmed no effect permits a *newly authorized*
attempt for that operation, never reuse of the original Warrant. Existing
action-hash replay policy still applies; an identical admitted action may need a
fresh attempt identity even after settled no-effect evidence.

Effect transitions are committed atomically with an extension to the existing
signed GEL record format in the SQLite store's **separate effect chain**. Each
attempt links to the original admission GEL record hash. The default admission
audit endpoint still serves the admission chain; it does not implicitly export
this second chain. Export effect records with `store.records()` and retain both.

`verifyEffectEvidence` checks supplied event integrity, signatures against pinned
keys, bindings, transitions, duplicate operation use, observation methods, and
the expected independently anchored chain tip. Results are PASS, FAIL or
INDETERMINATE with reason codes. Missing trust configuration, no independent
checkpoint, or unresolved effects cannot produce PASS. PASS concerns the supplied
evidence contract; it does not establish physical truth or independently verify
the linked admission chain. Verify that chain and its authority artifacts too.

The existing CLI verifies exported effect records with a separately provisioned
trust profile (never take trusted keys or checkpoints from the evidence itself):

```sh
aristotle execution-control effects verify --records effects.json --trust trust.json --json
```

The trust JSON supplies `trustedLedgerKeys`, `trustedObservers`, `allowedMethods`
and `expectedTipHash`. Exit codes are 0 PASS, 1 FAIL, and 2 INDETERMINATE.
Authenticated outcome inventory, observation ingestion, and evidence export are
available as described below. Crash recovery remains an explicit fenced
operational procedure; merely restarting or opening the database never clears
an in-flight attempt.

## Security compatibility changes

- HTTP dispatch now requires a writable durable SQLite sidecar (or an injected
  shared store) and Node's `node:sqlite` module. Node 22.5–22.12 requires
  `--experimental-sqlite`; Node 22.13+ on the 22.x line does not require that flag.
  See [Node's SQLite version history](https://nodejs.org/download/release/v22.13.1/docs/api/sqlite.html).
  The local checks used Node 24.15.0; older supported versions were not separately
  exercised. An unavailable store refuses emission; it does not fall back to
  non-durable dispatch.
- Automatic HTTP redirects are disabled: a new destination needs its own governed
  action. The original redirect response is returned to the caller.
- Credential prefixes now match URL origin and a path-segment boundary. Hostname
  lookalikes, alternate ports and sibling path prefixes no longer match.
- Known `http.*` method classifications cannot be overridden with a different
  method. `http.request` retains its explicit-method contract.
- Caller headers cannot override Host/connection framing; broker headers replace
  caller values case-insensitively.
- The proxy route now passes configured budget, approval, runtime-register and
  degradation controls into evaluation.
- Execution endpoints use the boundary's clock (or trusted `options.now` fixture),
  not request-body `now`. Pure analysis routes remain separate.
- Invalid Warrant timestamps refuse with `WARRANT_INVALID_TIME`.
- Corrupt budget/approval files fail closed instead of silently resetting state.
  Restore trusted state before resuming; deleting spent-authority history is not
  a recovery procedure. Invalid policy bounds and negative/non-numeric costs
  cannot bypass an enforced budget. These file stores still need a separate
  multi-process atomicity increment.
- Returned Warrants are marked consumed after durable dispatch reservation.

## Limits

This is local-host coordination for processes sharing the same SQLite database.
It is not shared-database Postgres coordination, global partition-safe operation
identity, exactly-once delivery, or atomic commitment with a downstream device.
Independent files or restored stale snapshots can invalidate the guarantee.
The filesystem, host, configured issuer keys, and observer truth remain trusted.
DNS rebinding/egress isolation and credential access outside the proxy require
deployment controls. Existing industrial/framework paths are not automatically
covered by this HTTP increment. Keep the original domain/mesh tests and authority
reconciliation; extend other boundaries with their own verified increments.


## Complete HTTP workflow and operator console

Run the local receiver demonstration from `extracted/`:

```sh
corepack pnpm demo:action-workflow
```

The demo refuses an unauthorized action, dispatches an authorized change, loses
its acknowledgment, lists the unknown outcome, blocks a fresh-Warrant blind
retry, ingests a signed receiver observation, restarts the runtime, and verifies
both evidence chains. It prints a temporary artifact directory. All targets,
keys, receipts, and checkpoints in this demo are test fixtures.

### Runtime configuration

Both `aristotle run` and `aristotle execution-control serve` accept
`--effect-observers observers.json` (or `ARISTOTLE_EFFECT_OBSERVERS`) and
`--proxy-timeout-ms 30000`. The deadline covers response headers and body;
expiration remains uncertain and does not establish cancellation at the receiver.
Use persistent production signing keys and retain the admission ledger **and**
its `.effects.sqlite` sidecar. All local dispatchers must share that database.

`observers.json` is deployment-owned configuration, not part of an API request:

```json
{
  "trustedObservers": { "receiver-observer-key-id": "-----BEGIN PUBLIC KEY-----\n<Ed25519 SPKI public key>\n-----END PUBLIC KEY-----\n" },
  "allowedMethods": ["authoritative-status"],
  "maxAgeMs": 300000
}
```

Replace the placeholder with a real observer public key. Invalid configuration
refuses server initialization. The observer retains its private key separately
from the console and signs `effectObservationMaterial(observation)` using
Ed25519. Bind every `EffectBinding` field to the attempt, use a unique
`observation_id`, and include `observed_at`, `external_evidence_hash`, `method`,
`observer_key_id`, outcome and finality. The body of the submit request is
`{ "observation": <signed observation> }`. Request-supplied keys, policy or clocks
cannot override server trust. API callers use an existing role-scoped operator
token, API key, or OIDC configuration.

| Route | Minimum role | Behavior |
|---|---|---|
| `GET /v1/execution-control/effects` | viewer | Latest durable state of every attempt in this runtime store; reconciliation availability and method names |
| `POST /v1/execution-control/effects/reconcile` | operator | Verify and atomically ingest signed observer evidence; no dispatch callback |
| `GET /v1/execution-control/effects/evidence` | viewer | Export `records` (effect chain), `admission_records`, and reported tip |

All three endpoints require configured authentication, even in development;
the public playground cannot expose them. These roles cover the whole configured
store, not per-Ward row-level authorization. Use separate runtime/store instances
when isolation is required. A rejected observation returns 409 with a reason;
an identical accepted observation is idempotent. Accepted new observations
include the authenticated principal in the signed effect event. Extract `records`
from the export when using `effects verify --records`; verify admission evidence
separately. The exported tip is informational, not an independent checkpoint.

### Connect the operator console

Build and run the existing console server with:

- `CONSOLE_BOUNDARY_BASE_URL`: the execution-control runtime origin.
- `CONSOLE_BOUNDARY_TOKEN`: a role-scoped runtime credential. It remains server-side.
- `CONSOLE_ACCESS_TOKEN`: required whenever a boundary credential is configured.
- `CONSOLE_GATEWAY_BASE_URL`: the existing service gateway for other console routes.

For example, after configuring environment variables, use
`corepack pnpm --filter @aristotle/console-ui build` and
`corepack pnpm --filter @aristotle/console-ui serve`. Open `/console` and select
**Action outcomes**. The dedicated boundary proxy handles only
`/v1/execution-control/*`; existing gateway routing and sessions remain intact.
The current console access model attributes requests to its configured boundary
principal. Use separate scoped operator credentials where individual attribution
is required. The Vite development proxy alone does not inject these credentials.

The view starts with unresolved attempts, offers an all-attempts filter,
shows Warrant/envelope/action/evidence references and next steps, accepts signed
observer JSON, and exports both chains. Viewers cannot reconcile. Failed reads
show unavailable state without simulated success or sample outcomes. The public
demo shows a read-only explanation and never fetches live effects.

### Uncertainty and recovery

A timeout, crash, successful response, or operator belief never proves no effect.
`CONFIRMED_NO_EFFECT` requires settled observer evidence excluding delayed future
commit. A new authorized attempt may then use the same business operation ID,
with a new action identity and new Warrant; the old Warrant stays consumed.
Confirmed effects continue to block that operation.

An `IN_FLIGHT` attempt may still have an active dispatcher. Signed unknown or
no-effect observations cannot move it out of that state; a settled confirmed
effect can resolve it. For crash recovery, stop and fence **all** dispatchers
sharing the database (including old process instances), retain a backup of the
ledger and sidecar, and use the existing local `markUnknown(attemptId)` library
operation only after confirming that fencing. Then obtain settled authoritative
observer evidence. The console deliberately has no force-clear or retry action.
This procedure does not claim to cancel delayed commits at the external system.

Compatibility note: observations that previously moved a live `IN_FLIGHT`
attempt to `EFFECT_UNKNOWN` are now refused. This closes a path to premature
no-effect confirmation. Transport finalization and explicitly fenced local
recovery still use `markUnknown`; authority/mesh reconciliation is unchanged.


### Hosted kernel listener

`governance-kernel` can start the same boundary on an additional private port
when `EXECUTION_CONTROL_HOSTED_CONFIG` contains an explicit JSON configuration.
It requires persistent dataDir, a stable Ed25519 private key, a scoped operator
token, observer policy, Ward and Authority Envelope. Configuration is stored in
Render service environment secrets, not in source. No configuration means no new
listener. Kernel halt state is inherited and cannot be overridden by requests.
See `services/governance-kernel/src/hosted-boundary.ts` for the typed contract.

An optional loopback-only verification receiver commits a small deployment
receipt before intentionally dropping its response. Its only effect is a receipt
file under the boundary data directory. Live release verification uses an
Envelope allowing exactly this receiver URL and `http.post`/`http.get`, with
explicit expiry. The receipt observer key remains outside the runtime. This is a
live software check, not authorization to operate business or physical systems.
The observer reads the persisted receipt, signs the corresponding observation,
and submits it through the standard reconciliation endpoint. Its GET attempt is
also accounted for and reconciled as no business effect.
