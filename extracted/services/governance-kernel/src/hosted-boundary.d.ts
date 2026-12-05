import { type GitHubIssuesConfig } from "./github-issues.js";
import { type WardManifest, type AuthorityEnvelope, type EffectObserverPolicy } from "@aristotle/execution-control-runtime";
export interface HostedBoundaryConfig {
    port: number;
    dataDir: string;
    privateKeyPem: string;
    operatorToken: string;
    observerPolicy: EffectObserverPolicy;
    ward: WardManifest;
    envelope: AuthorityEnvelope;
    /** Optional local receipt receiver, restricted to release-verification effects. */
    verificationReceiver?: {
        port: number;
        token: string;
    };
    githubIssues?: GitHubIssuesConfig;
}
/** Optional hosted instance of the existing boundary, on the kernel's durable disk.
 * No default authority or ephemeral key is created when configuration is absent. */
export declare function startHostedBoundary(raw: string | undefined, isHalted: () => boolean): Promise<{
    port: number;
    close: () => Promise<void>;
} | undefined>;
