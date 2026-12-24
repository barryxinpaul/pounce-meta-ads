import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { round, type Metrics } from "./metrics.js";

/** What a creative shows, in fixed words, so results can be grouped by it. */
export const tagSchema = z.object({
  format: z.enum(["product_shot", "lifestyle", "person_to_camera", "before_after", "text_graphic", "screenshot", "comparison", "meme", "other"]),
  hook_type: z.enum(["problem", "result", "question", "offer", "social_proof", "how_to", "curiosity", "none"]),
  people: z.enum(["none", "one", "several"]),
  text_overlay: z.string().max(300).describe("Words visible in the image, exactly as written. Empty if there are none."),
  main_subject: z.string().max(120),
});
export type Tags = z.infer<typeof tagSchema>;
type Entry = Tags & { tagged_at: string };

export class TagStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly path: string) {}

  async all(): Promise<Record<string, Entry>> {
    try {
      return JSON.parse(await readFile(this.path, "utf8"));
    } catch (err: any) {
      if (err.code === "ENOENT") return {};
      throw new Error(`The tag cache at ${this.path} can't be read. Move or fix it; Pounce won't overwrite it.`);
    }
  }

  /** Writes one at a time through a temporary file, so two calls can't lose each other's tags. */
  save(items: { key: string; tags: Tags }[]): Promise<number> {
    const run = this.queue.then(async () => {
      const data = await this.all();
      for (const i of items) data[i.key] = { ...i.tags, tagged_at: new Date().toISOString() };
      await mkdir(dirname(this.path), { recursive: true });
      await writeFile(`${this.path}.tmp`, JSON.stringify(data, null, 1));
      await rename(`${this.path}.tmp`, this.path);
      return Object.keys(data).length;
    });
    this.queue = run.catch(() => {});
    return run;
  }
}

/** An image is its hash. A video is tagged from its thumbnail and keyed by video ID. */
export function creativeKey(creative: any): { key: string; kind: "image" | "video" } | undefined {
  const spec = creative?.object_story_spec ?? {};
  if (spec.video_data?.video_id) return { key: `video:${spec.video_data.video_id}`, kind: "video" };
  const hash = spec.link_data?.image_hash ?? spec.photo_data?.image_hash ?? spec.link_data?.child_attachments?.[0]?.image_hash ?? creative?.asset_feed_spec?.images?.[0]?.hash;
  return hash ? { key: String(hash), kind: "image" } : undefined;
}

export const DIMENSIONS = ["format", "hook_type", "people"] as const;

/** Adds up spend and results first, then divides, so a tiny ad can't skew a group. */
export function groupByTag(rows: { key?: string; metrics: Metrics }[], tags: Record<string, Tags>, by: (typeof DIMENSIONS)[number]) {
  const groups = new Map<string, { ads: number; creatives: Set<string>; spend: number; revenue: number; purchases: number; leads: number }>();
  let untagged = 0;
  for (const r of rows) {
    const t = r.key ? tags[r.key] : undefined;
    if (!t) {
      untagged++;
      continue;
    }
    const g = groups.get(t[by]) ?? { ads: 0, creatives: new Set<string>(), spend: 0, revenue: 0, purchases: 0, leads: 0 };
    g.ads++;
    g.creatives.add(r.key!);
    for (const k of ["spend", "revenue", "purchases", "leads"] as const) g[k] += r.metrics[k];
    groups.set(t[by], g);
  }
  return {
    untagged_ads: untagged,
    groups: [...groups].map(([value, g]) => ({
      value,
      ads: g.ads,
      creatives: g.creatives.size,
      spend: round(g.spend),
      purchases: g.purchases,
      leads: g.leads,
      roas: g.spend > 0 && g.revenue > 0 ? round(g.revenue / g.spend) : null,
      cost_per_purchase: g.purchases > 0 ? round(g.spend / g.purchases) : null,
      cost_per_lead: g.leads > 0 ? round(g.spend / g.leads) : null,
      ...(g.creatives.size < 3 ? { caution: "Fewer than 3 creatives. Treat this as a hint." } : {}),
    })).sort((a, b) => b.spend - a.spend),
  };
}
