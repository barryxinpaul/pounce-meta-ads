import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { MetaClient } from "./meta/client.js";
import { registerBuildTools } from "./tools/build.js";
import { registerEditTools } from "./tools/edit.js";
import { registerInsightTools } from "./tools/insight.js";
import { registerVisionTools } from "./tools/vision.js";
import { TagStore } from "./lib/tags.js";
import { registerTrackTools } from "./tools/track.js";

export const INSTRUCTIONS = `Pounce runs Meta (Facebook and Instagram) ads.
- Start with list_ad_accounts if you don't know the account.
- Everything Pounce creates is PAUSED, and it cannot turn ads on, raise budgets or delete. Tell the user to review and switch ads on in Ads Manager.
- Budgets are in minor currency units: 2500 means 25.00.
- After building ads, run preflight_check on them and show the user any errors before they launch.
- For "what's working" questions, use rank_ads or creative_report, then explain the pattern in plain words with the numbers.
- To say which kinds of creative win, tag them first: get_untagged_creatives, look, save_creative_tags, then tag_report.
- recommend_actions needs a target ROAS or CPA. Ask the user if you don't know it.
- Quote research_reddit results with their links; don't invent quotes.`;

export function createServer(client: MetaClient, tagCachePath = join(homedir(), ".pounce", "creative-tags.json"), fetchImage: typeof fetch = fetch): McpServer {
  const server = new McpServer({ name: "pounce", version: "0.2.0" }, { instructions: INSTRUCTIONS });
  registerTrackTools(server, client);
  registerBuildTools(server, client);
  registerEditTools(server, client);
  registerInsightTools(server, client);
  registerVisionTools(server, client, new TagStore(tagCachePath), fetchImage);
  return server;
}
