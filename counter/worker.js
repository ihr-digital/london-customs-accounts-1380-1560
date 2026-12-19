/**
 * LCA counter: a Cloudflare Worker + D1 that counts, and remembers nothing about, visitors.
 *
 *   POST /hit    {p, k, n, r}   one event from the page script (docs/js/counter.js)
 *   GET  /stats                 the daily counters as JSON (public; docs/stats.html charts it)
 *
 * WHAT IS STORED: a day, a page, a kind of event, a name, and a number. Nothing else.
 * No IP address, no user agent, no cookie, no identifier of any kind; so a visitor cannot
 * be told from another, and "unique visitors" cannot be counted. That is the design, not
 * a gap: it is what keeps the data outside personal-data law and the page free of a banner.
 *
 *   hits(day, path, kind, name, n)   kind = view | tab | download
 *   dims(day, dim, value, n)         dim  = ref (referrer host) | country (Cloudflare's
 *                                    coarse guess), counted on page views only
 *
 * EVERYTHING CLIENT-SUPPLIED IS WHITELISTED, so that a hostile client can only increment
 * counters that already exist; it cannot grow the tables. (Referrer hosts are free text and
 * so are capped per day.) Anyone can still send false hits with a script: the figures are
 * INDICATIVE, and docs/stats.html says so.
 */

const KINDS = new Set(["view", "tab", "download"]);
const PAGES = new Set([
  "index.html", "glossary.html", "officials.html", "network.html", "customs-accounts.html",
  "name-clusters.html", "entity.html", "stats.html",
]);
const TABS = new Set(["table", "chart", "map", "analysis"]);
const DOWNLOADS = new Set([
  "csv", "tsv", "json", "xlsx", "zip", "pdf", "png", "svg", "gexf", "ipynb", "bib", "ris",
  "webm", "mp4", "other",
]);
const BOT = /bot|crawl|spider|slurp|headless|phantom|lighthouse|curl|wget|python|java\/|httpclient|axios|node-fetch|go-http|monitor|preview|facebookexternalhit/i;
const REF_CAP = 150;           // distinct referrer hosts recorded per day; the rest are "other"
const RATE = {windowMs: 60_000, max: 60};   // per IP, per isolate: a brake, not a guarantee
const buckets = new Map();

function cors(req, env) {
  const origin = req.headers.get("Origin") || "";
  const ok = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  return ok.includes(origin) ? {"Access-Control-Allow-Origin": origin, "Vary": "Origin"} : null;
}

function limited(ip) {
  const now = Date.now();
  if (buckets.size > 5000) buckets.clear();
  const b = buckets.get(ip);
  if (!b || now - b.t > RATE.windowMs) { buckets.set(ip, {t: now, n: 1}); return false; }
  return ++b.n > RATE.max;
}

const upsertHit = db => (day, path, kind, name) => db.prepare(
  "INSERT INTO hits (day,path,kind,name,n) VALUES (?,?,?,?,1) " +
  "ON CONFLICT(day,path,kind,name) DO UPDATE SET n = n + 1").bind(day, path, kind, name);
const upsertDim = db => (day, dim, value) => db.prepare(
  "INSERT INTO dims (day,dim,value,n) VALUES (?,?,?,1) " +
  "ON CONFLICT(day,dim,value) DO UPDATE SET n = n + 1").bind(day, dim, value);

async function hit(req, env) {
  const headers = cors(req, env);
  if (!headers) return new Response(null, {status: 403});          // wrong or missing Origin
  const quiet = new Response(null, {status: 204, headers});       // never say what was dropped
  if (BOT.test(req.headers.get("User-Agent") || "")) return quiet;
  if (limited(req.headers.get("CF-Connecting-IP") || "")) return quiet;

  let body;
  try {
    const text = await req.text();
    if (text.length > 400) return quiet;
    body = JSON.parse(text);
  } catch { return quiet; }

  const kind = String(body.k || "");
  if (!KINDS.has(kind)) return quiet;
  const path = PAGES.has(body.p) ? body.p : "other";
  let name = "-";
  if (kind === "tab") name = TABS.has(body.n) ? body.n : null;
  if (kind === "download") name = DOWNLOADS.has(body.n) ? body.n : "other";
  if (name === null) return quiet;

  const day = new Date().toISOString().slice(0, 10);
  const stmts = [upsertHit(env.DB)(day, path, kind, name)];

  if (kind === "view") {
    const country = /^[A-Z]{2}$/.test(req.cf?.country || "") ? req.cf.country : "??";
    stmts.push(upsertDim(env.DB)(day, "country", country));
    const ref = String(body.r || "").toLowerCase();
    if (/^[a-z0-9.-]{3,60}$/.test(ref)) {
      const known = await env.DB.prepare(
        "SELECT 1 FROM dims WHERE day=? AND dim='ref' AND value=?").bind(day, ref).first();
      let value = ref;
      if (!known) {
        const {c} = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM dims WHERE day=? AND dim='ref'").bind(day).first();
        if (c >= REF_CAP) value = "other";
      }
      stmts.push(upsertDim(env.DB)(day, "ref", value));
    }
  }
  try { await env.DB.batch(stmts); } catch (e) { /* free-tier write limit reached: drop it */ }
  return quiet;
}

async function stats(req, env, url) {
  const days = Math.min(Math.max(parseInt(url.searchParams.get("days") || "400", 10) || 400, 1), 3000);
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const [h, d] = await Promise.all([
    env.DB.prepare("SELECT day,path,kind,name,n FROM hits WHERE day>=? ORDER BY day").bind(since).all(),
    env.DB.prepare("SELECT day,dim,value,n FROM dims WHERE day>=? ORDER BY day").bind(since).all(),
  ]);
  const out = {
    generated: new Date().toISOString(), since,
    note: "Counts of page views, tab shows and downloads reported by the site's own script. " +
          "No visitor is identified. Indicative only: bots that run scripts are included; " +
          "visitors who block scripts or send Do Not Track are not.",
    hits: h.results.map(r => [r.day, r.path, r.kind, r.name, r.n]),
    dims: d.results.map(r => [r.day, r.dim, r.value, r.n]),
  };
  return new Response(JSON.stringify(out), {headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=300",
  }});
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") {
      const headers = cors(req, env);
      return new Response(null, {status: headers ? 204 : 403, headers: headers
        ? {...headers, "Access-Control-Allow-Methods": "POST, GET", "Access-Control-Allow-Headers": "Content-Type"} : {}});
    }
    if (url.pathname === "/hit" && req.method === "POST") return hit(req, env);
    if (url.pathname === "/stats" && req.method === "GET") return stats(req, env, url);
    if (url.pathname === "/") return new Response("LCA counter: POST /hit, GET /stats. See counter/README.md in the repository.\n");
    return new Response("Not found", {status: 404});
  },
};
