import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MetaClient } from "../meta/client.js";
import { INSIGHT_FIELDS, rank, toMetrics } from "../lib/metrics.js";
import { accountIdArg, datePresetArg, resolveAccount, safe, timeParams } from "./common.js";

const READ = { readOnlyHint: true, openWorldHint: true } as const;

export function registerTrackTools(server: McpServer, client: MetaClient) {
  server.registerTool(
    "list_ad_accounts",
    {
      title: "List ad accounts",
      description: "Lists the Meta ad accounts this token can reach, with currency, timezone and status. Start here.",
      inputSchema: {},
      annotations: READ,
    },
    safe(async () => {
      const rows = await client.getAll("me/adaccounts", {
        fields: "id,name,account_status,currency,timezone_name,amount_spent,business{id,name}",
      });
      const allowed = client.allowedAccounts;
      return rows
        .filter((r: any) => allowed.length === 0 || allowed.includes(r.id))
        .map((r: any) => ({ ...r, active: r.account_status === 1 }));
    }),
  );

  server.registerTool(
    "list_objects",
    {
      title: "List campaigns, ad sets or ads",
      description:
        "Lists campaigns, ad sets or ads in an account (or under one parent), with status, objective and budget. Budgets are in the account's minor currency unit (cents).",
      inputSchema: {
        account_id: accountIdArg,
        level: z.enum(["campaign", "adset", "ad"]),
        parent_id: z.string().optional().describe("Only list children of this campaign or ad set."),
        statuses: z
          .array(z.enum(["ACTIVE", "PAUSED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]))
          .optional()
          .describe("Filter by effective status."),
        limit: z.number().int().min(1).max(1000).default(200),
      },
      annotations: READ,
    },
    safe(async (a) => {
      const edge = { campaign: "campaigns", adset: "adsets", ad: "ads" }[a.level];
      const parent = a.parent_id ?? resolveAccount(client, a.account_id);
      const fields = {
        campaign: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,bid_strategy,created_time",
        adset: "id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget,optimization_goal,billing_event,bid_strategy,targeting,start_time,end_time",
        ad: "id,name,status,effective_status,campaign_id,adset_id,creative{id,name,thumbnail_url}",
      }[a.level];
      return client.getAll(`${parent}/${edge}`, {
        fields,
        filtering: a.statuses ? [{ field: "effective_status", operator: "IN", value: a.statuses }] : undefined,
      }, a.limit);
    }),
  );

  server.registerTool(
    "get_insights",
    {
      title: "Get performance",
      description:
        "Pulls live Meta results (spend, ROAS, cost per purchase, CTR, CPM, frequency, leads) for an account, campaign, ad set or ad, optionally broken down by placement, age, gender, country or device.",
      inputSchema: {
        object_id: z.string().optional().describe("Campaign, ad set, ad or act_ account ID. Defaults to the default account."),
        level: z.enum(["account", "campaign", "adset", "ad"]).default("campaign"),
        date_preset: datePresetArg,
        since: z.string().optional().describe("YYYY-MM-DD"),
        until: z.string().optional().describe("YYYY-MM-DD"),
        breakdowns: z
          .array(z.enum(["publisher_platform", "platform_position", "age", "gender", "country", "device_platform", "impression_device"]))
          .optional(),
        time_increment: z.union([z.literal("all_days"), z.literal("monthly"), z.number().int().min(1).max(90)]).optional()
          .describe("1 for daily rows, 7 for weekly. Omit for one total per row."),
        limit: z.number().int().min(1).max(2000).default(200),
      },
      annotations: READ,
    },
    safe(async (a) => {
      const id = a.object_id?.startsWith("act_") || !a.object_id ? resolveAccount(client, a.object_id) : a.object_id;
      const rows = await client.getAll(`${id}/insights`, {
        level: a.level,
        fields: INSIGHT_FIELDS,
        breakdowns: a.breakdowns?.join(","),
        time_increment: a.time_increment,
        ...timeParams(a),
      }, a.limit);
      return rows.map((r: any) => {
        const { actions, action_values, spend, impressions, clicks, inline_link_clicks, frequency, ...dims } = r;
        return { ...dims, metrics: toMetrics(r) };
      });
    }),
  );

  server.registerTool(
    "rank_ads",
    {
      title: "Rank ads",
      description:
        "Ranks ads by a metric over a window, best first, skipping ads under a minimum spend. Use it to answer 'what are my top ads' or 'what's wasting money'.",
      inputSchema: {
        account_id: accountIdArg,
        campaign_id: z.string().optional().describe("Only rank ads in this campaign."),
        by: z.enum(["spend", "roas", "cost_per_purchase", "ctr", "purchases", "cost_per_lead"]).default("roas"),
        date_preset: datePresetArg,
        since: z.string().optional(),
        until: z.string().optional(),
        min_spend: z.number().min(0).default(20).describe("Skip ads that spent less than this, in account currency."),
        top: z.number().int().min(1).max(200).default(20),
      },
      annotations: READ,
    },
    safe(async (a) => {
      const parent = a.campaign_id ?? resolveAccount(client, a.account_id);
      const rows = await client.getAll(`${parent}/insights`, { level: "ad", fields: INSIGHT_FIELDS, ...timeParams(a) }, 2000);
      const scored = rows
        .map((r: any) => ({ ad_id: r.ad_id, ad_name: r.ad_name, adset_name: r.adset_name, campaign_name: r.campaign_name, metrics: toMetrics(r) }))
        .filter((r) => r.metrics.spend >= a.min_spend);
      const ranked = rank(scored, a.by);
      const totalSpend = scored.reduce((s, r) => s + r.metrics.spend, 0);
      return { ranked_by: a.by, ads_considered: scored.length, total_spend: Math.round(totalSpend * 100) / 100, ads: ranked.slice(0, a.top) };
    }),
  );
}
