# Action workflow and operator outcomes validation

Base: `1c9b27f` on isolated branch `feat/action-outcome-workflow`.

The existing HTTP boundary already reserved consumed Warrants and operation IDs
in SQLite before emission, recorded separate signed effect events, and verified
observer evidence. This change integrates those primitives with authenticated
runtime routes and the existing console. No Commit Gate or authority/mesh
reconciliation replacement was introduced.

## Acceptance criteria and results

| Check | Result | Evidence |
|---|---|---|
| Existing effect baseline | PASS, 21 tests | Unchanged checkout `effects.test.ts` |
| Effect lifecycle, API, timeout, restart, no-effect, observer policy | PASS, 27 tests | `shared/execution-control-runtime/src/effects.test.ts` |
| Runtime, gate property oracle, Warrant time, budgets, approvals, reconciliation and UI boundary mappings | PASS, 107 tests | `index.test.ts`, `gate.property.test.ts`, `warrant-time.test.ts`, `budget.test.ts`, `dual-control.test.ts`, `reconcile.test.ts`, console `boundary.test.ts` |
| CLI compatibility | PASS, 25 tests | CLI `index.test.ts`, run with its tsconfig mapping to current workspace sources |
| Console security and dedicated runtime proxy | PASS, 6 tests | `apps/console-ui/server.security.test.mjs` |
| Operator browser workflow, unavailable state and public read-only view | PASS, 6 tests | `e2e/outcomes.spec.ts`, desktop and mobile |
| Runtime, CLI and console TypeScript checks | PASS | `tsc --noEmit` against each affected package tsconfig |
| Console production build | PASS | Vite build; existing large-bundle advisory remains |
| Local end-to-end demonstration | PASS | `node --import tsx scripts/demo-action-workflow.mts` |

The receiver demo performs a real loopback HTTP exchange, loses its reply,
blocks a fresh-Warrant retry, ingests signed observer evidence, restarts the
runtime, and verifies the admission/effect chains. The browser tests use API
fixtures; runtime and console proxy integration are tested separately.

## Reproduction

From `extracted/` with workspace dependencies installed:

```sh
corepack pnpm demo:action-workflow
corepack pnpm test:proxy-effects
node --test apps/console-ui/server.security.test.mjs
corepack pnpm --filter @aristotle/console-ui build
corepack pnpm --filter @aristotle/console-ui exec playwright test e2e/outcomes.spec.ts
```

CI already runs the effect and console security suites and all browser tests;
the demo is now included in the durable-effect CI step. No dependency changes.

## Compatibility and remaining limits

Signed observer events now attribute the ingesting operator. Existing effect
rows retain their format. Live IN_FLIGHT attempts reject observer-supplied
unknown/no-effect transitions; this closes premature no-effect confirmation.
The offline verifier enforces the same restriction. The transport deadline is
30 seconds by default (configurable up to five minutes), and expiry remains
uncertain. These are intentional security/operational behavior changes.

Observer trust, settled finality, independent checkpoints, and dispatcher fencing
remain deployment responsibilities. All dispatchers must share the local SQLite
store. Store-wide roles and the console's configured credential preserve the
existing identity model; per-Ward isolation or per-person console sessions are
not added. Crash recovery does not cancel a delayed receiver commit. See
`extracted/docs/effect-accounting.md` for the configuration and recovery runbook.

This is local software validation, not a production deployment, external audit,
hardware validation, or complete repository/mesh recertification.
