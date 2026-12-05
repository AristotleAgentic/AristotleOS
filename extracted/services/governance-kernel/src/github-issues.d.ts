import { type AristotleSigner, type AuthorityEnvelope, type WardManifest, type CredentialRule, type EffectObservation } from "@aristotle/execution-control-runtime";
export interface GitHubIssuesConfig {
    repository: string;
    credentialEnv: string;
    ward: WardManifest;
    envelope: AuthorityEnvelope;
}
/** Provider-specific mapping only. Dispatch and reconciliation remain owned by the runtime. */
export declare function githubIssuesIntegration(config: GitHubIssuesConfig, signer: AristotleSigner, env?: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): {
    integration: {
        label: string;
        available: () => boolean;
        prepare: (input: Record<string, unknown>) => Promise<{
            action: import("@aristotle/execution-control-runtime").CanonicalActionInput;
            ward: WardManifest;
            authorityEnvelope: AuthorityEnvelope;
        }>;
        canObserve: (action: import("@aristotle/execution-control-runtime").CanonicalActionInput) => boolean;
        observe: (attempt: import("@aristotle/execution-control-runtime").EffectAttempt, action: import("@aristotle/execution-control-runtime").CanonicalActionInput) => Promise<EffectObservation | undefined>;
    };
    rules: CredentialRule[];
    observerKeyId: string;
};
