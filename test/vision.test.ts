import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TagStore } from "../src/lib/tags.js";
import { MetaClient } from "../src/meta/client.js";
import { createServer } from "../src/server.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const tags = (hook_type: string) => ({ format: "text_graphic", hook_type, people: "none", text_overlay: "", main_subject: "mug" });

async function setup(imgHost = "scontent.xx.fbcdn.net") {
  const dir = mkdtempSync(join(tmpdir(), "pounce-vision-"));
  const pictures: string[] = [];
  const row = (id: string, spend: number, rev: number) => ({ ad_id: id, spend: String(spend), actions: [{ action_type: "purchase", value: "1" }], action_values: [{ action_type: "purchase", value: String(rev) }] });
  const ad = (id: string, spec: any) => ({ id, account_id: "1", creative: { id: "c" + id, object_story_spec: spec, thumbnail_url: `https://${imgHost}/thumb.png` } });
  const meta: any = async (input: any) => {
    const url = new URL(String(input));
    const p = url.pathname.replace("/v24.0", "").replace(/^\//, "");
    const body =
      p === "act_1/insights" ? { data: [row("1", 100, 300), row("2", 300, 300), row("3", 60, 60), row("4", 5, 0)] }
      : p === "act_1/adimages" ? { data: [{ hash: "aaa", url: `https://${imgHost}/a.png` }] }
      : { 1: ad("1", { link_data: { image_hash: "aaa" } }), 2: ad("2", { link_data: { image_hash: "aaa" } }), 3: ad("3", { video_data: { video_id: "77" } }) };
    return new Response(JSON.stringify(body));
  };
  const img: any = async (u: any) => { pictures.push(String(u)); return new Response(PNG); };
  const mc = new MetaClient({ accessToken: "t", apiVersion: "v24.0", dryRun: false, allowedAccounts: ["act_1"], auditLogPath: join(dir, "a"), defaultAccountId: "act_1" }, meta, async () => {});
  const server = createServer(mc, join(dir, "tags.json"), img);
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { call: async (name: string, args = {}) => (await client.callTool({ name, arguments: args })) as any, pictures, dir };
}

it("shows each picture once, remembers the tags, and never downloads it again", async () => {
  const { call, pictures } = await setup();
  const first = await call("get_untagged_creatives");
  expect(first.content.filter((c: any) => c.type === "image")).toHaveLength(2); // two ads share one image, plus one video
  await call("save_creative_tags", { items: [{ key: "aaa", tags: tags("offer") }, { key: "video:77", tags: tags("problem") }] });
  const second = await call("get_untagged_creatives");
  expect(second.content.filter((c: any) => c.type === "image")).toHaveLength(0);
  expect(pictures).toHaveLength(2);
  const report = JSON.parse((await call("tag_report", { by: "hook_type" })).content[0].text);
  expect(report.groups[0]).toMatchObject({ value: "offer", ads: 2, creatives: 1, spend: 400, roas: 1.5 }); // 600/400, not the average of 3 and 1
  expect(report.groups[0].caution).toBeTruthy();
});

it("won't fetch pictures from anywhere but Meta", async () => {
  const { call, pictures } = await setup("evil.example.com");
  const res = await call("get_untagged_creatives");
  expect(pictures).toHaveLength(0);
  expect(res.content.at(-1).text).toMatch(/couldn't be shown/);
});

it("rejects tags outside the fixed words", async () => {
  const { call } = await setup();
  expect((await call("save_creative_tags", { items: [{ key: "aaa", tags: tags("vibes") }] })).isError).toBe(true);
  expect((await call("save_creative_tags", { items: [{ key: "../x", tags: tags("offer") }] })).isError).toBe(true);
});

it("keeps every tag when saves overlap, and won't overwrite a damaged cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pounce-store-"));
  const store = new TagStore(join(dir, "t.json"));
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.save([{ key: `k${i}`, tags: tags("offer") as any }])));
  expect(Object.keys(await store.all())).toHaveLength(20);
  writeFileSync(join(dir, "t.json"), "{broken");
  await expect(store.save([{ key: "z", tags: tags("offer") as any }])).rejects.toThrow(/won't overwrite/);
});
