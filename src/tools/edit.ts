import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isDryRun, type MetaClient } from "../meta/client.js";
import { AD_FIELDS, getByIds, safe } from "./common.js";

const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

/** Rewrites every link in a creative's story spec, keeping everything else. */
export function relinkSpec(spec: any, rewrite: (link: string) => string): any {
  const s = structuredClone(spec);
  const ld = s.link_data;
  if (ld) {
    if (ld.link) ld.link = rewrite(ld.link);
    if (ld.call_to_action?.value?.link) ld.call_to_action.value.link = rewrite(ld.call_to_action.value.link);
    for (const c of ld.child_attachments ?? []) if (c.link) c.link = rewrite(c.link);
  }
  const vd = s.video_data;
  if (vd?.call_to_action?.value?.link) vd.call_to_action.value.link = rewrite(vd.call_to_action.value.link);
  return s;
}

export function registerEditTools(server: McpServer, client: MetaClient) {
  server.registerTool(
    "pause",
    {
      title: "Pause",
      description: "Pauses campaigns, ad sets or ads. This is the only status change Pounce makes; turning things on is left to you in Ads Manager.",
      inputSchema: { ids: z.array(z.string()).min(1).max(200) },
      annotations: EDIT,
    },
    safe(async (a) => {
      const results = [];
      for (const id of a.ids) results.push({ id, result: await client.post(id, { status: "PAUSED" }) });
      return results;
    }),
  );

  server.registerTool(
    "rename",
    {
      title: "Rename",
      description: "Renames campaigns, ad sets or ads in bulk, e.g. to apply a naming convention.",
      inputSchema: { items: z.array(z.object({ id: z.string(), name: z.string() })).min(1).max(500) },
      annotations: EDIT,
    },
    safe(async (a) => {
      const results = [];
      for (const item of a.items) results.push({ ...item, result: await client.post(item.id, { name: item.name }) });
      return results;
    }),
  );

  server.registerTool(
    "bulk_update_links",
    {
      title: "Bulk update links and UTMs",
      description:
        "Changes the destination URL or UTM tags on many ads. Meta creatives can't be edited, so this builds a new creative per ad with the change and swaps it in. Ad IDs, names and delivery stay the same, but a live ad re-enters review.",
      inputSchema: {
        ad_ids: z.array(z.string()).min(1).max(300),
        url_tags: z.string().optional().describe("Replaces the UTM string, e.g. utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}"),
        find: z.string().optional().describe("Text to find in each link, e.g. an old domain or path."),
        replace: z.string().optional().describe("What to put in its place."),
      },
      annotations: { ...EDIT, destructiveHint: true },
    },
    safe(async (a) => {
      if (!a.url_tags && !(a.find && a.replace !== undefined)) throw new Error("Give url_tags, or find and replace.");
      const ads = await getByIds(client, a.ad_ids, AD_FIELDS + ",account_id");
      const results = [];
      for (const ad of ads) {
        const old = ad.creative;
        if (!old?.object_story_spec) {
          results.push({ ad_id: ad.id, skipped: "Creative has no editable story spec (e.g. a post ID or dynamic creative)." });
          continue;
        }
        const spec = a.find ? relinkSpec(old.object_story_spec, (l) => l.split(a.find!).join(a.replace!)) : old.object_story_spec;
        const created: any = await client.post(`act_${ad.account_id}/adcreatives`, {
          name: `${old.name ?? ad.name} (links updated)`,
          object_story_spec: spec,
          url_tags: a.url_tags ?? old.url_tags,
        });
        const newId = isDryRun(created) ? "<new creative id>" : created.id;
        const swap = await client.post(ad.id, { creative: { creative_id: newId } });
        results.push({ ad_id: ad.id, ad_name: ad.name, old_creative_id: old.id, new_creative_id: newId, ...(isDryRun(swap) ? { dry_run: [created, swap] } : {}) });
      }
      return results;
    }),
  );
}
