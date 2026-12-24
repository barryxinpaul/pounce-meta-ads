/** Turns Meta's raw insights rows (with their `actions` arrays) into flat, comparable numbers. */

export interface InsightRow {
  [key: string]: unknown;
  spend?: string;
  impressions?: string;
  clicks?: string;
  inline_link_clicks?: string;
  frequency?: string;
  actions?: { action_type: string; value: string }[];
  action_values?: { action_type: string; value: string }[];
}

export interface Metrics {
  spend: number;
  impressions: number;
  link_clicks: number;
  ctr: number | null; // link CTR, %
  cpm: number | null;
  frequency: number | null;
  purchases: number;
  revenue: number;
  roas: number | null;
  cost_per_purchase: number | null;
  leads: number;
  cost_per_lead: number | null;
}

// Meta reports the same purchase under several action types; take the first one present, never sum them.
const PURCHASE_TYPES = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"];
const LEAD_TYPES = ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead"];

function pick(list: { action_type: string; value: string }[] | undefined, types: string[]): number {
  if (!list) return 0;
  for (const t of types) {
    const hit = list.find((a) => a.action_type === t);
    if (hit) return Number(hit.value) || 0;
  }
  return 0;
}

const num = (v: unknown) => (v === undefined || v === null || v === "" ? 0 : Number(v) || 0);
const ratio = (a: number, b: number) => (b > 0 ? round(a / b) : null);
export const round = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;

export function toMetrics(row: InsightRow): Metrics {
  const spend = num(row.spend);
  const impressions = num(row.impressions);
  const linkClicks = num(row.inline_link_clicks ?? row.clicks);
  const purchases = pick(row.actions, PURCHASE_TYPES);
  const revenue = pick(row.action_values, PURCHASE_TYPES);
  const leads = pick(row.actions, LEAD_TYPES);
  return {
    spend: round(spend),
    impressions,
    link_clicks: linkClicks,
    ctr: impressions > 0 ? round((linkClicks / impressions) * 100) : null,
    cpm: impressions > 0 ? round((spend / impressions) * 1000) : null,
    frequency: row.frequency ? round(num(row.frequency)) : null,
    purchases,
    revenue: round(revenue),
    roas: ratio(revenue, spend),
    cost_per_purchase: ratio(spend, purchases),
    leads,
    cost_per_lead: ratio(spend, leads),
  };
}

export const INSIGHT_FIELDS = [
  "campaign_id",
  "campaign_name",
  "adset_id",
  "adset_name",
  "ad_id",
  "ad_name",
  "spend",
  "impressions",
  "clicks",
  "inline_link_clicks",
  "frequency",
  "actions",
  "action_values",
].join(",");

export type RankMetric = "spend" | "roas" | "cost_per_purchase" | "ctr" | "purchases" | "cost_per_lead";

/** Sorts rows best-first. Cost metrics sort ascending; nulls go last either way. */
export function rank<T extends { metrics: Metrics }>(rows: T[], by: RankMetric): T[] {
  const ascending = by === "cost_per_purchase" || by === "cost_per_lead";
  return [...rows].sort((a, b) => {
    const x = a.metrics[by];
    const y = b.metrics[by];
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return ascending ? x - y : y - x;
  });
}
