import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { MetaClient, type Fetch } from "../src/meta/client.js";
import { createServer } from "../src/server.js";

type Route = (url: URL, init?: RequestInit) => unknown;

/** A fake Graph API: routes match on "METHOD path" and return JSON. */
function fakeMeta(routes: Record<string, Route>) {
  const calls: { method: string; path: string; body?: Record<string, string> }[] = [];
  const impl: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/v[\d.]+\//, "").replace(/^\/v[\d.]+$/, "");
    const body = init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : undefined;
    calls.push({ method, path, body });
    const route = routes[`${method} ${path}`];
    if (!route) return new Response(JSON.stringify({ error: { message: `no route ${method} ${path}`, code: 100 } }), { status: 400 });
    const out = route(url, init);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200 });
  };
  return { impl, calls };
}

async function connect(fetchImpl: Fetch, overrides: Partial<Config> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pounce-"));
  const config: Config = {
    accessToken: "test-token",
    apiVersion: "v24.0",
    dryRun: false,
    allowedAccounts: [],
    auditLogPath: join(dir, "audit.jsonl"),
    defaultAccountId: "act_1",
    ...overrides,
  };
  const server = createServer(new MetaClient(config, fetchImpl, async () => {}));
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    const text = res.content[0].text as string;
    return { isError: !!res.isError, text, json: res.isError ? undefined : JSON.parse(text) };
  };
  return { client, call, auditLogPath: config.auditLogPath };
}

describe("MCP server", () => {
  it("exposes the expected tools with honest annotations", async () => {
    const { client } = await connect(fakeMeta({}).impl);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "bulk_create_ads", "bulk_update_links", "create_ad", "create_adset", "create_campaign", "creative_report", "duplicate",
        "get_insights", "list_ad_accounts", "list_objects", "pause", "preflight_check", "rank_ads", "recommend_actions",
        "rename", "research_reddit", "search_targeting", "upload_image", "upload_video",
        "get_untagged_creatives", "save_creative_tags", "tag_report",
      ].sort(),
    );
    expect(tools.find((t) => t.name === "rank_ads")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "create_ad")?.annotations?.readOnlyHint).toBe(false);
  });

  it("ranks ads from paginated insights and retries a rate limit", async () => {
    let first = true;
    const { impl, calls } = fakeMeta({
      "GET act_1/insights": () => {
        if (first) {
          first = false;
          return new Response(JSON.stringify({ error: { message: "slow down", code: 17 } }), { status: 400 });
        }
        return {
          data: [
            { ad_id: "a", ad_name: "A", spend: "100", actions: [{ action_type: "purchase", value: "2" }], action_values: [{ action_type: "purchase", value: "200" }] },
            { ad_id: "b", ad_name: "B", spend: "5" },
          ],
          paging: { next: "https://graph.facebook.com/v24.0/act_1/insights_page2" },
        };
      },
      "GET act_1/insights_page2": () => ({
        data: [{ ad_id: "c", ad_name: "C", spend: "100", actions: [{ action_type: "purchase", value: "5" }], action_values: [{ action_type: "purchase", value: "600" }] }],
      }),
    });
    const { call } = await connect(impl);
    const res = await call("rank_ads", { by: "roas", min_spend: 20 });
    expect(res.isError).toBe(false);
    expect(res.json.ads.map((a: any) => a.ad_id)).toEqual(["c", "a"]);
    expect(res.json.ads_considered).toBe(2);
    expect(calls.filter((c) => c.path === "act_1/insights")).toHaveLength(2);
  });

  it("builds an ad as creative then paused ad, and logs both writes", async () => {
    const { impl, calls } = fakeMeta({
      "POST act_1/adcreatives": () => ({ id: "cr_9" }),
      "POST act_1/ads": () => ({ id: "ad_9" }),
    });
    const { call, auditLogPath } = await connect(impl);
    const res = await call("create_ad", {
      ad: { adset_id: "as_1", name: "Hook A", page_id: "pg", image_hash: "h", primary_text: "Hi", headline: "H", link: "https://example.com", cta: "SHOP_NOW" },
    });
    expect(res.json).toEqual({ name: "Hook A", ad_id: "ad_9", creative_id: "cr_9", status: "PAUSED" });
    const adCall = calls.find((c) => c.path === "act_1/ads")!;
    expect(adCall.body?.status).toBe("PAUSED");
    expect(JSON.parse(adCall.body!.creative)).toEqual({ creative_id: "cr_9" });
    expect(readFileSync(auditLogPath, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("dry run sends nothing to Meta", async () => {
    const { impl, calls } = fakeMeta({});
    const { call } = await connect(impl, { dryRun: true });
    const res = await call("create_campaign", { name: "Test", objective: "OUTCOME_SALES" });
    expect(res.json.dry_run).toBe(true);
    expect(res.json.params.status).toBe("PAUSED");
    expect(res.json.params.is_adset_budget_sharing_enabled).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("returns guard errors as readable tool errors", async () => {
    const { call } = await connect(fakeMeta({}).impl, { allowedAccounts: ["act_1"] });
    const res = await call("create_campaign", { account_id: "act_2", name: "x", objective: "OUTCOME_SALES" });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/safety rules.*act_2/);
  });

  it("runs preflight on every ad in an ad set", async () => {
    const { impl } = fakeMeta({
      "GET as_1/ads": () => ({
        data: [
          {
            id: "1",
            name: "Hook A",
            adset_id: "as_1",
            effective_status: "PAUSED",
            creative: { id: "c1", object_story_spec: { link_data: { message: "lorem ipsum", name: "H", link: "https://example.com", call_to_action: { type: "SHOP_NOW" } } } },
          },
        ],
      }),
    });
    const { call } = await connect(impl);
    const res = await call("preflight_check", { parent_id: "as_1" });
    expect(res.json.errors).toBe(1);
    expect(res.json.issues.map((i: any) => i.rule).sort()).toEqual(["missing_utms", "placeholder_text"]);
  });

  it("swaps in a new creative when updating links", async () => {
    const { impl, calls } = fakeMeta({
      "GET ": () => ({
        ad_1: {
          id: "ad_1",
          name: "A",
          account_id: "1",
          creative: { id: "old", name: "A creative", object_story_spec: { page_id: "p", link_data: { link: "https://old.com/x", call_to_action: { type: "SHOP_NOW", value: { link: "https://old.com/x" } } } } },
        },
      }),
      "POST act_1/adcreatives": () => ({ id: "new" }),
      "POST ad_1": () => ({ success: true }),
    });
    const { call } = await connect(impl);
    const res = await call("bulk_update_links", { ad_ids: ["ad_1"], find: "old.com", replace: "new.com" });
    expect(res.json[0].new_creative_id).toBe("new");
    const created = calls.find((c) => c.path === "act_1/adcreatives")!;
    expect(JSON.parse(created.body!.object_story_spec).link_data.link).toBe("https://new.com/x");
  });
});
