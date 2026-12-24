import { homedir } from "node:os";
import { join } from "node:path";

export interface Config {
  accessToken: string;
  apiVersion: string;
  /** When true, write tools return the request they would send and touch nothing. */
  dryRun: boolean;
  /** Ad accounts the server may touch, e.g. ["act_123"]. Empty means any account the token can see. */
  allowedAccounts: string[];
  auditLogPath: string;
  /** Where creative tags are cached, keyed by image hash. */
  tagCachePath?: string;
  defaultAccountId?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dryRun = (env.POUNCE_DRY_RUN ?? "").toLowerCase() === "true";
  const accessToken = env.META_ACCESS_TOKEN ?? "";
  if (!accessToken && !dryRun) {
    throw new Error(
      "META_ACCESS_TOKEN is not set. Create a system user token with ads_management and ads_read, " +
        "or set POUNCE_DRY_RUN=true to try the server without a Meta account.",
    );
  }
  const allowedAccounts = (env.POUNCE_ALLOWED_ACCOUNTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(normalizeAccountId);

  return {
    accessToken,
    apiVersion: env.META_API_VERSION ?? "v24.0",
    dryRun,
    allowedAccounts,
    auditLogPath: env.POUNCE_AUDIT_LOG ?? join(homedir(), ".pounce", "audit.jsonl"),
    tagCachePath: env.POUNCE_TAG_CACHE ?? join(homedir(), ".pounce", "creative-tags.json"),
    defaultAccountId: env.POUNCE_DEFAULT_ACCOUNT ? normalizeAccountId(env.POUNCE_DEFAULT_ACCOUNT) : undefined,
  };
}

export function normalizeAccountId(id: string): string {
  const trimmed = id.trim();
  return trimmed.startsWith("act_") ? trimmed : `act_${trimmed}`;
}
