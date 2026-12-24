import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Config } from "../config.js";
import { checkAccount, checkWrite, GuardError, parsePath } from "./guard.js";

export type Fetch = typeof fetch;

export class MetaApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: number,
    public readonly subcode?: number,
    public readonly fbtraceId?: string,
  ) {
    super(message);
    this.name = "MetaApiError";
  }
}

export interface DryRunResult {
  dry_run: true;
  method: "POST";
  path: string;
  params: Record<string, unknown>;
}

type Params = Record<string, unknown>;

/** Small Graph API client: retries on rate limits, follows pagination, guards and logs every write. */
export class MetaClient {
  private readonly base: string;
  /** Object ID → the account that owns it, so each object is looked up once. */
  private readonly owners = new Map<string, string>();

  constructor(
    private readonly config: Config,
    private readonly fetchImpl: Fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.base = `https://graph.facebook.com/${config.apiVersion}`;
  }

  get dryRun(): boolean {
    return this.config.dryRun;
  }

  get allowedAccounts(): string[] {
    return this.config.allowedAccounts;
  }

  get defaultAccountId(): string | undefined {
    return this.config.defaultAccountId;
  }

  /** Refuses any object that isn't in an allowed account. Meta is asked once per object. */
  async checkOwner(id: string): Promise<void> {
    if (this.config.allowedAccounts.length === 0) return;
    if (id.startsWith("act_")) return checkAccount(id, this.config.allowedAccounts);
    let owner = this.owners.get(id);
    if (!owner) {
      const res = await this.fetchJson<any>(`${this.base}/${parsePath(id)[0]}?fields=account_id`, { method: "GET" }).catch((err) => {
        if (err instanceof MetaApiError && err.code !== 100) throw err;
        return {};
      });
      if (!res.account_id) throw new GuardError(`Pounce couldn't confirm which ad account ${id} belongs to, so it left it alone.`);
      owner = `act_${String(res.account_id).replace(/^act_/, "")}`;
      this.owners.set(id, owner);
    }
    checkAccount(owner, this.config.allowedAccounts);
  }

  async get<T = any>(path: string, params: Params = {}): Promise<T> {
    if (path !== "" && path !== "search" && !path.startsWith("me/")) await this.checkOwner(parsePath(path)[0]);
    const url = new URL(`${this.base}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    return this.fetchJson<T>(url.toString(), { method: "GET" });
  }

  /** GET an edge and follow `paging.next` until `limit` rows are collected. */
  async getAll<T = any>(path: string, params: Params = {}, limit = 500): Promise<T[]> {
    const rows: T[] = [];
    let page: any = await this.get(path, { limit: Math.min(limit, 200), ...params });
    while (true) {
      rows.push(...(page.data ?? []));
      const next: string | undefined = page.paging?.next;
      if (!next || rows.length >= limit) break;
      page = await this.fetchJson(next, { method: "GET" });
    }
    return rows.slice(0, limit);
  }

  async post<T = any>(path: string, params: Params): Promise<T | DryRunResult> {
    checkWrite({ path, params }, this.config.allowedAccounts);
    // Without a token a dry run can't look anything up, and it sends nothing either.
    if (!this.config.dryRun || this.config.accessToken) {
      const touched = [parsePath(path)[0], params.adset_id, params.campaign_id].filter((x): x is string => typeof x === "string");
      for (const id of touched) await this.checkOwner(id);
    }

    if (this.config.dryRun) {
      await this.audit({ path, params, dry_run: true });
      return { dry_run: true, method: "POST", path, params };
    }

    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      body.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    const result = await this.fetchJson<T>(`${this.base}/${path.replace(/^\//, "")}`, {
      method: "POST",
      body,
    });
    await this.audit({ path, params: redactLarge(params), result });
    return result;
  }

  private async fetchJson<T>(url: string, init: RequestInit, attempt = 0): Promise<T> {
    if (this.config.dryRun && !this.config.accessToken) {
      throw new MetaApiError("Dry-run mode without a token can't read live data. Set META_ACCESS_TOKEN to read.", 0);
    }
    if (new URL(url).host !== "graph.facebook.com") throw new MetaApiError(`Refused to send the token to an unexpected host (${new URL(url).host}).`, 0);
    const headers = { Authorization: `Bearer ${this.config.accessToken}` };
    const res = await this.fetchImpl(url, { ...init, headers });
    const json: any = await res.json().catch(() => ({}));

    if (res.ok && !json.error) return json as T;

    const err = json.error ?? {};
    // 4, 17, 32, 613 and 80000-range codes are Meta's rate limits; back off and retry.
    const rateLimited = [4, 17, 32, 613].includes(err.code) || (err.code >= 80000 && err.code < 80100) || res.status === 429;
    // A create that failed with a server error may still have gone through, so only reads are repeated then.
    const safeToRepeat = rateLimited || (res.status >= 500 && init.method === "GET");
    if (safeToRepeat && attempt < 3) {
      await this.sleep(2 ** attempt * 1000);
      return this.fetchJson<T>(url, init, attempt + 1);
    }
    throw new MetaApiError(
      err.error_user_msg || err.message || `Meta API returned ${res.status}`,
      res.status,
      err.code,
      err.error_subcode,
      err.fbtrace_id,
    );
  }

  private async audit(entry: Record<string, unknown>): Promise<void> {
    try {
      await mkdir(dirname(this.config.auditLogPath), { recursive: true });
      await appendFile(this.config.auditLogPath, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
    } catch {
      // The audit log is best-effort; a write that reached Meta shouldn't fail because of it.
    }
  }
}

function redactLarge(params: Params): Params {
  const out: Params = {};
  for (const [k, v] of Object.entries(params)) {
    out[k] = typeof v === "string" && v.length > 500 ? `<${v.length} chars>` : v;
  }
  return out;
}

export function isDryRun(x: unknown): x is DryRunResult {
  return typeof x === "object" && x !== null && (x as DryRunResult).dry_run === true;
}
