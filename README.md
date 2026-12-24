# Pounce

**Everything Pounce builds lands paused. It can't turn an ad on, change a live budget or delete anything.**

Those rules are in the code that talks to Meta ([`src/meta/guard.ts`](src/meta/guard.ts)), not in a prompt, so the AI can't talk its way past them. [`test/attack.test.ts`](test/attack.test.ts) tries 25 ways to.

Pounce is an open-source MCP server that lets Claude, ChatGPT, Codex or Cursor build and check your Meta (Facebook and Instagram) ads. It builds campaigns in bulk, checks ads before launch, shows which kinds of creative win, and says what to pause or scale. It's a working study of [Lena by Extuitive](https://www.letlena.com), rebuilt as a local server you run with your own Meta token.

It has been tested against a fake Meta API. It hasn't yet been run on a live ad account.

## What it does

| Lena feature | Pounce tools |
|---|---|
| **Builds:** campaigns, ad sets and ads in bulk, all paused | `create_campaign`, `create_adset`, `duplicate`, `upload_image`, `upload_video`, `create_ad`, `bulk_create_ads`, `search_targeting` |
| **Tracks:** live spend, ROAS and cost per purchase, ranked | `list_ad_accounts`, `list_objects`, `get_insights`, `rank_ads` |
| **Checks:** wrong copy and broken links before launch | `preflight_check` |
| **Finds:** which hooks and formats win | `creative_report`, `get_untagged_creatives`, `save_creative_tags`, `tag_report` |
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
| `POUNCE_TAG_CACHE` | `~/.pounce/creative-tags.json` | Saved creative tags |
| `POUNCE_AUDIT_LOG` | `~/.pounce/audit.jsonl` | Every write, with its params and Meta's response |

## Prompts to try

- *"Rank my ads by ROAS over the last 30 days, skip anything under $50 spend, and tell me what the top five have in common."*
- *"Duplicate the 'Broad US' ad set into a new test, then build six ads in it from these image hashes using the copy below. Run preflight_check with expected_domain shop.example.com."*
- *"Target ROAS is 2.5. What should I pause, and what's ready to scale?"*
- *"Swap every link on these 40 ads from /summer to /winter and set the UTMs to utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}."*
- *"What do people on Reddit say stops them buying a standing desk? Group the quotes into objections and link each one."*

## Creative tags

Results tell you which ad won. Tags help you see what the winners have in common.

1. `get_untagged_creatives` shows your assistant the pictures behind your highest-spending ads.
2. The assistant looks at each one and saves a short, fixed set of tags: format, hook type, people, visible text and subject.
3. `tag_report` adds up spend and results for each tag.

Tags are stored on your machine by image hash, so a picture used in 40 ads is looked at once. There's no second AI key to pay for, because the assistant you're already using does the looking. Videos are tagged from their thumbnail only. The report shows what went together, not what caused it, and it marks any group with fewer than 3 creatives.

## Safety model

| Rule | Where |
|---|---|
| New campaigns, ad sets, ads and copies must be `PAUSED` | `guard.ts` |
| No status other than `PAUSED` can be set, through any status field | `guard.ts` |
| On existing objects, only the name, the creative and a pause can change. Anything else is blocked by default | `guard.ts` |
| IDs must be plain IDs, so `123?status=ACTIVE` is refused | `guard.ts` |
| No deletes and no batch calls | `guard.ts`, `client.ts` |
| Only allow-listed accounts, including edits, copies and reads by object ID | `client.ts` |
| The token only ever goes to `graph.facebook.com` | `client.ts` |
| Only real image files are uploaded, checked by content | `images.ts` |
| Every write is logged to a local audit file | `client.ts` |

**What it doesn't protect you from:** if you leave `POUNCE_ALLOWED_ACCOUNTS` empty, Pounce can touch every account your token can. `bulk_update_links` can change the link on an ad that's already running. The audit log is best effort. Meta can change its API, so start with a dry run and one account.

Turning ads on stays a human step in Ads Manager.

## How it compares

- **Lena** is hosted, uses OAuth, and adds a creative library with vision tagging, Google Drive and Dropbox uploads, team roles and brand research projects. Pricing is credit-based.
- **[Meta's own ads MCP](https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-overview)** at `mcp.facebook.com/ads` covers building, editing and reporting, and it's free. If all you need is that, use it.
- **Pounce** adds the parts Lena sells over Meta's server: pre-launch checks, bulk builds and link edits, a creative-to-results join, rule-based advice and customer research, with hard guardrails and an audit log. You run it, so your token never leaves your machine.

## Roadmap

- Remote HTTP transport with OAuth, deployable to Vercel, so teammates can connect without a token
- Tag videos from several frames, not only the thumbnail
- Google Drive and Dropbox as upload sources
- Google Ads and LinkedIn Ads adapters behind the same tools

## Development

```bash
npm test          # 49 tests against a fake Graph API, no network
npm run typecheck
npm run dev       # run from source
```

MIT licensed. Not affiliated with Meta or Extuitive.
