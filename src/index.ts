#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { MetaClient } from "./meta/client.js";
import { createServer } from "./server.js";

async function main() {
  const config = loadConfig();
  const server = createServer(new MetaClient(config), config.tagCachePath);
  await server.connect(new StdioServerTransport());
  // stdout carries the MCP protocol, so status goes to stderr.
  console.error(`pounce-mcp running (Graph API ${config.apiVersion}${config.dryRun ? ", dry run" : ""})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
