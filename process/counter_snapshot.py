"""Save the counter's figures with the site, so docs/stats.html can still show them once the
counter (counter/worker.js) can no longer be reached.

    python3 -m process.counter_snapshot --endpoint https://lca-counter.<account>.workers.dev
    python3 -m process.counter_snapshot --endpoint URL --out docs/data/stats-snapshot.json

Run it every few months, and once more at the end of collection; commit the file. It is the
ONLY thing that outlives the Cloudflare account, so a snapshot is the record, and the live
counter is a convenience. Refuses an empty answer, so a counter that has lost its data cannot
overwrite a good snapshot with nothing; --force overrides.
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--endpoint", required=True)
    ap.add_argument("--out", default="docs/data/stats-snapshot.json")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    req = urllib.request.Request(a.endpoint.rstrip("/") + "/stats?days=3000",
                                 headers={"User-Agent": "lca-counter-snapshot"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)
    if not data.get("hits") and not a.force:
        print("the counter returned no hits; not overwriting the snapshot (--force to)", file=sys.stderr)
        return 1
    out = Path(a.out)
    old = json.loads(out.read_text()) if out.exists() else None
    if old and not a.force and sum(r[4] for r in data["hits"]) < sum(r[4] for r in old["hits"]):
        print("the counter's total is LOWER than the saved snapshot's; not overwriting (--force to)", file=sys.stderr)
        return 1
    out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{out}: {len(data['hits'])} rows, {sum(r[4] for r in data['hits'])} events, as of {data['generated']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
