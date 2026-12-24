import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { z } from "zod";
import { isDryRun, type MetaClient } from "../meta/client.js";
import { accountIdArg, resolveAccount, safe } from "./common.js";

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;

export const adSpecSchema = z.object({
  adset_id: z.string(),
  name: z.string(),
  page_id: z.string().describe("Facebook Page the ad runs from."),
  instagram_user_id: z.string().optional().describe("Instagram account to run as, if not the Page's default."),
  image_hash: z.string().optional().describe("From upload_image. Use this or video_id."),
  video_id: z.string().optional().describe("From upload_video."),
  thumbnail_url: z.string().optional().describe("Required with video_id unless thumbnail_image_hash is given."),
  thumbnail_image_hash: z.string().optional(),
  primary_text: z.string(),
  headline: z.string().optional(),
  description: z.string().optional(),
  link: z.string().url(),
  cta: z.string().default("LEARN_MORE").describe("Meta CTA type, e.g. SHOP_NOW, LEARN_MORE, SIGN_UP, ORDER_NOW, GET_OFFER."),
  url_tags: z.string().optional().describe("UTM string appended to the link, e.g. utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}"),
});
export type AdSpec = z.infer<typeof adSpecSchema>;

export function buildCreative(spec: AdSpec) {
  if (!spec.image_hash && !spec.video_id) throw new Error(`"${spec.name}": give image_hash or video_id.`);
  const cta = { type: spec.cta, value: { link: spec.link } };
  const object_story_spec: Record<string, unknown> = { page_id: spec.page_id };
  if (spec.instagram_user_id) object_story_spec.instagram_user_id = spec.instagram_user_id;

  if (spec.video_id) {
    if (!spec.thumbnail_url && !spec.thumbnail_image_hash) throw new Error(`"${spec.name}": video ads need a thumbnail.`);
    object_story_spec.video_data = {
      video_id: spec.video_id,
      ...(spec.thumbnail_image_hash ? { image_hash: spec.thumbnail_image_hash } : { image_url: spec.thumbnail_url }),
      message: spec.primary_text,
      title: spec.headline,
      link_description: spec.description,
      call_to_action: cta,
    };
  } else {
    object_story_spec.link_data = {
      image_hash: spec.image_hash,
      link: spec.link,
      message: spec.primary_text,
      name: spec.headline,
      description: spec.description,
      call_to_action: cta,
    };
  }
  return { name: `${spec.name} creative`, object_story_spec, url_tags: spec.url_tags };
}

export async function createAd(client: MetaClient, accountId: string, spec: AdSpec) {
  const creative = await client.post<{ id: string }>(`${accountId}/adcreatives`, buildCreative(spec));
  const creativeId = isDryRun(creative) ? "<creative_id from previous step>" : creative.id;
  const ad = await client.post<{ id: string }>(`${accountId}/ads`, {
    name: spec.name,
    adset_id: spec.adset_id,
    creative: { creative_id: creativeId },
    status: "PAUSED",
  });
  if (isDryRun(ad)) return { name: spec.name, dry_run: true, requests: [creative, ad] };
  return { name: spec.name, ad_id: ad.id, creative_id: creativeId, status: "PAUSED" };
}

