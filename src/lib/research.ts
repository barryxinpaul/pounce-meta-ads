import type { Fetch } from "../meta/client.js";

/**
 * Voice-of-customer research from Reddit's public JSON endpoints. Returns raw quotes with links;
 * the model groups them into patterns. Every quote keeps its permalink so it can be verified.
 */

export interface Quote {
  text: string;
  source: "reddit_post" | "reddit_comment";
  subreddit: string;
  score: number;
  url: string;
  created: string;
}

const UA = "pounce-mcp/0.1 (voice-of-customer research)";

export async function searchReddit(
  query: string,
  opts: { subreddit?: string; limit?: number; include_comments?: boolean; time?: string },
  fetchImpl: Fetch = fetch,
): Promise<Quote[]> {
  const limit = Math.min(opts.limit ?? 25, 100);
  const base = opts.subreddit ? `https://www.reddit.com/r/${opts.subreddit}/search.json` : "https://www.reddit.com/search.json";
  const url = new URL(base);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("sort", "relevance");
  url.searchParams.set("t", opts.time ?? "year");
  if (opts.subreddit) url.searchParams.set("restrict_sr", "1");

  const res = await fetchImpl(url.toString(), { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`Reddit search returned ${res.status}. Reddit may need OAuth from this network.`);
  const json: any = await res.json();
  const quotes: Quote[] = [];

  for (const child of json.data?.children ?? []) {
    const p = child.data;
    const text = [p.title, p.selftext].filter(Boolean).join("\n\n").trim();
    if (text) {
      quotes.push({
        text: text.slice(0, 1200),
        source: "reddit_post",
        subreddit: p.subreddit,
        score: p.score,
        url: `https://www.reddit.com${p.permalink}`,
        created: new Date(p.created_utc * 1000).toISOString().slice(0, 10),
      });
    }
    if (opts.include_comments && quotes.length < limit * 4) {
      const cr = await fetchImpl(`https://www.reddit.com${p.permalink}.json?limit=10&sort=top`, { headers: { "User-Agent": UA } });
      if (!cr.ok) continue;
      const thread: any = await cr.json();
      for (const c of thread?.[1]?.data?.children ?? []) {
        const body: string | undefined = c.data?.body;
        if (!body || body === "[deleted]" || body === "[removed]" || body.length < 40) continue;
        quotes.push({
          text: body.slice(0, 800),
          source: "reddit_comment",
          subreddit: p.subreddit,
          score: c.data.score,
          url: `https://www.reddit.com${c.data.permalink}`,
          created: new Date(c.data.created_utc * 1000).toISOString().slice(0, 10),
        });
      }
    }
  }
  return quotes;
}
