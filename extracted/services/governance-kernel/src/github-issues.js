import { randomUUID } from "node:crypto";
import { assertValidWardManifest, assertValidAuthorityEnvelope, effectObservationMaterial, sha256, stableStringify } from "@aristotle/execution-control-runtime";
/** Provider-specific mapping only. Dispatch and reconciliation remain owned by the runtime. */
export function githubIssuesIntegration(config, signer, env = process.env, fetchImpl = fetch) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(config.repository) ||
        !/^[A-Z][A-Z0-9_]+$/.test(config.credentialEnv))
        throw new Error("GITHUB_CONFIG_INVALID");
    assertValidWardManifest(config.ward);
    assertValidAuthorityEnvelope(config.envelope);
    const base = `https://api.github.com/repos/${config.repository}/issues`;
    if (config.ward.ward_id !== config.envelope.ward_id ||
        JSON.stringify(config.envelope.constraints.allowed_targets) !== JSON.stringify([base]) ||
        config.envelope.allowed_actions.some(a => !["http.post", "http.patch"].includes(a)))
        throw new Error("GITHUB_AUTHORITY_SCOPE_INVALID");
    const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AristotleOS", "Content-Type": "application/json" };
    const rules = [
        { target_prefix: base, header: "Authorization", value_env: config.credentialEnv, scheme: "Bearer", credential_ref: `github-issues:${config.repository}` },
        ...Object.entries(headers).map(([header, value]) => ({ target_prefix: base, header, value }))
    ];
    const read = async (url) => {
        if (!env[config.credentialEnv])
            throw new Error("GITHUB_CREDENTIAL_NOT_CONFIGURED");
        const response = await fetchImpl(url, { headers: { ...headers, Authorization: `Bearer ${env[config.credentialEnv]}` }, redirect: "error", signal: AbortSignal.timeout(15000) });
        if (!response.ok)
            throw new Error(`GITHUB_READBACK_HTTP_${response.status}`);
        return response.json();
    };
    const observerKeyId = `github-readback:${signer.key_id}`;
    const marker = (operation) => `<!-- aristotle-operation:${sha256(operation)} -->`;
    const integration = {
        label: `GitHub issues: ${config.repository}`,
        available: () => Boolean(env[config.credentialEnv]),
        async prepare(input) {
            if (typeof input.operation_id !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(input.operation_id))
                throw new Error("GITHUB_OPERATION_ID_REQUIRED");
            if (!["create", "close"].includes(String(input.operation)))
                throw new Error("GITHUB_OPERATION_UNSUPPORTED");
            const operationId = `github:${config.repository}:${input.operation}:${input.operation_id}`;
            let target = base;
            let body;
            let issueId;
            if (input.operation === "create") {
                if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 256 || typeof input.body !== "string" || input.body.length > 60000)
                    throw new Error("GITHUB_ISSUE_CONTENT_INVALID");
                body = { title: input.title, body: `${input.body}\n\n${marker(operationId)}` };
            }
            else {
                if (!Number.isSafeInteger(input.issue_number) || Number(input.issue_number) < 1)
                    throw new Error("GITHUB_ISSUE_NUMBER_INVALID");
                target = `${base}/${input.issue_number}`;
                const issue = await read(target);
                if (issue.pull_request || issue.state !== "open" || !Number.isSafeInteger(issue.id))
                    throw new Error("GITHUB_OPEN_ISSUE_REQUIRED");
                issueId = issue.id;
                body = { state: "closed" };
            }
            return {
                ward: config.ward,
                // Exact resource derived from the configured repository, never from a caller URL.
                authorityEnvelope: { ...config.envelope, constraints: { ...config.envelope.constraints, allowed_targets: [target] } },
                action: { action_id: `github-${randomUUID()}`, ward_id: config.ward.ward_id, subject: config.envelope.subject,
                    action_type: input.operation === "create" ? "http.post" : "http.patch", target,
                    requested_at: new Date().toISOString(), params: { operation_id: operationId, body, ...(issueId ? { provider_resource_id: issueId } : {}) } }
            };
        },
        canObserve: action => action.ward_id === config.ward.ward_id && action.subject === config.envelope.subject &&
            ((action.action_type === "http.post" && action.target === base) ||
                (action.action_type === "http.patch" && action.target.startsWith(`${base}/`) && /^[1-9][0-9]*$/.test(action.target.slice(base.length + 1)))),
        async observe(attempt, action) {
            if (!integration.canObserve(action))
                throw new Error("GITHUB_OBSERVATION_SCOPE_INVALID");
            let issue;
            if (action.action_type === "http.post") {
                const matches = [];
                // Bounded lookup. Incomplete/no/ambiguous evidence never proves no effect.
                let complete = false;
                for (let page = 1; page <= 5; page++) {
                    const items = await read(`${base}?state=all&sort=created&direction=desc&per_page=100&page=${page}&since=${encodeURIComponent(attempt.started_at)}`);
                    if (!Array.isArray(items))
                        throw new Error("GITHUB_READBACK_INVALID");
                    matches.push(...items.filter(x => !x.pull_request && typeof x.body === "string" && x.body.includes(marker(attempt.operation_id)) && sha256(stableStringify({ title: x.title, body: x.body })) === action.params.body_hash));
                    if (items.length < 100) {
                        complete = true;
                        break;
                    }
                }
                if (!complete || matches.length !== 1)
                    return undefined;
                issue = matches[0];
            }
            else {
                issue = await read(action.target);
                if (issue.pull_request || issue.id !== action.params.provider_resource_id || issue.state !== "closed" ||
                    !Number.isFinite(Date.parse(issue.closed_at)) || Date.parse(issue.closed_at) < Date.parse(attempt.started_at) - 1000)
                    return undefined;
            }
            if (!Number.isSafeInteger(issue.number) || !Number.isSafeInteger(issue.id) ||
                issue.url !== `${base}/${issue.number}` || issue.html_url !== `https://github.com/${config.repository}/issues/${issue.number}`)
                throw new Error("GITHUB_RECEIPT_BINDING_INVALID");
            const observation = {
                version: "aristotle.effect-observation.v1", observation_id: `github-observation-${randomUUID()}`,
                operation_id: attempt.operation_id, attempt_id: attempt.attempt_id, warrant_id: attempt.warrant_id,
                authority_envelope_id: attempt.authority_envelope_id, canonical_action_hash: attempt.canonical_action_hash,
                ward_id: attempt.ward_id, subject: attempt.subject, target: attempt.target, state_fingerprint: attempt.state_fingerprint,
                outcome: "CONFIRMED_EFFECT", finality: "settled", observed_at: new Date().toISOString(), method: "github-issue-readback",
                external_evidence_hash: sha256(JSON.stringify(issue)), observer_key_id: observerKeyId, signature: ""
            };
            observation.signature = signer.sign(effectObservationMaterial(observation));
            return observation;
        }
    };
    return { integration, rules, observerKeyId };
}
