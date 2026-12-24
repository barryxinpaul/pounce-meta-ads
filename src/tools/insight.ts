import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MetaClient } from "../meta/client.js";
import { advise } from "../lib/advise.js";
import { checkAds, extractCopy } from "../lib/checks.js";
import { INSIGHT_FIELDS, toMetrics } from "../lib/metrics.js";
import { searchReddit } from "../lib/research.js";
import { AD_FIELDS, accountIdArg, datePresetArg, getByIds, resolveAccount, safe, timeParams } from "./common.js";

const READ = { readOnlyHint: true, openWorldHint: true } as const;

export function registerInsightTools(server: McpServer, client: MetaClient) {
  server.registerTool(
    "preflight_check",
    {
      title: "Pre-launch check",
      description:
        "Checks ads before launch: missing or placeholder copy, copy that doesn't match the copy doc, wrong domains, missing UTMs, broken links, truncated text, missing CTAs and duplicates. Give ad IDs, or an ad set or campaign to check everything in it.",
      inputSchema: {
        ad_ids: z.array(z.string()).optional(),
        parent_id: z.string().optional().describe("An ad set or campaign ID; checks all its ads."),
        expected_domain: z.string().optional().describe("e.g. shop.example.com. Links elsewhere are flagged."),
        require_utms: z.boolean().default(true),
        banned_phrases: z.array(z.string()).optional().describe("Phrases that must not appear, e.g. claims legal ruled out."),
        expected: z
          .array(
            z.object({
              ad_name_contains: z.string(),
              primary_text: z.string().optional(),
              headline: z.string().optional(),
              link: z.string().optional(),
            }),
          )
          .optional()
          .describe("The copy doc: what each ad (matched by name) should say."),
      },
      annotations: READ,
    },
    safe(async (a) => {
      let ads: any[];
      if (a.ad_ids?.length) ads = await getByIds(client, a.ad_ids, AD_FIELDS);
      else if (a.parent_id) ads = await client.getAll(`${a.parent_id}/ads`, { fields: AD_FIELDS }, 1000);
      else throw new Error("Give ad_ids or parent_id.");
      const issues = checkAds(ads, a);
      const errors = issues.filter((i) => i.severity === "error").length;
      return {
        ads_checked: ads.length,
        errors,
        warnings: issues.length - errors,
        verdict: errors === 0 ? "No blocking issues found." : `${errors} blocking issue(s); fix before turning these on.`,
        issues,
      };
    }),
  );

  server.registerTool(
    "creative_report",
    {
      title: "Creative report",
      description:
        "Joins each ad's results to what the creative says and shows: primary text, opening hook, headline, CTA, format and thumbnail. Use it to find which hooks, angles and formats win. The model does the pattern-finding; this returns the evidence.",
      inputSchema: {
        account_id: accountIdArg,
        campaign_id: z.string().optional(),
        date_preset: datePresetArg,
        since: z.string().optional(),
        until: z.string().optional(),
        min_spend: z.number().min(0).default(50),
        top: z.number().int().min(1).max(200).default(40),
      },
      annotations: READ,
    },
    safe(async (a) => {
      const parent = a.campaign_id ?? resolveAccount(client, a.account_id);
      const rows = await client.getAll(`${parent}/insights`, { level: "ad", fields: INSIGHT_FIELDS, ...timeParams(a) }, 2000);
      const withSpend = rows
        .map((r: any) => ({ ad_id: r.ad_id as string, ad_name: r.ad_name, metrics: toMetrics(r) }))
        .filter((r) => r.metrics.spend >= a.min_spend)
        .sort((x, y) => y.metrics.spend - x.metrics.spend)
        .slice(0, a.top);
      const ads = await getByIds(client, withSpend.map((r) => r.ad_id), AD_FIELDS);
      const byId = new Map(ads.map((ad) => [ad.id, ad]));
      return withSpend.map((r) => {
        const ad = byId.get(r.ad_id);
        const copy = extractCopy(ad?.creative);
        const spec = ad?.creative?.object_story_spec ?? {};
        const format = spec.video_data ? "video" : spec.link_data?.child_attachments ? "carousel" : ad?.creative?.asset_feed_spec ? "dynamic" : "image";
        const first = copy.primary_texts[0] ?? "";
        return {
          ...r,
          format,
          hook: first.split(/(?<=[.!?])\s|\n/)[0]?.slice(0, 140) ?? "",
          primary_text: first,
          headline: copy.headlines[0],
          cta: copy.cta,
          thumbnail_url: ad?.creative?.thumbnail_url ?? ad?.creative?.image_url,
        };
      });
    }),
  );

  server.registerTool(
    "recommend_actions",
    {
      title: "Recommend actions",
      description:
        "Says what to scale, pause, refresh or leave alone against your targets, with the numbers behind each call. Recommends only; use pause to act, and change budgets yourself.",
      inputSchema: {
        account_id: accountIdArg,
        level: z.enum(["campaign", "adset", "ad"]).default("adset"),
        date_preset: datePresetArg,
        since: z.string().optional(),
        until: z.string().optional(),
        target_roas: z.number().positive().optional(),
        target_cpa: z.number().positive().optional(),
        min_spend: z.number().min(0).optional().describe("Default: 2x target CPA, or 50."),
        max_frequency: z.number().positive().optional().describe("Default 3.5."),
      },
      annotations: READ,
    },
    safe(async (a) => {
      if (!a.target_roas && !a.target_cpa) throw new Error("Give target_roas or target_cpa so the advice has a bar to measure against.");
      const acct = resolveAccount(client, a.account_id);
      const rows = await client.getAll(`${acct}/insights`, { level: a.level, fields: INSIGHT_FIELDS, ...timeParams(a) }, 2000);
      const idKey = `${a.level}_id`;
      const nameKey = `${a.level}_name`;
      const advice = advise(
        rows.map((r: any) => ({ id: r[idKey], name: r[nameKey], metrics: toMetrics(r) })),
        a,
      );
      const counts = advice.reduce<Record<string, number>>((c, x) => ({ ...c, [x.action]: (c[x.action] ?? 0) + 1 }), {});
      return { level: a.level, counts, advice };
    }),
  );

  server.registerTool(
    "research_reddit",
    {
      title: "Customer research (Reddit)",
      description:
        "Collects real customer language from Reddit posts and comments about a product, category or problem, each with a link back. Group the quotes into patterns (objections, desires, words people use) and cite the links.",
      inputSchema: {
        query: z.string().describe('e.g. "standing desk too expensive" or a brand name.'),
        subreddit: z.string().optional(),
        include_comments: z.boolean().default(true),
        limit: z.number().int().min(1).max(50).default(15).describe("Posts to read."),
        time: z.enum(["week", "month", "year", "all"]).default("year"),
      },
      annotations: READ,
    },
    safe(async (a) => {
      const quotes = await searchReddit(a.query, a);
      return { query: a.query, quote_count: quotes.length, quotes };
    }),
  );
}
