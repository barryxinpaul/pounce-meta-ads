/** Pre-launch checks: the mistakes media buyers catch by eye, caught by code instead. */

export interface AdForCheck {
  id: string;
  name: string;
  status?: string;
  effective_status?: string;
  adset_id?: string;
  creative?: {
    id?: string;
    body?: string;
    title?: string;
    url_tags?: string;
    object_story_spec?: any;
    asset_feed_spec?: any;
  };
}

export interface CreativeCopy {
  primary_texts: string[];
  headlines: string[];
  links: string[];
  cta?: string;
  url_tags?: string;
}

export interface ExpectedCopy {
  /** Applies to ads whose name contains this text (case-insensitive). */
  ad_name_contains: string;
  primary_text?: string;
  headline?: string;
  link?: string;
}

export interface CheckOptions {
  expected_domain?: string;
  require_utms?: boolean;
  banned_phrases?: string[];
  expected?: ExpectedCopy[];
}

export interface Issue {
  ad_id: string;
  ad_name: string;
  severity: "error" | "warning";
  rule: string;
  detail: string;
}

export function extractCopy(creative: AdForCheck["creative"]): CreativeCopy {
  const out: CreativeCopy = { primary_texts: [], headlines: [], links: [], url_tags: creative?.url_tags };
  if (!creative) return out;
  const spec = creative.object_story_spec ?? {};
  const link = spec.link_data;
  const video = spec.video_data;
  const feed = creative.asset_feed_spec;

  if (link) {
    if (link.message) out.primary_texts.push(link.message);
    if (link.name) out.headlines.push(link.name);
    if (link.link) out.links.push(link.link);
    out.cta = link.call_to_action?.type;
    for (const child of link.child_attachments ?? []) {
      if (child.name) out.headlines.push(child.name);
      if (child.link) out.links.push(child.link);
    }
  }
  if (video) {
    if (video.message) out.primary_texts.push(video.message);
    if (video.title) out.headlines.push(video.title);
    const l = video.call_to_action?.value?.link;
    if (l) out.links.push(l);
    out.cta = video.call_to_action?.type;
  }
  if (feed) {
    out.primary_texts.push(...(feed.bodies ?? []).map((b: any) => b.text).filter(Boolean));
    out.headlines.push(...(feed.titles ?? []).map((t: any) => t.text).filter(Boolean));
    out.links.push(...(feed.link_urls ?? []).map((u: any) => u.website_url).filter(Boolean));
    out.cta ??= feed.call_to_action_types?.[0];
  }
  if (out.primary_texts.length === 0 && creative.body) out.primary_texts.push(creative.body);
  if (out.headlines.length === 0 && creative.title) out.headlines.push(creative.title);
  return out;
}

const PLACEHOLDERS = [/lorem ipsum/i, /\bTODO\b/, /\bTBD\b/, /\{\{.*?\}\}/, /\[(insert|copy|headline|link)[^\]]*\]/i, /\bXXX+\b/];
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export function checkAds(ads: AdForCheck[], opts: CheckOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const seenCopy = new Map<string, string>(); // adset + copy -> first ad name

  for (const ad of ads) {
    const add = (severity: Issue["severity"], rule: string, detail: string) =>
      issues.push({ ad_id: ad.id, ad_name: ad.name, severity, rule, detail });
    const copy = extractCopy(ad.creative);

    if (ad.effective_status && ad.effective_status !== "PAUSED" && ad.status !== "PAUSED") {
      add("warning", "already_live", `Ad is ${ad.effective_status}; checks are most useful before launch.`);
    }

    if (copy.primary_texts.length === 0) add("error", "missing_primary_text", "No primary text found.");
    if (copy.headlines.length === 0) add("warning", "missing_headline", "No headline found.");
    if (!copy.cta) add("warning", "missing_cta", "No call-to-action button set.");
    if (copy.links.length === 0) add("error", "missing_link", "No destination URL found.");

    for (const text of [...copy.primary_texts, ...copy.headlines]) {
      if (PLACEHOLDERS.some((p) => p.test(text))) add("error", "placeholder_text", `Looks like placeholder copy: "${text.slice(0, 60)}"`);
      for (const phrase of opts.banned_phrases ?? []) {
        if (norm(text).includes(norm(phrase))) add("error", "banned_phrase", `Contains "${phrase}".`);
      }
    }
    for (const t of copy.primary_texts) {
      if (t.length > 125) add("warning", "primary_text_truncated", `Primary text is ${t.length} chars; feeds cut it at about 125.`);
    }
    for (const h of copy.headlines) {
      if (h.length > 40) add("warning", "headline_long", `Headline is ${h.length} chars; it may truncate past 40.`);
    }

    for (const link of copy.links) {
      let url: URL;
      try {
        url = new URL(link);
      } catch {
        add("error", "bad_link", `Not a valid URL: ${link}`);
        continue;
      }
      if (url.protocol !== "https:") add("warning", "insecure_link", `Link uses ${url.protocol}: ${link}`);
      if (opts.expected_domain && !url.hostname.endsWith(opts.expected_domain.replace(/^www\./, ""))) {
        add("error", "wrong_domain", `Links to ${url.hostname}, expected ${opts.expected_domain}.`);
      }
      if (opts.require_utms !== false) {
        const tags = new URLSearchParams(copy.url_tags ?? "");
        const missing = ["utm_source", "utm_medium", "utm_campaign"].filter((k) => !url.searchParams.has(k) && !tags.has(k));
        if (missing.length) add("warning", "missing_utms", `Missing ${missing.join(", ")}.`);
      }
    }

    for (const exp of opts.expected ?? []) {
      if (!ad.name.toLowerCase().includes(exp.ad_name_contains.toLowerCase())) continue;
      if (exp.primary_text && !copy.primary_texts.some((t) => norm(t) === norm(exp.primary_text!))) {
        add("error", "copy_mismatch", `Primary text doesn't match the copy doc for "${exp.ad_name_contains}".`);
      }
      if (exp.headline && !copy.headlines.some((h) => norm(h) === norm(exp.headline!))) {
        add("error", "headline_mismatch", `Headline doesn't match the copy doc for "${exp.ad_name_contains}".`);
      }
      if (exp.link && !copy.links.some((l) => l.split("?")[0] === exp.link!.split("?")[0])) {
        add("error", "link_mismatch", `Link doesn't match the copy doc for "${exp.ad_name_contains}".`);
      }
    }

    const key = `${ad.adset_id ?? ""}|${norm(copy.primary_texts[0] ?? "")}|${norm(copy.headlines[0] ?? "")}|${ad.creative?.id ?? ""}`;
    if (ad.creative?.id && seenCopy.has(key)) {
      add("warning", "duplicate_ad", `Same creative and copy as "${seenCopy.get(key)}" in the same ad set.`);
    } else {
      seenCopy.set(key, ad.name);
    }
  }
  return issues;
}
