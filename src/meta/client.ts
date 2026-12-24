import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Config } from "../config.js";
import { checkWrite } from "./guard.js";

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

  async get<T = any>(path: string, params: Params = {}): Promise<T> {
    const url = new URL(`${this.base}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    return this.request<T>(url.toString(), { method: "GET" });
  }

  /** GET an edge and follow `paging.next` until `limit` rows are collected. */
  async getAll<T = any>(path: string, params: Params = {}, limit = 500): Promise<T[]> {
    const rows: T[] = [];
    let page: any = await this.get(path, { limit: Math.min(limit, 200), ...params });
    while (true) {
      rows.push(...(page.data ?? []));
      const next: string | undefined = page.paging?.next;
      if (!next || rows.length >= limit) break;
      page = await this.request(next, { method: "GET" });
    }
    return rows.slice(0, limit);
  }

  async post<T = any>(path: string, params: Params): Promise<T | DryRunResult> {
    checkWrite({ path, params }, this.config.allowedAccounts);

    if (this.config.dryRun) {
      await this.audit({ path, params, dry_run: true });
      return { dry_run: true, method: "POST", path, params };
    }

    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      body.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    const result = await this.request<T>(`${this.base}/${path.replace(/^\//, "")}`, {
      method: "POST",
      body,
    });
    await this.audit({ path, params: redactLarge(params), result });
    return result;
  }

  private async request<T>(url: string, init: RequestInit, attempt = 0): Promise<T> {
    if (this.config.dryRun && !this.config.accessToken) {
      throw new MetaApiError("Dry-run mode without a token can't read live data. Set META_ACCESS_TOKEN to read.", 0);
    }
    const headers = { Authorization: `Bearer ${this.config.accessToken}` };
    const res = await this.fetchImpl(url, { ...init, headers });
    const json: any = await res.json().catch(() => ({}));

    if (res.ok && !json.error) return json as T;

    const err = json.error ?? {};
    // 4, 17, 32, 613 and 80000-range codes are Meta's rate limits; back off and retry.
    const rateLimited = [4, 17, 32, 613].includes(err.code) || (err.code >= 80000 && err.code < 80100) || res.status === 429;
    if ((rateLimited || res.status >= 500) && attempt < 3) {
      await this.sleep(2 ** attempt * 1000);
      return this.request<T>(url, init, attempt + 1);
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
