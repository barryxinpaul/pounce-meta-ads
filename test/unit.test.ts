import { describe, expect, it } from "vitest";
import { advise } from "../src/lib/advise.js";
import { checkAds } from "../src/lib/checks.js";
import { rank, toMetrics } from "../src/lib/metrics.js";
import { checkWrite, GuardError } from "../src/meta/guard.js";
import { relinkSpec } from "../src/tools/edit.js";

describe("guard", () => {
  const allow = (path: string, params: Record<string, unknown>, accounts: string[] = []) => () =>
    checkWrite({ path, params }, accounts);

  it("allows paused creates", () => {
    expect(allow("act_1/campaigns", { name: "x", status: "PAUSED" })).not.toThrow();
    expect(allow("act_1/adcreatives", { name: "x" })).not.toThrow();
    expect(allow("123/copies", { status_option: "PAUSED" })).not.toThrow();
  });
  it("blocks anything that would go live", () => {
    expect(allow("act_1/ads", { status: "ACTIVE" })).toThrow(GuardError);
    expect(allow("act_1/ads", { name: "no status" })).toThrow(GuardError);
    expect(allow("123", { status: "ACTIVE" })).toThrow(GuardError);
    expect(allow("123/copies", { status_option: "ACTIVE" })).toThrow(GuardError);
    expect(allow("123/copies", {})).toThrow(GuardError);
  });
  it("blocks budget changes on existing objects", () => {
    expect(allow("123", { daily_budget: 999999 })).toThrow(/budget/);
    expect(allow("123", { bid_amount: 5 })).toThrow(GuardError);
  });
  it("blocks unknown edges and other accounts", () => {
    expect(allow("act_1/users", {})).toThrow(GuardError);
    expect(allow("act_2/campaigns", { status: "PAUSED" }, ["act_1"])).toThrow(/ALLOWED/);
  });
});

describe("metrics", () => {
  it("takes one purchase type instead of summing duplicates", () => {
    const m = toMetrics({
      spend: "100",
      impressions: "10000",
      inline_link_clicks: "150",
      actions: [
        { action_type: "omni_purchase", value: "5" },
        { action_type: "purchase", value: "5" },
        { action_type: "offsite_conversion.fb_pixel_purchase", value: "5" },
      ],
      action_values: [{ action_type: "omni_purchase", value: "400" }],
    });
    expect(m.purchases).toBe(5);
    expect(m.roas).toBe(4);
    expect(m.cost_per_purchase).toBe(20);
    expect(m.ctr).toBe(1.5);
    expect(m.cpm).toBe(10);
  });
  it("ranks cost metrics ascending with nulls last", () => {
    const rows = [
      { id: "a", metrics: toMetrics({ spend: "50", actions: [{ action_type: "purchase", value: "1" }] }) },
      { id: "b", metrics: toMetrics({ spend: "50" }) },
      { id: "c", metrics: toMetrics({ spend: "50", actions: [{ action_type: "purchase", value: "5" }] }) },
    ];
    expect(rank(rows, "cost_per_purchase").map((r) => r.id)).toEqual(["c", "a", "b"]);
  });
});

const ad = (id: string, name: string, link_data: any, extra: any = {}) => ({
  id,
  name,
  adset_id: "as1",
  effective_status: "PAUSED",
  creative: { id: extra.creative_id ?? `cr_${id}`, object_story_spec: { page_id: "p", link_data }, url_tags: extra.url_tags },
});

describe("preflight checks", () => {
  const good = { message: "Real copy.", name: "Headline", link: "https://shop.example.com/p?utm_source=meta&utm_medium=paid&utm_campaign=x", call_to_action: { type: "SHOP_NOW" } };

  it("passes clean ads", () => {
    expect(checkAds([ad("1", "Hook A 9x16", good)], { expected_domain: "example.com" })).toEqual([]);
  });
  it("accepts UTMs from url_tags", () => {
    const issues = checkAds([ad("1", "A", { ...good, link: "https://shop.example.com/p" }, { url_tags: "utm_source=meta&utm_medium=paid&utm_campaign=x" })]);
    expect(issues).toEqual([]);
  });
  it("flags placeholders, wrong domain, missing UTMs and copy mismatches", () => {
    const issues = checkAds(
      [ad("1", "Hook A 9x16", { ...good, message: "TODO write copy", link: "https://competitor.com/p" })],
      { expected_domain: "example.com", expected: [{ ad_name_contains: "hook a", primary_text: "Real copy." }] },
    );
    const rules = issues.map((i) => i.rule);
    expect(rules).toContain("placeholder_text");
    expect(rules).toContain("wrong_domain");
    expect(rules).toContain("missing_utms");
    expect(rules).toContain("copy_mismatch");
  });
  it("flags duplicates in the same ad set", () => {
    const issues = checkAds([ad("1", "A", good, { creative_id: "c" }), ad("2", "B", good, { creative_id: "c" })]);
    expect(issues.map((i) => i.rule)).toEqual(["duplicate_ad"]);
  });
});

describe("advise", () => {
  const row = (id: string, spend: string, purchases: string, revenue: string, frequency = "1.5") => ({
    id,
    name: id,
    metrics: toMetrics({
      spend,
      frequency,
      actions: [{ action_type: "purchase", value: purchases }],
      action_values: [{ action_type: "purchase", value: revenue }],
    }),
  });

  it("pauses losers, scales winners, skips small spend", () => {
    const out = advise(
      [row("winner", "500", "25", "2500"), row("loser", "500", "2", "200"), row("tiny", "10", "0", "0"), row("tired", "500", "10", "1500", "5")],
      { target_roas: 3 },
    );
    const byId = Object.fromEntries(out.map((a) => [a.id, a.action]));
    expect(byId).toEqual({ winner: "scale", loser: "pause", tired: "refresh_creative" });
    expect(out[0].action).toBe("pause");
  });
});

describe("relinkSpec", () => {
  it("rewrites the link and CTA link without touching the original", () => {
    const spec = { link_data: { link: "https://old.com/a", call_to_action: { type: "SHOP_NOW", value: { link: "https://old.com/a" } } } };
    const out = relinkSpec(spec, (l) => l.replace("old.com", "new.com"));
    expect(out.link_data.link).toBe("https://new.com/a");
    expect(out.link_data.call_to_action.value.link).toBe("https://new.com/a");
    expect(spec.link_data.link).toBe("https://old.com/a");
  });
});
