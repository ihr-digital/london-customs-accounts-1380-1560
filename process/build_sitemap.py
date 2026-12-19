"""Build sitemap.xml, its two parts, and robots.txt for the deployed site (issue #57).

    python -m process.build_sitemap [--dir docs] [--base URL] [--check]

Run in the deploy workflow AFTER the documentation build and the JSON-LD generation, so
that docs/documentation/ and docs/api/ exist. Nothing here is committed.

    sitemap.xml        index of the two below
    sitemap-pages.xml  the public HTML pages and the Sphinx documentation
    sitemap-api.xml    the JSON-LD entity files under api/ (one per lading, one per
                       glossary concept), as the Linked Data layer w3id.org/mlca/ points at

WHAT IS LEFT OUT: the curation tools (publish_ihr.TOOL_PAGES), any page that says
noindex, entity.html (it is empty without a ?pid=), Search Console's google<hex>.html
ownership file, and api/context.json.

THE HOST comes from --base, else from GITHUB_REPOSITORY ("owner/repo" ->
https://owner.github.io/repo/), so the one script serves both the docuracy and the
ihr-digital deployments. CANONICAL_BASE is the IHR address, the one the w3ids redirect to.

robots.txt is written for completeness only. Crawlers read it from the HOST ROOT, and a
GitHub project page lives under /<repo>/, so they ignore this one. The sitemap is found
by the <link rel="sitemap"> in the pages, and by submission in Search Console.

--check re-reads what is on disk and fails if a listed URL has no file, if a public page
is missing from the list, or if a part exceeds the protocol's limits.
"""

from __future__ import annotations

import argparse
import datetime
import os
import re
import sys
from pathlib import Path
from xml.sax.saxutils import escape

try:                       # absent from the IHR checkout, which has no curation tools to list
    from process.publish_ihr import TOOL_PAGES
except ImportError:
    TOOL_PAGES = set()
CANONICAL_BASE = "https://ihr-digital.github.io/london-customs-accounts-1380-1560/"

MAX_URLS = 50_000
MAX_BYTES = 50 * 1024 * 1024
NS = "http://www.sitemaps.org/schemas/sitemap/0.9"
NOINDEX = re.compile(r'<meta[^>]+name=["\']robots["\'][^>]*noindex', re.I)
NOT_CONTENT = {"entity.html"}
GOOGLE_VERIFY = re.compile(r"google[0-9a-f]{8,}\.html")   # Search Console's ownership file: a file, not a page
DOC_SKIP = {"genindex.html", "search.html", "py-modindex.html"}


def base_url(arg: str | None) -> str:
    if arg:
        return arg.rstrip("/") + "/"
    repo = os.environ.get("GITHUB_REPOSITORY")
    if not repo or "/" not in repo:
        raise SystemExit("no --base given and GITHUB_REPOSITORY is not set")
    owner, name = repo.split("/", 1)
    return f"https://{owner}.github.io/{name}/"


def public_pages(site: Path) -> list[str]:
    """Paths relative to the site root, in a stable order."""
    out = []
    for f in sorted(site.glob("*.html")):
        if f.name in TOOL_PAGES or f.name in NOT_CONTENT or GOOGLE_VERIFY.fullmatch(f.name):
            continue
        if NOINDEX.search(f.read_text(encoding="utf-8", errors="replace")[:4000]):
            continue
        out.append(f.name)
    docs = site / "documentation"
    if docs.is_dir():
        for f in sorted(docs.rglob("*.html")):
            rel = f.relative_to(site).as_posix()
            if f.name in DOC_SKIP or "/_" in "/" + rel:
                continue
            out.append(rel)
    return out


def api_files(site: Path) -> list[str]:
    api = site / "api"
    if not api.is_dir():
        return []
    return sorted(f.relative_to(site).as_posix() for f in api.rglob("*.json") if f.name != "context.json")


def urlset(base: str, paths: list[str], lastmod: str) -> str:
    rows = "".join(f"<url><loc>{escape(base + p)}</loc><lastmod>{lastmod}</lastmod></url>\n" for p in paths)
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="{NS}">\n{rows}</urlset>\n'


def index(base: str, parts: list[str], lastmod: str) -> str:
    rows = "".join(f"<sitemap><loc>{escape(base + p)}</loc><lastmod>{lastmod}</lastmod></sitemap>\n" for p in parts)
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="{NS}">\n{rows}</sitemapindex>\n'


def robots(base: str) -> str:
    return ("# Crawlers read robots.txt only from the root of the host, and this site is served from\n"
            "# a project path, so this file is advisory. The sitemap is also linked from the pages.\n"
            f"User-agent: *\nAllow: /\n\nSitemap: {base}sitemap.xml\n")


def build(site: Path, base: str, lastmod: str) -> dict[str, int]:
    pages, api = public_pages(site), api_files(site)
    parts = {"sitemap-pages.xml": pages}
    if api:
        parts["sitemap-api.xml"] = api
    for name, paths in parts.items():
        if len(paths) > MAX_URLS:
            raise SystemExit(f"{name}: {len(paths):,} URLs exceeds the {MAX_URLS:,} limit; split it")
        text = urlset(base, paths, lastmod)
        if len(text.encode()) > MAX_BYTES:
            raise SystemExit(f"{name} exceeds {MAX_BYTES} bytes")
        (site / name).write_text(text, encoding="utf-8")
    (site / "sitemap.xml").write_text(index(base, list(parts), lastmod), encoding="utf-8")
    (site / "robots.txt").write_text(robots(base), encoding="utf-8")
    return {name: len(paths) for name, paths in parts.items()}


def check(site: Path, base: str) -> list[str]:
    problems = []
    if not (site / "sitemap.xml").exists():
        return ["sitemap.xml does not exist"]
    listed: set[str] = set()
    for part in re.findall(r"<loc>([^<]+)</loc>", (site / "sitemap.xml").read_text(encoding="utf-8")):
        name = part.replace(base, "", 1)
        path = site / name
        if not part.startswith(base) or not path.exists():
            problems.append(f"index lists {part}, which is not a file here")
            continue
        urls = re.findall(r"<loc>([^<]+)</loc>", path.read_text(encoding="utf-8"))
        if len(urls) > MAX_URLS:
            problems.append(f"{name}: {len(urls):,} URLs")
        for u in urls:
            rel = u.replace(base, "", 1)
            if not u.startswith(base) or not (site / rel).is_file():
                problems.append(f"{name}: {u} has no file")
            listed.add(rel)
    problems += [f"public page {p} is not in the sitemap" for p in public_pages(site) if p not in listed]
    problems += [f"api file {p} is not in the sitemap" for p in api_files(site) if p not in listed]
    return problems[:50]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--dir", type=Path, default=Path("docs"))
    ap.add_argument("--base", help="site address; default from GITHUB_REPOSITORY")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    base = base_url(a.base)
    if a.check:
        problems = check(a.dir, base)
        for p in problems:
            print("PROBLEM", p)
        print("ok: the sitemap matches the files" if not problems else f"{len(problems)} problem(s)")
        return 1 if problems else 0
    lastmod = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    for name, n in build(a.dir, base, lastmod).items():
        print(f"{name}: {n:,} URLs")
    print(f"canonical host for the pages' <link rel=canonical>: {CANONICAL_BASE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
