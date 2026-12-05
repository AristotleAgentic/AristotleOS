# GitHub issue integration

The hosted governance kernel can create and close GitHub issues through the existing execution-control proxy. It uses the same authentication, Commit Gate, Warrant consumption, SQLite effect store, kill switch, credential broker, and operator outcome view. No additional service is required.

Configure `githubIssues` inside `EXECUTION_CONTROL_HOSTED_CONFIG` with:

- `repository`: `AristotleAgentic/AristotleOS`
- `credentialEnv`: `ARISTOTLE_GITHUB_TOKEN`
- `ward`: a valid dedicated Ward permitting the configured envelope subject
- `envelope`: a valid authority envelope with `http.post` and `http.patch`, a finite expiry, and `constraints.allowed_targets` exactly `["https://api.github.com/repos/AristotleAgentic/AristotleOS/issues"]`

Keep the credential in the named environment variable. Prefer a GitHub App installation token or fine-grained token restricted to this repository with Issues read/write. Missing credentials disable the integration without disabling the existing boundary. The integration never accepts a caller-supplied URL, method, credentials, Ward, or envelope. Issue-specific close authority is derived from the configured repository, and pull requests are rejected.

Authenticated operators call `POST /v1/execution-control/proxy` with:

```json
{"integration_id":"github-issues","operation":"create","operation_id":"a-stable-unique-operation-id","title":"[ARISTOTLE WORKFLOW TEST] Temporary verification","body":"Authorized reversible integration verification. This issue will be closed after verification."}
```

For closure, use the same integration id, `operation: "close"`, a new stable operation id, and numeric `issue_number`. Preserve an operation id across uncertain responses. Reusing it cannot dispatch the action again while its effect is unresolved or confirmed. A close request requires an open issue. An HTTP success remains `EFFECT_UNKNOWN` until readback evidence is checked.

The Action outcomes view displays connection availability and a **Check provider outcome** button for eligible attempts. This calls `POST /v1/execution-control/effects/observe` with `attempt_id`. GitHub GET requests establish the issue's persisted state; the configured deployment signing key signs the observation under a distinct `github-readback:` key identity. Existing manual signed-observation reconciliation remains available.

Creation is bound to an operation marker and a hash of the admitted title/body. The durable store retains hashes and numeric receipt bindings, not issue bodies or credentials. Close readback matches the issue identity and verifies it closed after the attempt began. This establishes the desired persisted state; it does not prove exclusive causal attribution when another authorized actor makes a concurrent change. Missing, ambiguous, changed, or incompletely paginated evidence stays unresolved. A failed readback never means no effect and never permits blind retry.

The provider observer runs in the kernel and shares its signing trust root. It is not an independently operated attestation service. Offline verifiers must explicitly trust the `github-readback:<runtime-key-id>` identity and `github-issue-readback` method, in addition to the runtime ledger key and checkpoint.

Verification covers lost replies, duplicate prevention, restart persistence of redacted receipt bindings, role checks, halt enforcement, immutable repository scope, provider readback, both signed chains, and desktop/mobile operator controls. Live verification additionally requires a provisioned GitHub credential and creates/closes a clearly labeled test issue.

GitHub API contract: https://docs.github.com/en/rest/issues/issues

## Operator issue controls

In **Action outcomes**, use **GitHub issue actions** to create an issue with a title and optional body, or close an open issue by number. Both forms call the existing authenticated governed proxy; repository, credentials, and authority remain server-owned. A transport receipt provides an issue link but does not confirm success. Select **Review submitted attempt**, then **Check provider outcome** to confirm the persisted result.

The browser saves only the operation reference and optional issue number before sending, so a lost response can be recovered after reload. Submission is never automatically repeated. Until evidence settles, starting a different action requires explicit acknowledgment that it is not a retry. Issue text and credentials are not saved in browser storage. Public demos expose no forms; unavailable integrations and non-operator access disable them.
