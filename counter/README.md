# LCA counter

A cookieless counter for the site: a Cloudflare Worker (`worker.js`) with a D1 database
(`schema.sql`). The pages report to it with `docs/js/counter.js`; `docs/stats.html` charts what
it holds.

**What it records:** per day, per page, the number of page views, tab shows (Table / Chart / Map /
Analysis) and downloads by file type; on page views also the referring host and the country the
network places the request in. **What it does not record:** addresses, user agents, cookies or any
identifier. Nothing is kept in the visitor's browser. It cannot count *people*, only events, and it
is **indicative**: it includes robots that run scripts, and excludes visitors who block scripts or
send Do Not Track / Global Privacy Control, and everything fetched as JSON by programs.

## Deploying (once)

```
cd counter && npm install
npx wrangler login                       # the account that is to OWN the counter (see below)
npx wrangler d1 create lca-counter       # paste the database_id it prints into wrangler.toml
npx wrangler d1 execute lca-counter --remote --file=schema.sql
npx wrangler deploy                      # prints https://lca-counter.<account>.workers.dev
```

Then set `endpoint` in `docs/js/counter-config.js` to that address, and publish the site. Until
`endpoint` is set the site counts nothing and `stats.html` says "No data".

## Who owns it

The Cloudflare account must belong to the institution, not to one person, with at least two people
who can recover it: when the account lapses the counter stops. The free plan cannot incur charges;
at its limit it simply stops recording for the day.

## Keeping a record

`python3 -m process.counter_snapshot --endpoint https://lca-counter.<account>.workers.dev` saves the
figures to `docs/data/stats-snapshot.json`. Commit it every few months and once more when collection
ends: `stats.html` shows it, marked "Saved copy", whenever the live counter cannot be reached.
The snapshot is the durable record; the live counter is a convenience.

## Testing locally

```
npx wrangler d1 execute lca-counter --local --persist-to /tmp/d1 --file=schema.sql
npx wrangler dev --local --port 8787 --persist-to /tmp/d1 --var ALLOWED_ORIGINS:http://127.0.0.1:8031
```
and load the site from `tools/pages/serve.py` with `window.LCA_COUNTER = {endpoint:
"http://localhost:8787", force: true, hosts: []}` set before the page's scripts run.
