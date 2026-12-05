import { createServer } from "node:http";
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { githubIssuesIntegration } from "./github-issues.js";
import { createEd25519Signer, createExecutionControlRuntimeServer, CredentialBroker, SqliteEffectStore, assertValidWardManifest, assertValidAuthorityEnvelope } from "@aristotle/execution-control-runtime";
const listen = (server, port, host) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => { server.removeListener("error", reject); resolve(); });
});
const close = (server) => new Promise(resolve => server.close(() => resolve()));
/** Optional hosted instance of the existing boundary, on the kernel's durable disk.
 * No default authority or ephemeral key is created when configuration is absent. */
export async function startHostedBoundary(raw, isHalted) {
    if (!raw)
        return undefined;
    const config = JSON.parse(raw);
    if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
        !path.isAbsolute(config.dataDir) || !config.privateKeyPem || typeof config.operatorToken !== "string" || config.operatorToken.length < 32) {
        throw new Error("HOSTED_BOUNDARY_CONFIG_INVALID");
    }
    assertValidWardManifest(config.ward);
    assertValidAuthorityEnvelope(config.envelope);
    if (config.envelope.ward_id !== config.ward.ward_id)
        throw new Error("HOSTED_BOUNDARY_WARD_MISMATCH");
    mkdirSync(config.dataDir, { recursive: true });
    const signer = createEd25519Signer({ privateKeyPem: config.privateKeyPem });
    const github = config.githubIssues ? githubIssuesIntegration(config.githubIssues, signer) : undefined;
    const observerPolicy = github ? { ...config.observerPolicy,
        trustedObservers: { ...config.observerPolicy.trustedObservers, [github.observerKeyId]: signer.public_key_pem },
        allowedMethods: [...new Set([...config.observerPolicy.allowedMethods, "github-issue-readback"])]
    } : config.observerPolicy;
    const store = new SqliteEffectStore(path.join(config.dataDir, "effects.sqlite"), signer);
    let receiver;
    let runtime;
    try {
        const probe = config.verificationReceiver;
        if (probe && (!Number.isInteger(probe.port) || probe.port < 1024 || probe.port > 65535 || probe.port === config.port || typeof probe.token !== "string" || probe.token.length < 32))
            throw new Error("HOSTED_RECEIVER_CONFIG_INVALID");
        const target = probe ? `http://127.0.0.1:${probe.port}/deployment-receipt` : undefined;
        if (probe) {
            const receipts = path.join(config.dataDir, "deployment-receipts");
            mkdirSync(receipts, { recursive: true });
            receiver = createServer(async (req, res) => {
                try {
                    if (req.url !== "/deployment-receipt" || req.headers.authorization !== `Bearer ${probe.token}`) {
                        res.writeHead(403).end();
                        return;
                    }
                    const operation = req.headers["x-operation-id"];
                    if (typeof operation !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(operation)) {
                        res.writeHead(400).end();
                        return;
                    }
                    const file = path.join(receipts, `${operation}.json`);
                    if (req.method === "GET") {
                        res.setHeader("content-type", "application/json");
                        res.writeHead(existsSync(file) ? 200 : 404).end(existsSync(file) ? readFileSync(file) : '{"found":false}');
                        return;
                    }
                    if (req.method !== "POST") {
                        res.writeHead(405).end();
                        return;
                    }
                    let size = 0;
                    for await (const chunk of req) {
                        size += Buffer.byteLength(chunk);
                        if (size > 8192) {
                            res.writeHead(413).end();
                            return;
                        }
                    }
                    const previous = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
                    const receipt = { operation_id: operation, effect: "deployment-verification-receipt", committed_at: new Date().toISOString(), dispatch_count: (previous?.dispatch_count ?? 0) + 1 };
                    writeFileSync(`${file}.tmp`, JSON.stringify(receipt), { encoding: "utf8", flush: true });
                    renameSync(`${file}.tmp`, file);
                    // Intentional lost reply after the durable verification effect.
                    res.destroy();
                }
                catch {
                    if (!res.headersSent)
                        res.writeHead(500);
                    res.end();
                }
            });
            await listen(receiver, probe.port, "127.0.0.1");
        }
        runtime = createExecutionControlRuntimeServer({
            ward: config.ward, authorityEnvelope: config.envelope, signer,
            ledgerPath: path.join(config.dataDir, "admission.jsonl"), effectStore: store,
            effectObserverPolicy: observerPolicy,
            integrations: github ? { "github-issues": github.integration } : undefined,
            operators: [{ token: config.operatorToken, role: "operator", subject: "operator:hosted-console" }],
            budgetStatePath: path.join(config.dataDir, "budgets.json"),
            approvalStatePath: path.join(config.dataDir, "approvals.json"),
            conflictInboxPath: path.join(config.dataDir, "conflicts.json"),
            revocationListPath: path.join(config.dataDir, "revocations.json"),
            killSwitchPath: path.join(config.dataDir, "HALT"), isHalted,
            broker: new CredentialBroker([
                ...(probe ? [{ target_prefix: target, header: "Authorization", value: probe.token, scheme: "Bearer" }] : []),
                ...(github?.rules ?? [])
            ]),
            proxyTimeoutMs: 15000, logFormat: "json"
        }).server;
        await listen(runtime, config.port, "0.0.0.0");
        return { port: config.port, close: async () => { await close(runtime); if (receiver)
                await close(receiver); store.close(); } };
    }
    catch (error) {
        if (runtime?.listening)
            await close(runtime);
        if (receiver?.listening)
            await close(receiver);
        store.close();
        throw error;
    }
}
