import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { normalizeAccountId } from "../config.js";
import { checkAccount, GuardError, parsePath } from "../meta/guard.js";
import { MetaApiError, type MetaClient } from "../meta/client.js";

export function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export function fail(err: unknown): CallToolResult {
  let message: string;
  if (err instanceof GuardError) message = `Blocked by Pounce's safety rules: ${err.message}`;
  else if (err instanceof MetaApiError)
    message = `Meta API error${err.code ? ` ${err.code}` : ""}${err.subcode ? `/${err.subcode}` : ""}: ${err.message}${
      err.fbtraceId ? ` (fbtrace_id ${err.fbtraceId})` : ""
    }`;
  else message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Wraps a handler so thrown errors come back to the model as readable tool errors. */
export function safe<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return ok(await fn(args));
    } catch (err) {
      return fail(err);
    }
  };
}

export function resolveAccount(client: MetaClient, accountId?: string): string {
  const id = accountId ? normalizeAccountId(accountId) : client.defaultAccountId;
  if (!id) throw new Error("No account_id given and POUNCE_DEFAULT_ACCOUNT is not set. Call list_ad_accounts first.");
  if (client.allowedAccounts.length > 0 && !client.allowedAccounts.includes(id)) {
    throw new GuardError(`${id} is not in POUNCE_ALLOWED_ACCOUNTS.`);
  }
  return id;
}

export const accountIdArg = z
  .string()
  .optional()
  .describe("Ad account ID, with or without the act_ prefix. Defaults to POUNCE_DEFAULT_ACCOUNT.");

export const datePresetArg = z
  .enum(["today", "yesterday", "last_3d", "last_7d", "last_14d", "last_28d", "last_30d", "last_90d", "this_month", "last_month", "maximum"])
  .default("last_30d")
  .describe("Reporting window. Ignored if since and until are given.");

export const AD_FIELDS =
  "id,name,status,effective_status,adset_id,campaign_id,creative{id,name,body,title,url_tags,object_story_spec,asset_feed_spec,thumbnail_url,image_url}";

export function timeParams(args: { date_preset?: string; since?: string; until?: string }) {
  return args.since && args.until
    ? { time_range: { since: args.since, until: args.until } }
    : { date_preset: args.date_preset ?? "last_30d" };
}

/** Fetch up to 50 objects per call with the ?ids= batch read. */
export async function getByIds(client: MetaClient, ids: string[], fields: string): Promise<any[]> {
  const out: any[] = [];
  const withOwner = /(^|,)account_id(,|$)/.test(fields) ? fields : `${fields},account_id`;
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    for (const id of chunk) if (parsePath(id).length !== 1) throw new GuardError(`"${id}" isn't an object ID.`);
    const res = await client.get<Record<string, any>>("", { ids: chunk.join(","), fields: withOwner });
    for (const id of chunk) {
      if (!res[id]) continue;
      if (client.allowedAccounts.length > 0) checkAccount(`act_${String(res[id].account_id).replace(/^act_/, "")}`, client.allowedAccounts);
      out.push(res[id]);
    }
  }
  return out;
}
