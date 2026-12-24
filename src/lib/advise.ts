import type { Metrics } from "./metrics.js";

/**
 * Rule-based recommendations. The model explains and prioritises them; the rules make sure the
 * numbers behind each call are real and the same every time.
 */

export interface AdviceTargets {
  target_roas?: number;
  target_cpa?: number;
  /** Ignore anything that hasn't spent at least this much; small samples lie. */
  min_spend?: number;
  max_frequency?: number;
}

export interface Advice {
  id: string;
  name: string;
  action: "scale" | "pause" | "refresh_creative" | "watch";
  reason: string;
  metrics: Metrics;
}

export function advise(rows: { id: string; name: string; metrics: Metrics }[], t: AdviceTargets): Advice[] {
  const minSpend = t.min_spend ?? (t.target_cpa ? t.target_cpa * 2 : 50);
  const maxFreq = t.max_frequency ?? 3.5;
  const out: Advice[] = [];

  for (const r of rows) {
    const m = r.metrics;
    const push = (action: Advice["action"], reason: string) => out.push({ id: r.id, name: r.name, action, reason, metrics: m });

    if (m.spend < minSpend) {
      continue;
    }
    if (t.target_cpa && m.purchases === 0 && m.leads === 0 && m.spend >= t.target_cpa * 2) {
      push("pause", `Spent ${m.spend} with no conversions, over 2x the ${t.target_cpa} target CPA.`);
      continue;
    }
    if (t.target_roas && m.roas !== null && m.roas < t.target_roas * 0.6) {
      push("pause", `ROAS ${m.roas} is under 60% of the ${t.target_roas} target.`);
      continue;
    }
    const cpa = m.cost_per_purchase ?? m.cost_per_lead;
    if (t.target_cpa && cpa !== null && cpa > t.target_cpa * 1.5) {
      push("pause", `Cost per result ${cpa} is over 1.5x the ${t.target_cpa} target.`);
      continue;
    }
    const beatsRoas = t.target_roas !== undefined && m.roas !== null && m.roas >= t.target_roas * 1.2;
    const beatsCpa = t.target_cpa !== undefined && cpa !== null && cpa <= t.target_cpa * 0.8;
    if (m.frequency !== null && m.frequency > maxFreq) {
      push("refresh_creative", `Frequency ${m.frequency} is above ${maxFreq}; the audience is seeing it too often.`);
      continue;
    }
    if (beatsRoas || beatsCpa) {
      push("scale", beatsRoas ? `ROAS ${m.roas} beats the ${t.target_roas} target by 20%+.` : `Cost per result ${cpa} is 20%+ under target.`);
      continue;
    }
    push("watch", "Within range of target; leave it running.");
  }
  const order = { pause: 0, scale: 1, refresh_creative: 2, watch: 3 };
  return out.sort((a, b) => order[a.action] - order[b.action] || b.metrics.spend - a.metrics.spend);
}