export function registerBuildTools(server: McpServer, client: MetaClient) {
  server.registerTool(
    "create_campaign",
    {
      title: "Create campaign (paused)",
      description: "Creates a campaign. It is always created PAUSED. Budgets are in minor currency units (2500 = $25.00).",
      inputSchema: {
        account_id: accountIdArg,
        name: z.string(),
        objective: z.enum(["OUTCOME_SALES", "OUTCOME_LEADS", "OUTCOME_TRAFFIC", "OUTCOME_ENGAGEMENT", "OUTCOME_AWARENESS", "OUTCOME_APP_PROMOTION"]),
        special_ad_categories: z
          .array(z.enum(["NONE", "HOUSING", "EMPLOYMENT", "FINANCIAL_PRODUCTS_SERVICES", "ISSUES_ELECTIONS_POLITICS"]))
          .default([])
          .describe("Required by Meta for housing, jobs, credit and political ads."),
        daily_budget: z.number().int().positive().optional().describe("Set for campaign budget (Advantage+ budget); leave empty to budget per ad set."),
        bid_strategy: z.enum(["LOWEST_COST_WITHOUT_CAP", "LOWEST_COST_WITH_BID_CAP", "COST_CAP", "LOWEST_COST_WITH_MIN_ROAS"]).optional(),
      },
      annotations: WRITE,
    },
    safe(async (a) => {
      const acct = resolveAccount(client, a.account_id);
      const cats = a.special_ad_categories.filter((c) => c !== "NONE");
      const res = await client.post(`${acct}/campaigns`, {
        name: a.name,
        objective: a.objective,
        special_ad_categories: cats,
        status: "PAUSED",
        daily_budget: a.daily_budget,
        bid_strategy: a.bid_strategy,
        // Meta requires this flag when the budget lives on the ad sets.
        is_adset_budget_sharing_enabled: a.daily_budget ? undefined : false,
      });
      return isDryRun(res) ? res : { ...res, status: "PAUSED" };
    }),
  );

  server.registerTool(
    "create_adset",
    {
      title: "Create ad set (paused)",
      description:
        "Creates an ad set in a campaign, always PAUSED. To match an existing ad set's targeting and settings, use duplicate instead.",
      inputSchema: {
        account_id: accountIdArg,
        campaign_id: z.string(),
        name: z.string(),
        daily_budget: z.number().int().positive().optional().describe("Minor currency units. Omit if the campaign has its own budget."),
        optimization_goal: z.string().default("OFFSITE_CONVERSIONS").describe("e.g. OFFSITE_CONVERSIONS, LINK_CLICKS, LEAD_GENERATION, REACH."),
        billing_event: z.string().default("IMPRESSIONS"),
        bid_strategy: z.string().default("LOWEST_COST_WITHOUT_CAP"),
        targeting: z
          .record(z.any())
          .default({ geo_locations: { countries: ["US"] }, age_min: 18 })
          .describe("Meta targeting spec. Use search_targeting to find interest IDs."),
        promoted_object: z
          .record(z.any())
          .optional()
          .describe('For conversion goals, e.g. {"pixel_id":"123","custom_event_type":"PURCHASE"}.'),
        start_time: z.string().optional().describe("ISO 8601. Defaults to now."),
      },
      annotations: WRITE,
    },
    safe(async (a) => {
      const acct = resolveAccount(client, a.account_id);
      return client.post(`${acct}/adsets`, { ...a, account_id: undefined, status: "PAUSED" });
    }),
  );

  server.registerTool(
    "duplicate",
    {
      title: "Duplicate (paused)",
      description:
        "Copies a campaign, ad set or ad, settings and all, as a PAUSED copy. Use it to reuse a live ad set's targeting or to clone a campaign into a new test.",
      inputSchema: {
        object_id: z.string(),
        deep_copy: z.boolean().default(true).describe("Also copy children (ad sets and ads)."),
        rename_suffix: z.string().default(" - copy"),
        into_adset_id: z.string().optional().describe("For ads: the ad set to copy into."),
        into_campaign_id: z.string().optional().describe("For ad sets: the campaign to copy into."),
      },
      annotations: WRITE,
    },
    safe(async (a) =>
      client.post(`${a.object_id}/copies`, {
        deep_copy: a.deep_copy,
        status_option: "PAUSED",
        rename_options: { rename_suffix: a.rename_suffix },
        adset_id: a.into_adset_id,
        campaign_id: a.into_campaign_id,
      }),
    ),
  );

  server.registerTool(
    "upload_image",
    {
      title: "Upload image",
      description: "Uploads an image from a local file path or a public URL to the ad account's image library. Returns the image_hash for create_ad.",
      inputSchema: {
        account_id: accountIdArg,
        file_path: z.string().optional(),
        image_url: z.string().url().optional(),
      },
      annotations: WRITE,
    },
    safe(async (a) => {
      const acct = resolveAccount(client, a.account_id);
      let bytes: Buffer;
      let name: string;
      if (a.file_path) {
        bytes = await readFile(a.file_path);
        name = basename(a.file_path);
      } else if (a.image_url) {
        const res = await fetch(a.image_url);
        if (!res.ok) throw new Error(`Couldn't download ${a.image_url} (${res.status}).`);
        bytes = Buffer.from(await res.arrayBuffer());
        name = basename(new URL(a.image_url).pathname) || "image";
      } else {
        throw new Error("Give file_path or image_url.");
      }
      const res: any = await client.post(`${acct}/adimages`, { bytes: bytes.toString("base64"), name });
      if (isDryRun(res)) return { ...res, params: { name, bytes: `<${bytes.length} bytes>` } };
      const img: any = Object.values(res.images ?? {})[0];
      return { name, image_hash: img?.hash, url: img?.url };
    }),
  );

  server.registerTool(
    "upload_video",
    {
      title: "Upload video",
      description: "Uploads a video to the ad account from a public URL (Meta fetches it). Returns the video_id for create_ad. Processing can take a few minutes.",
      inputSchema: { account_id: accountIdArg, file_url: z.string().url(), name: z.string() },
      annotations: WRITE,
    },
    safe(async (a) => {
      const acct = resolveAccount(client, a.account_id);
      return client.post(`${acct}/advideos`, { file_url: a.file_url, name: a.name });
    }),
  );

  server.registerTool(
    "create_ad",
    {
      title: "Create ad (paused)",
      description: "Creates one ad (creative + ad) in an ad set, always PAUSED.",
      inputSchema: { account_id: accountIdArg, ad: adSpecSchema },
      annotations: WRITE,
    },
    safe(async (a) => createAd(client, resolveAccount(client, a.account_id), a.ad)),
  );

  server.registerTool(
    "bulk_create_ads",
    {
      title: "Bulk create ads (paused)",
      description:
        "Creates many ads in one call, all PAUSED. Keeps going past individual failures and reports each one. Run preflight_check on the results before turning anything on.",
      inputSchema: { account_id: accountIdArg, ads: z.array(adSpecSchema).min(1).max(500) },
      annotations: WRITE,
    },
    safe(async (a) => {
      const acct = resolveAccount(client, a.account_id);
      const created: unknown[] = [];
      const failed: { name: string; error: string }[] = [];
      for (const spec of a.ads) {
        try {
          created.push(await createAd(client, acct, spec));
        } catch (err) {
          failed.push({ name: spec.name, error: err instanceof Error ? err.message : String(err) });
        }
      }
      return { created_count: created.length, failed_count: failed.length, created, failed };
    }),
  );

  server.registerTool(
    "search_targeting",
    {
      title: "Search targeting",
      description: "Finds interest, behavior or location IDs to use in an ad set's targeting spec.",
      inputSchema: {
        query: z.string(),
        type: z.enum(["adinterest", "adgeolocation", "adTargetingCategory"]).default("adinterest"),
        limit: z.number().int().min(1).max(50).default(15),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safe(async (a) => (await client.get("search", { type: a.type, q: a.query, limit: a.limit })).data),
  );
}
