// What a crawler without JavaScript sees: each page's <title> length and whether the HTML has an <h1> outside <noscript>.
// usage: node seo_scan.mjs [base] [perSitemap]
const base = process.argv[2] || "https://riftwise.gg";
const per = Number(process.argv[3] || 40);
const minGapMs = base.startsWith("https://") ? Number(process.env.AUDIT_GAP_MS || 250) : 0;
let paceChain = Promise.resolve();
let nextAllowedAt = 0;
const waitTurn = () => {
  if (minGapMs <= 0) return Promise.resolve();
  const slot = paceChain.then(async () => {
    const delay = Math.max(0, nextAllowedAt - Date.now());
    nextAllowedAt = Math.max(Date.now(), nextAllowedAt) + minGapMs;
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
  });
  paceChain = slot.catch(() => {});
  return slot;
};
const get = async (u) => {
  const opts = { signal: AbortSignal.timeout(20000), headers: { "user-agent": process.env.AUDIT_UA || "Mozilla/5.0 (compatible; bingbot/2.0)" } };
  await waitTurn();
  let r = await fetch(u, opts);
  if (r.status === 429) {
    const retryAfter = Number(r.headers.get("retry-after"));
    const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) : 11) * 1000;
    await new Promise((res) => setTimeout(res, waitMs));
    await waitTurn();
    r = await fetch(u, opts);
  }
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${u}`);
  return r.text();
};
const idx = await get(`${base}/sitemap.xml`);
const maps = [...idx.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const urls = [];
for (const m of maps) {
  const x = await get(m.replace("https://riftwise.gg", base));
  const locs = [...x.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  // a spread of each sitemap: first, middle and last pages
  const pick = locs.length <= per ? locs : Array.from({ length: per }, (_, i) => locs[Math.floor((i * (locs.length - 1)) / (per - 1))]);
  urls.push(...pick.map((u) => [m.split("/").pop(), u]));
}
const out = [];
let i = 0;
async function worker() {
  while (i < urls.length) {
    const [map, u] = urls[i++];
    try {
      const h = await get(u.replace("https://riftwise.gg", base));
      const title = (/<title>([^<]*)<\/title>/.exec(h) || [])[1] || "";
      const noNs = h.replace(/<noscript>[\s\S]*?<\/noscript>/g, "");
      const dofollowQ = [...noNs.matchAll(/<a\b[^>]*\bhref="(\/[^"]*\?[^"]*)"[^>]*>/gi)]
        .filter((m) => !/^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/match\/[^?]+\?g=\d+$/i.test(m[1]) && !/\brel="[^"]*\bnofollow\b/i.test(m[0]))
        .map((m) => m[1]);
      out.push({ map, u, len: title.replace(/&amp;/g, "&").length, title, h1: /<h1[\s>]/i.test(noNs), h1ns: /<h1[\s>]/i.test(h), dofollowQ });
    } catch (e) {
      out.push({ map, u, err: String(e) });
    }
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
const errs = out.filter((x) => x.err);
const long = out.filter((x) => !x.err && x.len > 70);
const badQ = out.filter((x) => !x.err && x.dofollowQ?.length);
const badQCount = badQ.reduce((s, x) => s + x.dofollowQ.length, 0);
console.log("pages", out.length, "| errors:", errs.length, "| titles > 70:", long.length, "| no h1 outside noscript:", out.filter((x) => !x.err && !x.h1).length, "| no h1 at all:", out.filter((x) => !x.err && !x.h1ns).length, "| dofollow query links:", badQCount);
if (errs.length) {
  for (const x of errs.slice(0, 10)) console.log("err:", x.u, x.err);
}
if (badQ.length) {
  for (const x of badQ.slice(0, 10)) console.log("dofollow query:", x.u, x.dofollowQ.slice(0, 5));
}
const byMap = {};
for (const x of long) byMap[x.map] = (byMap[x.map] || 0) + 1;
console.log("long titles by sitemap", byMap);
for (const x of long.sort((a, b) => b.len - a.len).slice(0, Number(process.env.SHOW || 12))) console.log(x.len, x.map.replace("sitemap-", "").replace(".xml", ""), x.title);
const lens = out.filter((x) => !x.err).map((x) => x.len).sort((a, b) => a - b);
console.log("median title length", lens[Math.floor(lens.length / 2)], "max", lens[lens.length - 1]);
// a page without its own <h1> outside <noscript>, dofollow query links, or fetch failure fails the weekly audit; long titles are only reported
if (!out.length || errs.length || badQCount > 0 || out.some((x) => !x.h1)) process.exit(1);
