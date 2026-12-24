# Pounce

An open-source MCP server that lets Claude, ChatGPT, Codex or Cursor run your Meta (Facebook and Instagram) ads. It builds campaigns in bulk, pulls live results, checks ads before launch, matches creatives to performance, recommends what to scale or pause, and collects customer language from Reddit.

It's a working reverse-engineering of [Lena by Extuitive](https://www.letlena.com). Lena is a hosted product. Pounce is the same idea as a local server you run with your own Meta token.

**Everything Pounce builds lands paused.** It cannot turn ads on, change budgets on live objects, or delete anything. Those rules live in the API client (`src/meta/guard.ts`), not in a prompt, so the model can't talk its way past them.

## What it does

| Lena feature | Pounce tools |
|---|---|
| **Builds:** campaigns, ad sets and ads in bulk, all paused | `create_campaign`, `create_adset`, `duplicate`, `upload_image`, `upload_video`, `create_ad`, `bulk_create_ads`, `search_targeting` |
| **Tracks:** live spend, ROAS and cost per purchase, ranked | `list_ad_accounts`, `list_objects`, `get_insights`, `rank_ads` |
| **Checks:** wrong copy and broken links before launch | `preflight_check` |
| **Finds:** which hooks and formats win | `creative_report` |
| **Advises:** what to scale, pause or refresh | `recommend_actions` |
| **Researches:** customer quotes from forums | `research_reddit` |
| Bulk edits of names, links and UTMs | `rename`, `bulk_update_links`, `pause` |

The server does the data work and enforces the rules. The model does the reasoning: grouping hooks into patterns, explaining why an ad set should be paused, turning Reddit quotes into objections.

## Try it without a Meta account

```bash
npm install && npm run build
POUNCE_DRY_RUN=true node dist/index.js
```

In dry-run mode every write returns the exact request it would have sent to Meta, and nothing leaves your machine. If you also set `META_ACCESS_TOKEN`, reads go to Meta and writes stay simulated, which is the safest way to try it on a real account.

## Set it up on a real account

1. **Create a Meta app** at [developers.facebook.com](https://developers.facebook.com/apps) and add the Marketing API.
2. **Create a system user** in Business Settings → Users → System users, give it access to the ad accounts and Pages you want Pounce to use, and generate a token. Request `ads_management` and `ads_read`, plus `business_management`, `pages_show_list` and `pages_read_engagement` if you'll create ads from a Page. Check Meta's current docs, since permissions change.
3. **Copy `.env.example`**, fill it in, and lock Pounce to the accounts it may touch with `POUNCE_ALLOWED_ACCOUNTS`.
4. **Add it to your AI client:**

**Claude Code**
```bash
claude mcp add pounce -e META_ACCESS_TOKEN=... -e POUNCE_ALLOWED_ACCOUNTS=act_123 -- node /path/to/pounce/dist/index.js
```

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** (`~/.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "pounce": {
      "command": "node",
      "args": ["/path/to/pounce/dist/index.js"],
      "env": {
        "META_ACCESS_TOKEN": "...",
        "POUNCE_ALLOWED_ACCOUNTS": "act_123",
        "POUNCE_DEFAULT_ACCOUNT": "act_123"
      }
    }
  }
}
```

**Codex CLI**
```bash
codex mcp add pounce --env META_ACCESS_TOKEN=... -- node /path/to/pounce/dist/index.js
```

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `META_ACCESS_TOKEN` | required unless dry run | System user or user token |
| `META_API_VERSION` | `v24.0` | Graph API version |
| `POUNCE_ALLOWED_ACCOUNTS` | any | Comma-separated `act_` IDs Pounce may read or write |
| `POUNCE_DEFAULT_ACCOUNT` | none | Used when a tool call doesn't name an account |
| `POUNCE_DRY_RUN` | `false` | Simulate every write |
| `POUNCE_AUDIT_LOG` | `~/.pounce/audit.jsonl` | Every write, with its params and Meta's response |

## Prompts to try

- *"Rank my ads by ROAS over the last 30 days, skip anything under $50 spend, and tell me what the top five have in common."*
- *"Duplicate the 'Broad US' ad set into a new test, then build six ads in it from these image hashes using the copy below. Run preflight_check with expected_domain shop.example.com."*
- *"Target ROAS is 2.5. What should I pause, and what's ready to scale?"*
- *"Swap every link on these 40 ads from /summer to /winter and set the UTMs to utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}."*
- *"What do people on Reddit say stops them buying a standing desk? Group the quotes into objections and link each one."*

## Safety model

| Rule | Where |
|---|---|
| New campaigns, ad sets, ads and copies must be `PAUSED` | `guard.ts` |
| No status other than `PAUSED` can be set on anything | `guard.ts` |
| Budgets and bids can't change on existing objects | `guard.ts` |
| No deletes (there's no code path for `DELETE`) | `client.ts` |
| Only allow-listed accounts | `guard.ts`, `common.ts` |
| Every write logged to a local audit file | `client.ts` |

Turning ads on stays a human step in Ads Manager. That's the same line Lena draws, and it's what makes a tool like this safe to give an agent.

## How it compares

- **Lena** is hosted, uses OAuth, and adds a creative library with vision tagging, Google Drive and Dropbox uploads, team roles and brand research projects. Pricing is credit-based.
- **[Meta's own ads MCP](https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-overview)** at `mcp.facebook.com/ads` covers building, editing and reporting, and it's free. If all you need is that, use it.
- **Pounce** adds the parts Lena sells over Meta's server: pre-launch checks, bulk builds and link edits, a creative-to-results join, rule-based advice and customer research, with hard guardrails and an audit log. You run it, so your token never leaves your machine.

## Roadmap

- Remote HTTP transport with OAuth, deployable to Vercel, so teammates can connect without a token
- Vision tags for creatives (hook type, format, faces, text overlay) cached per image hash
- Google Drive and Dropbox as upload sources
- Google Ads and LinkedIn Ads adapters behind the same tools

## Development

```bash
npm test          # 19 tests against a fake Graph API, no network
npm run typecheck
npm run dev       # run from source
```

MIT licensed. Not affiliated with Meta or Extuitive.
