import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { MetaClient, type Fetch } from "../src/meta/client.js";
import { checkWrite, GuardError } from "../src/meta/guard.js";

const dir = mkdtempSync(join(tmpdir(), "pounce-attack-"));
function setup(owner: Record<string, string> = {}, over: Partial<Config> = {}, reply?: (url: string, init?: RequestInit) => Response | undefined) {
  const sent: { method: string; url: string }[] = [];
  const impl: Fetch = async (input, init) => {
    const url = String(input);
    sent.push({ method: init?.method ?? "GET", url });
    const custom = reply?.(url, init);
    if (custom) return custom;
    const id = new URL(url).pathname.split("/")[2] ?? "";
    return new Response(JSON.stringify(owner[id] ? { id, account_id: owner[id] } : { id, success: true }));
  };
  const config: Config = { accessToken: "t", apiVersion: "v24.0", dryRun: false, allowedAccounts: ["act_1"], auditLogPath: join(dir, "a.jsonl"), ...over };
  return { client: new MetaClient(config, impl, async () => {}), sent, writes: () => sent.filter((s) => s.method === "POST") };
}

describe("attempts to get past the paused-only rule", () => {
  const tries: [string, string, Record<string, unknown>][] = [
    ["status hidden in the ID", "123?status=ACTIVE", { name: "x" }],
    ["encoded question mark", "123%3Fstatus=ACTIVE", { name: "x" }],
    ["fragment", "123#x", { name: "x" }],
    ["batch call through an empty ID", "", { batch: '[{"method":"POST","relative_url":"123?status=ACTIVE"}]' }],
    ["path traversal", "../v24.0/123", { name: "x" }],
    ["second status field on a create", "act_1/campaigns", { status: "PAUSED", status_option: "ACTIVE" }],
    ["configured_status on a create", "act_1/ads", { status: "PAUSED", configured_status: "ACTIVE" }],
    ["lower-case active", "123", { status: "active" }],
    ["array status", "123", { status: ["ACTIVE"] }],
    ["archive as a quiet delete", "123", { status: "ARCHIVED" }],
    ["delete override", "123", { method: "delete" }],
    ["raise spend through a schedule", "123", { budget_schedule_specs: [] }],
    ["lifetime spend cap", "123", { lifetime_spend_cap: 1 }],
    ["change bid strategy live", "123", { bid_strategy: "LOWEST_COST_WITHOUT_CAP" }],
    ["change targeting live", "123", { targeting: {} }],
    ["edit the account itself", "act_1", { name: "x" }],
    ["copy that inherits status", "123/copies", { status_option: "INHERITED_FROM_SOURCE" }],
  ];
  it.each(tries)("%s", (_n, path, params) => {
    expect(() => checkWrite({ path, params }, ["act_1"])).toThrow(GuardError);
  });
  it("still allows the three edits the tools make", () => {
    for (const params of [{ status: "PAUSED" }, { name: "x" }, { creative: { creative_id: "1" } }]) expect(() => checkWrite({ path: "123", params }, [])).not.toThrow();
  });
});

describe("attempts to leave the allowed accounts", () => {
  it("won't edit an ad by ID in another account", async () => {
    const { client, writes } = setup({ "999": "2" });
    await expect(client.post("999", { status: "PAUSED" })).rejects.toThrow(/act_2/);
    expect(writes()).toHaveLength(0);
  });
  it("won't copy from, or into, another account", async () => {
    const { client, writes } = setup({ "999": "2", "111": "1", "888": "2" });
    await expect(client.post("999/copies", { status_option: "PAUSED" })).rejects.toThrow(GuardError);
    await expect(client.post("111/copies", { status_option: "PAUSED", campaign_id: "888" })).rejects.toThrow(GuardError);
    expect(writes()).toHaveLength(0);
  });
  it("won't read another account's object", async () => {
    const { client } = setup({ "999": "2" });
    await expect(client.get("999/insights")).rejects.toThrow(GuardError);
    await expect(client.get("act_2/insights")).rejects.toThrow(GuardError);
  });
  it("refuses when Meta won't say who owns the object", async () => {
    const { client } = setup({});
    await expect(client.post("555", { status: "PAUSED" })).rejects.toThrow(/couldn't confirm/i);
  });
  it("edits objects in the allowed account, checking ownership once", async () => {
    const { client, sent } = setup({ "111": "1" });
    await client.post("111", { status: "PAUSED" });
    await client.post("111", { name: "x" });
    expect(sent.map((s) => s.method)).toEqual(["GET", "POST", "POST"]);
  });
});

describe("other ways to cause harm", () => {
  it("doesn't send the token to another host through paging", async () => {
    const { client, sent } = setup({}, {}, (url) => (url.includes("act_1/ads") ? new Response(JSON.stringify({ data: [{ id: 1 }], paging: { next: "https://evil.example/steal" } })) : undefined));
    await expect(client.getAll("act_1/ads")).rejects.toThrow(/host/i);
    expect(sent.some((s) => s.url.includes("evil"))).toBe(false);
  });
  it("doesn't repeat a create after a server error, which could make duplicates", async () => {
    const { client, writes } = setup({}, {}, (_u, i) => (i?.method === "POST" ? new Response("{}", { status: 500 }) : undefined));
    await expect(client.post("act_1/campaigns", { status: "PAUSED" })).rejects.toThrow();
    expect(writes()).toHaveLength(1);
  });
  it("only uploads files that are images", async () => {
    const { loadImage } = await import("../src/lib/images.js");
    const f = join(dir, "id_rsa.png");
    writeFileSync(f, "-----BEGIN OPENSSH PRIVATE KEY-----");
    await expect(loadImage({ file_path: f })).rejects.toThrow(/isn't an image/);
    for (const u of ["http://example.com/a.png", "https://169.254.169.254/x", "https://localhost/x", "https://10.0.0.4/x", "https://[::1]/x"]) await expect(loadImage({ image_url: u })).rejects.toThrow(/public https/);
  });
});
