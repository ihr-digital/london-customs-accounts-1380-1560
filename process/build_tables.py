"""
Tidy tables for notebooks, and compact files for the in-site analysis tools.

    python3 -m process.build_tables              # write docs/data/tables and docs/data/analysis
    python3 -m process.build_tables --check      # reconcile what is written against the ladings
    python3 -m process.build_tables --out DIR    # write DIR/tables and DIR/analysis instead

Standard library only (the Pages workflow runs it on a bare Python), so it does NOT
import process.config. Nothing it writes is committed: both directories are gitignored
and are generated at deploy time. Output is deterministic: the same inputs give the same
bytes (gzip and zip timestamps are zeroed).

INPUTS (under docs/data): ladings/*.json.gz, records/*.json.gz (the commodity rows: run
process.cargo_records first; keyed by POSITION in the lading), glossary_data.json,
accounts_meta.json, persons.json.gz, and, for places and home ports, index_places_lp.tsv
and index_ship_attestations.json. Where the last two are absent (the IHR snapshot does
not publish them) the places table is empty, home ports come out blank, and
datapackage.json says so. No definition text of any kind is read into the output.

------------------------------------------------------------------------------------
A. PUBLIC TABLES  docs/data/tables/
   items, item_amounts, cargos, cargo_persons, ladings, persons, accounts, places (.csv.gz),
   datapackage.json (every column documented), london-customs-accounts-tables.zip.
   The column documentation is TABLES below; it is the single definition.

B. BROWSER FILES  docs/data/analysis/   (gzipped JSON, columnar, dictionary-encoded)
   Load on demand; nothing here needs the Dexie database. All files carry the same
   `stamp`: reject a mix. Row i of every array in a file describes the same thing.
   Money is in PENCE (may be fractional: 0.25), null = not recorded or not readable.

   meta.json.gz     the dictionaries the other files index into
       stamp, data_version
       types[]        customs types            directions[] = ["unknown","import","export"]
       precisions[]   date precision           lading_units[]
       accounts[]     {id, volume, title, types[], lading_unit, date_basis, from, to,
                       n_ladings, n_cargos}    from/to: ISO dates of the period covered
       units[]        unit keys; units[0] = "" (no unit stated). "~word" = a unit word
                      with no glossary key
       groups[]       commodity group names
       concepts[]     {key, label, groups: [index into groups]}
       statuses[]     ["denizen","alien","hanse","spanish"]: bit i of cargos.status
       ports[]        {id, name, lat, lon}     home ports (lat/lon may be null)
   ladings.json.gz  stamp, n, id[], date[], date_end[] (yyyymmdd, 0 = none),
                    precision[], year[] (calendar year of date, 0 = none),
                    mich_year[] (Michaelmas accounting year, by its first calendar year),
                    type[], dir[], account[], lading_unit[], n_cargos[]
   cargos.json.gz   stamp, n, lading[] (index into ladings, non-decreasing),
                    no[] (cargo number, so id = ladings.id[l] + "-" + no),
                    status[] (bitmask over meta.statuses, 0 = not stated),
                    value[], custom[], subsidy[], combined[] (custom and subsidy given as
                    one sum), other[] (other duty, e.g. deveria), unclassified[],
                    flags[]: 1 a money figure is incomplete/illegible, 2 "nichil" stated,
                    4 value is a sum of item figures, 8 value is a stated total,
                    n_items[]
   items.json.gz    stamp, n, cargo[] (index into cargos, non-decreasing),
                    concept[] (index, -1 = none), unit[] (index into meta.units, 0 = none),
                    qty[] (number or null),
                    flags[]: 1 has other measures (never add them), 2 quantity shared with
                    another row (counted once, on one row), 4 travelled in a container,
                    8 goods implied: not named in the entry (the wine
                    accounts; wool entries giving only sacks and cloves)
                    NEVER add qty across different units.
                    unit and qty here are only one measure of the lot (nearest the
                    noun, or a wool total's sacks): for totals use amounts.
   amounts.json.gz  stamp, n, item[] (index into items, non-decreasing), unit[] (index
                    into meta.units), qty[] (number, null = not readable),
                    flags[]: 1 a container the lot travelled in, 2 a stated total,
                    4 a sum of parts, 8 flagged (see item_amounts.flag).
                    One entry per (item, unit): the amount the entry states in that
                    unit (process/amounts.py). NEVER add across units.
   network.json.gz  stamp, n (= cargos.n; row i is cargo i),
                    merchants[] [[pid, ...]]  name-group ids ("not reconciled people")
                    masters[]   [[index into master_dict, ...]]  own, else heading's
                    master_dict[] [[pid|null, "forename surname"], ...]  one per master key
                    concepts[]  [[index into meta.concepts, ...]]  unique per cargo
                    ports[]     [[index into meta.ports, ...]]  home port(s) of the ship(s)
                    status is cargos.status (STATED status only; 0 = not stated)
   persons.json.gz  stamp, n, pid[], forename[], surname[]  every pid network uses
------------------------------------------------------------------------------------
"""
from __future__ import annotations

import argparse
import collections
import csv
import gzip
import hashlib
import io
import json
import re
import sys
import unicodedata
import zipfile
from difflib import SequenceMatcher
from pathlib import Path

from process.amounts import NONE_UNIT, amounts_of
from process.cargo_ids import cargo_number

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "docs" / "data"
BASE_URI = "https://w3id.org/mlca"
DOI = "https://doi.org/10.5281/zenodo.22709785"
ZIP_NAME = "london-customs-accounts-tables.zip"
ROMAN = {"1": "I", "2": "II", "3": "III", "4": "IV", "5": "V"}
DIRECTIONS = ["unknown", "import", "export"]
STATUSES = ["denizen", "alien", "hanse", "spanish"]

# ---------------------------------------------------------------------------
# The tables: (name, description, [(column, type, description)])

_DATE_COLS = [
    ("date_start", "date", "First date of the lading (ISO). Blank where undated. May stand for a "
                           "month or year only: see date_precision"),
    ("date_end", "date", "Last date where the lading gives a range; otherwise equal to date_start"),
    ("date_precision", "string", "day, month, year, range, circa, before, after or unknown"),
]
_WHERE = [
    ("account", "string", "Account id: account book and section, e.g. III-5-A (see accounts)"),
    ("customs_type", "string", "petty, tunnage, wool, wine or miscellaneous. Do not pool these silently"),
    ("direction", "string", "import, export or unknown"),
]

TABLES = [
    ("items", "One row per commodity per cargo.", [
        ("item_id", "string", "cargo_id + '#' + row number within the cargo (from 0). Not a citable identifier"),
        ("cargo_id", "string", "Citable cargo identifier"),
        ("cargo_uri", "string", "Linked Data URI of the cargo"),
        ("lading_id", "string", "Lading identifier"),
        *_WHERE, *_DATE_COLS,
        ("concept_key", "string", "Glossary concept key. Blank where no concept was assigned"),
        ("concept_label", "string", "Headword of the concept"),
        ("form", "string", "The goods as written in the cargo. Blank where the goods are implied (wine accounts; "
                           "wool entries giving only sacks, cloves, sarplers or pockets)"),
        ("groups", "string", "Commodity groups of the concept, ';'-separated (a concept may be in several)"),
        ("match_exact", "string", "Confirmed exact identifiers, ';'-separated: aat:<id> or wd:<Q-id>"),
        ("match_close", "string", "Confirmed close matches"),
        ("match_broad", "string", "Confirmed broader matches. Unconfirmed and doubtful mappings are left out"),
        ("qualifiers", "string", "Canonical qualifiers on the goods, ';'-separated, deduplicated"),
        ("qualifier_places", "string", "Places named by qualifiers, ';'-separated. Not proof of origin"),
        ("quantity", "number", "The number in one stated measure of the lot, the one in unit: the measure nearest "
                               "the goods word or, for a wool lot with a stated total, the total's sacks. Blank "
                               "where none was read. NOT the amount of the lot where the entry gives several "
                               "measures ('5 sacci, 2 clavi' gives 2): to add quantities use item_amounts"),
        ("quantity_text", "string", "The quantity as written"),
        ("quantity_sign", "string", "Edition's number sign ending the quantity (thousand, half or quarter). "
                                    "Nothing is converted"),
        ("unit", "string", "Glossary key of the unit; '~dozen pound', '~gross pound' and '~half pecia' (etc.) for "
                           "dozens or grosses of pounds and half-units, which have none. Blank where no unit is stated (about 4 rows in 10). "
                           "Never add quantities across units"),
        ("unit_text", "string", "The unit as written"),
        ("packaging", "string", "Containers the lot travelled in ('1 chest; 2 barrel'). Not goods, not units"),
        ("other_measures", "string", "Further measures: 'also:' a further part of a mixed lot, 'content:' what "
                                     "it contains, 'equiv:' what it weighs or makes. NOT ADDITIVE with quantity"),
        ("has_other_measures", "boolean", "True where quantity alone does not describe the lot"),
        ("quantity_shared", "boolean", "True where these goods share one count with others; the number is on "
                                       "one row of the set only"),
        ("match_quality", "string", "How the word was matched to the concept: exact, fuzzy, etc. 'implied' = the entry "
                                  "does not name the goods"),
    ]),
    ("item_amounts", "How much of each lot the entry states, per unit: one row per item and unit. This is the "
                     "table to add quantities from. Group by unit; never add across units.", [
        ("item_id", "string", "The row of items this amount belongs to (join for dates, direction, account, etc.)"),
        ("cargo_id", "string", "Cargo identifier"),
        ("concept_key", "string", "Glossary concept key of the item (blank where none)"),
        ("unit", "string", "Glossary key of the unit; '~word' for a unit word without one; '(none)' where the "
                           "number stands with no unit (a count, or a unit left unsaid)"),
        ("unit_text", "string", "The unit as written, ';'-separated where it varies"),
        ("quantity", "number", "The amount the entry states in this unit: parts added, or the stated total "
                               "(Summa) in their place. Nothing is converted. Blank where not readable: "
                               "blank is not zero, and no partial sum is given"),
        ("basis", "string", "'single', 'sum of parts', 'stated total' or 'not readable'"),
        ("role", "string", "'goods', or 'container' where this unit is only the bale, barrel, etc. that the "
                           "lot travelled in (filter these out to leave amounts of the goods themselves)"),
        ("n_figures", "integer", "Numbers in the entry that make up the quantity"),
        ("flag", "string", "Blank, or why to check the entry: 'parts differ from stated total' (the total is "
                           "given), 'stated total not readable' (the parts are given), 'a part is illegible', "
                           "'figure is for each piece or package'"),
    ]),
    ("cargos", "One row per cargo (a merchant's entry).", [
        ("cargo_id", "string", "Citable cargo identifier: lading id and cargo number"),
        ("cargo_uri", "string", "Linked Data URI"),
        ("lading_id", "string", "Lading identifier"),
        ("position", "integer", "Position in the lading from 0 (the key used by docs/data/records). "
                                "Not an identifier"),
        *_WHERE, *_DATE_COLS,
        ("merchant_name_ids", "string", "Name-group ids of the merchant(s), ';'-separated (see persons). "
                                        "Name groups, not reconciled people"),
        ("merchant_names", "string", "Merchant names as written, ';'-separated"),
        ("master_name_ids", "string", "Name-group ids of the master(s)"),
        ("master_names", "string", "Master names as written"),
        ("master_source", "string", "'cargo' or 'heading' (the master is named in the lading or ship heading)"),
        ("status_origin", "string", "Stated status of the merchant(s): denizen, alien, hanse, spanish "
                                    "(';'-separated; from status words and the Ind', Al', Hans', Hisp' marks). "
                                    "Blank = not stated, which is not the same as denizen. An agent's status "
                                    "(accusative) and 'ut Ind’' (paying at the denizen rate) are not counted"),
        ("status_roles", "string", "Other stated descriptions: merchant, master, factor, attorney, widow, "
                                   "knight, trade:<word>, etc."),
        ("status_text", "string", "The status words and marks as written"),
        ("merchant_place", "string", "Place stated of the merchant"),
        ("merchant_place_id", "string", "Wikidata id of that place"),
        ("ship_names", "string", "Ship name(s), ';'-separated"),
        ("ship_source", "string", "'cargo' or 'heading'"),
        ("home_port", "string", "Home port(s) of the ship(s), where our data gives one"),
        ("home_port_ids", "string", "Place ids (see places), where the port resolves to the gazetteer"),
        ("home_port_basis", "string", "'heading' (the entry says 'de <port>') or 'index' (the editors' "
                                      "index of ships, matched on volume, page, ship and master)"),
        ("value_pence", "number", "Stated valuation of the whole cargo, in pence. NOT per commodity"),
        ("value_basis", "string", "'single', 'stated total' (a Summa) or 'sum of items'"),
        ("custom_pence", "number", "Custom paid (cust', custuma, or a bare figure after Ind'/Al'/Hans'; "
                                   "in the wine accounts the bare figure)"),
        ("subsidy_pence", "number", "Subsidy (subs', sb', sub'a)"),
        ("custom_subsidy_pence", "number", "Where one sum is given for custom and subsidy together"),
        ("other_duty_pence", "number", "Other levies named (deveria)"),
        ("duty_total_stated_pence", "number", "A stated total of the duties (do not add it to its parts)"),
        ("unclassified_pence", "number", "Money figures whose nature the entry does not say"),
        ("money_incomplete", "boolean", "A figure is partly or wholly illegible; the affected amount is blank"),
        ("nil_stated", "boolean", "The entry says nichil for some duty"),
        ("money_text", "string", "The part of the entry the money columns were read from"),
        ("n_items", "integer", "Number of rows in items"),
        ("text", "string", "Text of the entry (the edition's transcription)"),
    ]),
    ("cargo_persons", "One row per name group named in a cargo, in either role.", [
        ("cargo_id", "string", "Cargo identifier"),
        ("name_id", "integer", "Name-group id"),
        ("role", "string", "merchant or master"),
        ("source", "string", "'cargo' or 'heading'"),
        ("status_origin", "string", "Status stated of this name in this cargo (merchants)"),
    ]),
    ("ladings", "One row per lading. A lading is not always a ship: see accounts.lading_unit.", [
        ("lading_id", "string", "Lading identifier"),
        ("lading_uri", "string", "Linked Data URI"),
        *_WHERE, *_DATE_COLS,
        ("date_stated", "string", "The date as stated, where it is not a single day"),
        ("date_inferred", "boolean", "The date was inferred rather than stated"),
        ("overland", "boolean", "Goods carried by land"),
        ("page", "integer", "Page of the edition. Blank where the stored number is implausible (IV-26)"),
        ("heading_text", "string", "The heading"),
        ("ship_name", "string", "Ship named in the heading"),
        ("master_name_ids", "string", "Name-group ids of the heading's master(s)"),
        ("home_port", "string", "Home port of the heading's ship"),
        ("home_port_ids", "string", "Place ids"),
        ("home_port_basis", "string", "'heading' or 'index'"),
        ("n_cargos", "integer", "Cargos"),
        ("n_items", "integer", "Commodity rows"),
    ]),
    ("persons", "Name groups: identical spellings within a time window. NOT reconciled people.", [
        ("name_id", "integer", "Name-group id. May change when the grouping is rebuilt; do not cite"),
        ("forename", "string", "Forename as written"),
        ("surname", "string", "Surname as written"),
        ("year_min", "integer", "First year"),
        ("year_max", "integer", "Last year"),
        ("n_cargos_merchant", "integer", "Cargos in which this name is a merchant"),
        ("n_cargos_master", "integer", "Cargos in which this name is a master (own or heading)"),
        ("status_origin", "string", "Every origin status stated of this name"),
        ("home_ports", "string", "Home ports of ships this name is master of"),
    ]),
    ("accounts", "One row per account (a section of an account book).", [
        ("account", "string", "Account id"),
        ("volume", "string", "Account book"),
        ("lading_prefix", "string", "Lading ids of the account begin with this"),
        ("title", "string", "Title in the edition"),
        ("customs_type", "string", "Customs type(s), ';'-separated"),
        ("period_from", "date", "Start of the period the account covers"),
        ("period_to", "date", "End of the period covered. Years with no account are gaps, not zeros"),
        ("period_basis", "string", "'title' (from the account's title) or 'lading dates' (the earliest and "
                                   "latest dated lading: coverage not stated)"),
        ("period_text", "string", "The title or heading the period was read from"),
        ("date_min", "date", "Earliest dated lading"),
        ("date_max", "date", "Latest dated lading"),
        ("lading_unit", "string", "What one numbered lading is: ship, date, journal entry, merchant, "
                                  "arrival, mixed or unknown"),
        ("date_basis", "string", "What the date records: cocket issue, arrival, journal entry, "
                                 "packer's book or unknown"),
        ("directions", "string", "Directions present"),
        ("n_ladings", "integer", "Ladings"),
        ("n_undated", "integer", "Ladings without a date"),
        ("n_cargos", "integer", "Cargos"),
        ("n_items", "integer", "Commodity rows"),
    ]),
    ("places", "The gazetteer of places in the editors' indices (ports and regions).", [
        ("place_id", "string", "Project place id"),
        ("name", "string", "Name"),
        ("type", "string", "port or region"),
        ("lat", "number", "Latitude (WGS84); blank where not located"),
        ("lon", "number", "Longitude"),
        ("geo_source", "string", "Where the coordinates come from"),
        ("geo_id", "string", "Identifier in the source gazetteer; its terms govern the coordinates"),
        ("ccodes", "string", "Modern country code"),
        ("county", "string", "County, where the editors give one"),
        ("country", "string", "Country as the editors give it"),
        ("match", "string", "Matched gazetteer identifier"),
        ("variants", "string", "Attested spellings, ';'-separated"),
        ("description", "string", "The editors' identification"),
    ]),
]

CAVEATS = [
    "A lading is not always a ship: see accounts.lading_unit and accounts.date_basis.",
    "Customs types differ (petty, tunnage, wool, wine, miscellaneous); do not pool them silently.",
    "Years with no surviving account are gaps, not zeros; periods covered only in part must be shown as such.",
    "Direction has three values: import, export and unknown.",
    "Many commodity rows state no unit. Never add quantities across units; no conversion has been made.",
    "Add quantities from item_amounts, not items.quantity (which is only the measure nearest the noun). "
    "Amounts are read automatically: what a lot contains or weighs is left out, and some readings are wrong.",
    "Value (Precii) and duty (custom, subsidy) are different things, and both are recorded per cargo, "
    "not per commodity.",
    "Name ids group identical spellings only: they are name groups, not reconciled people.",
    "Dates can be partial (see date_precision) or absent.",
    "Status, money and home ports are parsed automatically and can be wrong: check money_text and text.",
    "Concept assignments are automatic matches against a curated glossary (see match_quality).",
]


# ---------------------------------------------------------------------------
# Reading

def read_json(path):
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def volume_key(path):
    roman, num = path.name.replace(".json.gz", "").split("-")
    return ("I II III IV V".split().index(roman), int(num))


def lading_files(data=DATA):
    return sorted((data / "ladings").glob("*.json.gz"), key=volume_key)


def account_of(lading_id):
    """'3-5-A-0001' -> ('III-5', 'A')."""
    v, n, section = lading_id.split("-")[:3]
    return f"{ROMAN[v]}-{n}", section


def dates_of(lading):
    d = lading.get("date") or {}
    dates = d.get("dates") or []
    precision = d.get("precision") or ("day" if dates else "unknown")
    return (dates[0] if dates else "", dates[-1] if dates else "", precision)


def direction_of(lading):
    if "export" not in lading or lading["export"] is None:
        return "unknown"
    return "export" if lading["export"] else "import"


def uniq(items):
    return list(dict.fromkeys(x for x in items if x not in (None, "")))


def joined(items):
    return ";".join(str(x) for x in uniq(items))


def number(x):
    """An int where it is one, else a float."""
    if x is None:
        return None
    x = round(float(x), 6)
    return int(x) if x == int(x) else x


FRACTIONS = {"¼": 0.25, "½": 0.5, "¾": 0.75}


def quantity_number(q):
    """The numeric quantity of a record's quantity: a number, or (older records) a string
    that may carry thousands commas; falling back to the digits as written."""
    if not q:
        return None
    v = q.get("value")
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return number(v)
    text = v if v is not None else (q.get("w") if "value" not in q else None)
    if text is None:
        return None
    m = re.fullmatch(r"\s*(\d{1,3}(?:,\d{3})+|\d+)?(\.\d+|[¼½¾])?\s*", str(text))
    if not m or not (m.group(1) or m.group(2)):
        return None
    whole = int((m.group(1) or "0").replace(",", ""))
    frac = m.group(2) or ""
    return number(whole + (FRACTIONS[frac] if frac in FRACTIONS else float(frac or 0)))


def fold(s):
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s.lower() if c.isalnum() or c == " ")
    return re.sub(r"\s+", " ", s).strip()


# ---------------------------------------------------------------------------
# Status

ORIGIN_RULES = [("denizen", re.compile(r"^indig", re.I)),
                ("alien", re.compile(r"^(alien|alieng)", re.I)),
                ("hanse", re.compile(r"^hans", re.I)),
                ("spanish", re.compile(r"^hisp", re.I))]
MARK_ORIGIN = {"ind": "denizen", "al": "alien", "alien": "alien", "hans": "hanse",
               "hanse": "hanse", "hisp": "spanish", "hispan": "spanish"}
ROLE_RULES = [(role, re.compile(rx, re.I)) for role, rx in [
    ("merchant", r"^(mercator|merchant|marchant)"),
    ("master", r"^(magist|master$|maister$)"),
    ("patron", r"^patron"),
    ("factor", r"^factor"),
    ("attorney", r"^attornat"),
    ("widow", r"^vidua"),
    ("knight", r"^(milit|miles$|knight|knyght)"),
    ("stapler", r"^stapul"),
    ("citizen", r"^(cive|civi)"),
    ("clerk (scrivano)", r"^(scri|scry|screv|skry)[bv]an"),
    ("crossbowman", r"^balest"),
    ("alderman", r"^al+dar?erm|^alderman"),
    ("executor", r"^executor"),
    ("servant", r"^servien"),
    ("honorific", r"^(domin|ser$|sir$|monsieur|monseig|doctor)"),
    ("clergy or title", r"^(episcop|decan|prior|capellan|frat|comit|ambassad)"),
]]
TRADES = {"mercer": "mercer", "mercero": "mercer", "mercere": "mercer", "grocer": "grocer",
          "grocero": "grocer", "groser": "grocer", "draper": "draper", "habardasher": "haberdasher",
          "haberdasher": "haberdasher", "haberdaser": "haberdasher", "habardashar": "haberdasher",
          "haberdasser": "haberdasher", "haberdashyr": "haberdasher", "skynner": "skinner",
          "taylor": "tailor", "clothwerkar": "clothworker", "skrevener": "scrivener"}
MARK = re.compile(r"(?<![\w’'])(Ind|Al|Alien|Hanse|Hans|Hispan|Hisp)(?:['’]|(?![\w’']))")
MARK_AFTER = re.compile(r"\s*[,.;:—-]?\s*(cust|cus\b|cus['’]|subs|sub['’]|sb|[Nn]ichil|per\b|ut\b|£|\d|[¼½¾]|…|\[|$)")
NAME_TYPES = {"forename", "surname", "master-forename", "master-surname",
              "alias-forename", "alias-surname"}


def origin_of_word(word):
    return next((o for o, rx in ORIGIN_RULES if rx.match(word)), None)


def role_of_word(word):
    w = word.lower().strip("'’")
    if w in TRADES:
        return f"trade:{TRADES[w]}"
    return next((r for r, rx in ROLE_RULES if rx.match(w)), None)


def status_marks(text, anns):
    """The unannotated (or mis-annotated) Ind', Al', Hans', Hisp' marks: [(start, end)]."""
    spans = [a for a in anns if a.get("start") is not None]
    out = []
    for m in MARK.finditer(text):
        word = m.group(1)
        over = {a["type"] for a in spans if a["start"] < m.end() and a["end"] > m.start()}
        if over & {"status", "status-marker", "master-status", "alias-status"}:
            continue                              # read from the annotation instead
        if over & {"qualifier", "commodity", "commodity-unit", "unit", "merchant-place", "ship"}:
            continue
        if word.startswith("Hans") and over & NAME_TYPES:
            continue                              # Hans is also a forename
        before, after = text[:m.start()].rstrip(), text[m.end():]
        if not (MARK_AFTER.match(after) or (before.endswith(",") and re.match(r"\s*,", after))):
            continue
        out.append((m.start(), m.end()))
    return out


def at_rate_of(text, start):
    """'ut Ind'' = pays AS a denizen: a rate of duty, not who the merchant is."""
    return start is not None and bool(re.search(r"(?<![a-z])ut\s+$", text[:start]))


def statuses_of(cargo):
    """(origins, roles, words as written, {pid: origins}) for the merchant side.

    The cargo-level origins and roles leave out words in the accusative, which describe an
    agent ("per Nicholaum Dudo deputatum suum, alienigenam"), and take a genitive
    ("alienigene", another party's) only where nothing else states an origin."""
    text, anns = cargo.get("text") or "", cargo.get("annotations") or []
    origins, genitive, roles, words, by_pid = [], [], [], [], collections.defaultdict(list)
    for a in anns:
        if a.get("type") not in ("status", "status-marker", "alias-status"):
            continue
        word = (a.get("text") or "").strip(" ,.")
        bare = word.rstrip("'’")
        origin = origin_of_word(bare) or MARK_ORIGIN.get(bare.lower())
        if at_rate_of(text, a.get("start")):
            words.append(f"ut {word}")
            continue
        words.append(word)
        accusative = bool(re.search(r"(am|em|um|as)$", bare, re.I))
        if origin:
            if a.get("pid") is not None:
                by_pid[a["pid"]].append(origin)
            if not accusative:
                (genitive if re.search(r"(ae|e|arum)$", bare) and origin in ("denizen", "alien")
                 and bare.lower() != "alien" else origins).append(origin)
        else:
            role = role_of_word(bare)
            if role and not accusative:
                roles.append(role)
    for s, e in status_marks(text, anns):
        word = text[s:e]
        if at_rate_of(text, s):
            words.append(f"ut {word}")
            continue
        words.append(word)
        origins.append(MARK_ORIGIN[word.rstrip("'’").lower()])
    return uniq(origins or genitive), uniq(roles), uniq(words), by_pid


# ---------------------------------------------------------------------------
# Money

KEYWORDS = re.compile(
    r"(?<![A-Za-zÀ-ÿ])(?:"
    r"(?P<skip>[Aa]tt?ing\w+ +ad)|"
    r"(?P<value>[Pp]rec[i]{1,2}|[Pp]retii|[Pp]rice|[Vv]alor[a-z]*|ad(?= +(?:£|\d|[¼½¾]|…)))|"
    r"(?P<custom>[Cc]ustum(?:a|am|e)?['’]?|[Cc]ust['’]?|[Cc]us['’])|"
    r"(?P<subsidy>[Aa]ppunctuat[a-z]*|[Ss]ubsidi(?:um|i{1,2}|a)?|[Ss]ubsid['’]|[Ss]ubs['’]?|[Ss]bs?['’]?|[Ss]ub['’]a?)|"
    r"(?P<other>[Dd]everi[a-z]*|[Dd]ev['’])|"
    r"(?P<summa>[Ss]umma)|"
    r"(?P<rate>quolibet|cuiuslibet)|"
    r"(?P<mark>(?:Ind|Al|Alien|Hanse|Hans|Hispan|Hisp)['’]?(?=\s*(?:£|\d|[¼½¾])))"
    r")(?![A-Za-zÀ-ÿ])")
DUTY = ("custom", "subsidy", "combined", "other")


def money_figures(text, anns):
    """The money annotations in order, '9d ¾d' joined into one figure."""
    out = []
    for a in sorted((a for a in anns if a.get("type") == "pence" and a.get("start") is not None),
                    key=lambda a: a["start"]):
        prev = out[-1] if out else None
        if prev and re.fullmatch(r"\s*[¼½¾]d\s*", a.get("text") or "") \
                and re.search(r"\d d?|\dd\s*$", prev["text"]) and not text[prev["end"]:a["start"]].strip():
            prev.update(end=a["end"], text=prev["text"] + a["text"],
                        label=str(float(prev["label"]) + float(a["label"])))
            continue
        out.append(dict(a))
    return out


def money_of(text, anns, customs_type):
    pence = money_figures(text, anns)
    events = [(m.start(), m.end(), m.lastgroup, None) for m in KEYWORDS.finditer(text)
              if not any(a["start"] <= m.start() < a["end"] for a in pence)]
    events += [(a["start"], a["end"], "money", a) for a in pence]
    events.sort(key=lambda e: (e[0], e[1]))
    figures = []                   # [kind, pence or None, start, end]
    pending, pending_end, incomplete = None, 0, False

    def unread(kind):
        # a keyword whose figure is illegible: "cust' …"
        nonlocal incomplete
        if kind and kind not in ("summa", "residue", "rate"):
            tail = text[pending_end:pending_end + 12]
            if re.match(r"[\s£]*(…|\.\.\.)", tail):
                incomplete = True
                figures.append([kind, None, pending_end, pending_end])

    for start, end, kind, ann in events:
        if kind == "money":
            try:
                amount = float(str(ann.get("label")).replace(",", "."))
            except ValueError:
                amount = None
            before = text[max(0, start - 3):start].rstrip(" £")
            after = text[end:end + 2].lstrip()
            if before.endswith(("…", "...", "[")) or after.startswith(("…", "...")):
                amount, incomplete = None, True
            figures.append([pending, amount, start, end])
            pending = None
            continue
        if kind == "skip":
            # "de residuo subsidii attingente ad X nichil": X was not paid; leave it out
            pending, pending_end = "residue", end
            continue
        if kind == "mark":
            if pending in (None, "summa"):
                pending, pending_end = pending or "custom", end
            continue
        if pending in DUTY and kind in DUTY and {pending, kind} == {"custom", "subsidy"} \
                and re.fullmatch(r"\s*(et|and|&|\+)?\s*", text[pending_end:start]):
            pending, pending_end = "combined", end
            continue
        if kind == "value" and pending in ("summa",):
            pending_end = end
            continue
        if kind == "value" and pending in DUTY and text[start:end] == "ad":
            continue
        unread(pending)
        pending, pending_end = kind, end
    unread(pending)

    figures = [f for f in figures if f[0] != "residue"]
    # what each figure is
    seen_duty = False
    for i, f in enumerate(figures):
        if f[0] == "summa":
            f[0] = "duty_total" if seen_duty else "value_total"
        if f[0] in DUTY:
            seen_duty = True
    total_follows = any(f[0] == "value_total" for f in figures)
    prev, prev_end = None, 0
    for f in figures:
        if f[0] is None:
            # a further item figure has the item's words before it ("£88, 13 peciis … £52")
            described = bool(re.search(r"[A-Za-z]", text[prev_end:f[2]]))
            if customs_type == "wine":
                f[0] = "custom"
            elif (prev == "value" and described) or (total_follows and prev not in DUTY):
                f[0] = "value"
            else:
                f[0] = "unclassified"
        prev, prev_end = f[0], f[3]

    def total(kind):
        amounts = [f[1] for f in figures if f[0] == kind]
        if not amounts or any(a is None for a in amounts):
            return None
        return number(sum(amounts))

    out = {k: total(k) for k in ("value", "value_total", "custom", "subsidy", "combined",
                                 "other", "duty_total", "unclassified")}
    items = [f for f in figures if f[0] == "value"]
    value, basis, disagrees = None, "", False
    if any(f[0] == "value_total" for f in figures):
        totals = [f[1] for f in figures if f[0] == "value_total"]
        if totals[-1] is not None:
            value, basis = number(totals[-1]), "stated total"
            disagrees = out["value"] is not None and len(items) > 1 and out["value"] != value
    elif out["value"] is not None:
        value, basis = out["value"], "single" if len(items) == 1 else "sum of items"
    starts = [e[0] for e in events if e[2] != "skip" and (e[2] != "value" or e[3] or text[e[0]:e[1]] != "ad")]
    nil = bool(re.search(r"(?<![a-z])([Nn]ichil|[Nn]il)(?![a-z])", text))
    return {
        "value_pence": value, "value_basis": basis, "custom_pence": out["custom"],
        "subsidy_pence": out["subsidy"], "custom_subsidy_pence": out["combined"],
        "other_duty_pence": out["other"], "duty_total_stated_pence": out["duty_total"],
        "unclassified_pence": out["unclassified"], "money_incomplete": incomplete,
        "nil_stated": nil, "money_text": text[min(starts):] if starts else "",
        "_disagrees": disagrees, "_figures": len(figures),
    }


# ---------------------------------------------------------------------------
# Places and home ports

class Ports:
    """The gazetteer, and the two sources of a ship's home port: the entry's own words
    ("vocata Marie de <port>") and the editors' index of ships."""

    def __init__(self, data):
        self.places, self.by_form, self.index = [], {}, collections.defaultdict(list)
        self.index_volume = collections.defaultdict(list)
        lp = data / "index_places_lp.tsv"
        self.available_places = lp.exists()
        if self.available_places:
            with open(lp, encoding="utf-8", newline="") as fh:
                self.places = sorted(csv.DictReader(fh, delimiter="\t", quoting=csv.QUOTE_NONE),
                                     key=lambda r: r["id"])
        forms = collections.defaultdict(set)
        titles = {}
        for r in self.places:
            titles[fold(r["title"])] = r["id"]
            for v in [r["title"], *(r.get("variants") or "").split(";")]:
                if fold(v):
                    forms[fold(v)].add(r["id"])
        # a spelling of two places resolves to neither, unless it is one's own name
        self.by_form = {f: next(iter(ids)) for f, ids in forms.items() if len(ids) == 1}
        self.by_form.update(titles)
        self.by_id = {r["id"]: r for r in self.places}

        ix = data / "index_ship_attestations.json"
        self.available_index = ix.exists()
        if self.available_index:
            for e in read_json(ix):
                if not (e.get("home_port_form") or e.get("home_port_heading")):
                    continue
                rec = {"ship": [self.ship_key(x) for x in [e.get("ship_name"), *(e.get("ship_aliases") or [])] if x],
                       "skipper": fold(e.get("skipper") or "").split(),
                       "heading": e.get("home_port_heading") or "", "form": e.get("home_port_form") or ""}
                self.index_volume[e["reference"]].append(rec)
                for page in e.get("pages") or []:
                    self.index[(e["reference"], page)].append(rec)

    @staticmethod
    def ship_key(name):
        s = fold(name).replace("y", "i").replace("ph", "f")
        s = re.sub(r"(.)\1", r"\1", s.replace(" ", ""))
        s = re.sub(r"(us|e|a)$", "", s)
        return {"johanes": "johan", "john": "johan", "joh": "johan", "jon": "johan"}.get(s, s)

    @staticmethod
    def surname_key(name):
        s = fold(name).replace(" ", "").replace("y", "i")
        return re.sub(r"(.)\1", r"\1", s).rstrip("e")

    def resolve(self, form):
        form = re.sub(r"\s*\(.*?\)\s*", " ", form or "").strip()
        return self.by_id.get(self.by_form.get(fold(form)))

    def name_of(self, heading, form):
        place = self.resolve(heading) or self.resolve(form)
        if place:
            return place["title"], place["id"]
        # outside the gazetteer only the editors' own port heading is believed: a bare
        # "de <word>" in the ships-by-name index can be part of the ship's name
        if not heading or re.search(r"not (locali[sz]|named)|unknown|unidentified|omitted", heading, re.I):
            return None
        return heading, ""

    def stated(self, text, ship):
        """'… vocata Marie de Sandewico', '… vocata Flowre de Lyce van Flysshyng, unde …':
        the last 'de/van/of <port>' of the ship's own phrase that the gazetteer knows."""
        if ship is None or ship.get("start") is None:
            return None
        phrase = re.split(r"[,;.\d]| (?:unde|exeunte|eodem|applicuit|versus|pro|cum|die) ",
                          text[ship["start"]:ship["start"] + 80])[0]
        found = None
        for m in re.finditer(r"(?:(?<![\w’'])(?:de|van|of)\s+(?:de\s+)?|(?<![\w])d['’]?(?=[A-ZÀ-Þ]))", phrase):
            words = re.match(r"([\w’'-]+)((?: [A-ZÀ-Þ][\w’'-]+)*)", phrase[m.end():])
            if not words or not words.group(1)[0].isupper():
                continue
            for c in (words.group(1) + words.group(2), words.group(1)):
                place = self.resolve(c)
                if place and place.get("types") == "port":
                    found = place["title"], place["id"]
                    break
        return found

    def indexed(self, volume, pages, ship_name, master_surname):
        """The editors' index entry for this ship, on this page, of this master. One port
        or nothing; where the lading has no page the master must match across the volume."""
        key = self.ship_key(ship_name)
        if not key:
            return None
        surname = self.surname_key(master_surname or "")
        pool = ([r for p in pages for r in self.index.get((volume, p), [])] if pages
                else self.index_volume.get(volume, []) if surname else [])
        same = [r for r in pool if any(
            k == key or SequenceMatcher(None, k, key).ratio() >= 0.85 for k in r["ship"])]
        if surname:
            def agrees(r):
                return any(SequenceMatcher(None, self.surname_key(w), surname).ratio() >= 0.75
                           for w in r["skipper"][1:] or r["skipper"])
            named = [r for r in same if r["skipper"]]
            match = [r for r in named if agrees(r)]
            same = match if named else same
        found = {}
        # prefer the editors' identified heading over the bare spelling
        headed = [r for r in same if r["heading"]] or same
        for r in headed:
            port = self.name_of(r["heading"], r["form"])
            if port:
                found[port] = True
        names = {p[0] for p in found}
        return next(iter(found)) if len(names) == 1 else None

    def of_ship(self, volume, pages, text, anns, masters_anns=()):
        """(name, id, basis) for the first ship annotated in `anns`, or None."""
        ship = next((a for a in anns if a.get("type") == "ship"), None)
        if ship is None:
            return None
        got = self.stated(text, ship)
        if got:
            return (*got, "heading")
        surname = next((a.get("text") for a in [*anns, *masters_anns]
                        if a.get("type") == "master-surname"), None)
        name = re.sub(r"\s+(?:de\s+|d['’]).*$", "", ship.get("text") or "")
        got = self.indexed(volume, pages, name, surname)
        return (*got, "index") if got else None


def page_number(lading):
    n = (lading.get("page") or {}).get("number")
    return n if n and n < 2000 else None     # IV-26 has footnote digits run into some


def page_windows(ladings):
    """For each lading, the edition pages it may be on: its own and, for cargos running
    over, up to the next lading's (at most two more)."""
    numbers = [page_number(l) for l in ladings]
    out = []
    for i, p in enumerate(numbers):
        if not p:
            out.append(([], []))
            continue
        nxt = numbers[i + 1] if i + 1 < len(numbers) else None
        last = min(nxt, p + 2) if nxt and nxt >= p else p
        out.append(([p], list(range(p, last + 1))))
    return out


# ---------------------------------------------------------------------------
# Accounts: the period covered, from the title

MONTHS = {m: i + 1 for i, m in enumerate(
    "jan feb mar apr may june july aug sept oct nov dec".split())}
DATE_RE = re.compile(r"(\d{1,2})\.?\s*(Jan|Feb|Mar|Apr|May|June|July|Aug|Sept|Oct|Nov|Dec)\b\.?"
                     r"(?:\s*(1[345]\d\d)(?:/(\d{1,2}))?)?", re.I)


def period_from_title(title):
    found = [[int(d), MONTHS[m.lower()], int(y) if y else None, dual]
             for d, m, y, dual in DATE_RE.findall(title or "")]
    for i in range(len(found) - 2, -1, -1):
        d, m, y, _ = found[i]
        nd, nm, ny, _ = found[i + 1]
        if y is None and ny is not None:
            found[i][2] = ny - 1 if (m, d) > (nm, nd) else ny
    dates = []
    for d, m, y, dual in found:
        if y is None:
            return None
        if dual and m <= 3:        # "6 Mar. 1509/10": the modern year is the second
            y += 1
        dates.append(f"{y:04d}-{m:02d}-{d:02d}")
    return (min(dates), max(dates)) if dates else None


def michaelmas_year(date):
    if not date:
        return 0
    y, md = int(date[:4]), date[5:]
    return y if md >= "09-29" else y - 1


# ---------------------------------------------------------------------------
# Glossary

def glossary(data):
    raw = read_json(data / "glossary_data.json")
    entries = raw.get("entries", raw)
    out = {}
    for key, e in entries.items():
        if not isinstance(e, dict):
            continue
        matches = {"exact": [], "close": [], "broad": []}
        for a in e.get("aat") or []:
            cid = str(a.get("id") or "")
            if not cid or a.get("uncertain") or a.get("suggested"):
                continue
            prefix = "wd:" if a.get("source") == "wikidata" or cid.startswith("Q") else "aat:"
            kind = "broad" if a.get("broader") else "close" if a.get("match") == "close" else "exact"
            matches[kind].append(prefix + cid)
        head = next((f.get("t") for f in e.get("f") or [] if f.get("w") == 1), None)
        out[key] = {"label": head or key, "groups": list(e.get("groups") or []), **matches}
    return out


# ---------------------------------------------------------------------------
# The build

def names_by_pid(anns, prefix=""):
    """([pid, ...], [name as written, ...]) for the people of one side. Annotations are
    paired by pid where there is one, so a multi-merchant entry gives one name each."""
    people, current, by_pid = [], None, {}
    for a in anns:
        t = a.get("type")
        if t not in (f"{prefix}forename", f"{prefix}surname"):
            continue
        part, pid = t[len(prefix):], a.get("pid")
        if pid is not None and pid in by_pid:
            current = by_pid[pid]
            current.setdefault(part, a.get("text"))
            continue
        if current is None or part == "forename" or part in current or (pid is not None and current.get("pid") is not None):
            current = {"pid": pid}
            people.append(current)
        current[part] = a.get("text")
        if pid is not None:
            current["pid"] = pid
            by_pid[pid] = current
    names = [" ".join(x for x in (p.get("forename"), p.get("surname")) if x) for p in people]
    return uniq(p["pid"] for p in people), uniq(names), [(p["pid"], n) for p, n in zip(people, names)]


def measure_text(m):
    q = ((m.get("quantity") or {}).get("w") or "").strip()
    u = ((m.get("measure") or {}).get("w") or "").strip()
    return f"{q} {u}".strip()


def build(data=DATA):
    gloss = glossary(data)
    ports = Ports(data)
    meta = read_json(data / "accounts_meta.json")["books"]
    persons_raw = read_json(data / "persons.json.gz")

    items, cargos, cargo_persons, ladings = [], [], [], []
    amounts = []
    accounts = {}
    person_stats = collections.defaultdict(lambda: {"merchant": 0, "master": 0, "origins": set(),
                                                    "ports": set(), "name": None})
    net = []                  # per cargo: (merchants, masters [(pid, name)], port ids, concept keys)
    stats = collections.Counter()
    inputs = []

    for path in lading_files(data):
        volume = path.name.replace(".json.gz", "")
        vol = read_json(path)
        rec_path = data / "records" / path.name
        records = read_json(rec_path)["ladings"]
        inputs += [path, rec_path]
        windows = page_windows(vol)
        for li, lad in enumerate(vol):
            lid = lad["lading_id"]
            _, section = account_of(lid)
            acc = f"{volume}-{section}"
            ctype, direction = lad.get("customs_type") or "", direction_of(lad)
            start, end, precision = dates_of(lad)
            common = {"account": acc, "customs_type": ctype, "direction": direction,
                      "date_start": start, "date_end": end, "date_precision": precision}
            label = lad.get("label") or {}
            lanns, ltext = label.get("annotations") or [], label.get("text") or ""
            head_pages, window = windows[li]
            head_port = ports.of_ship(volume, head_pages, ltext, lanns)
            h_ids, _, h_people = names_by_pid(lanns, "master-")

            a = accounts.setdefault(acc, {"volume": volume, "section": section,
                                          "prefix": lid.rsplit("-", 1)[0], "types": [], "dirs": set(),
                                          "dates": [], "ladings": 0, "undated": 0, "cargos": 0, "items": 0})
            a["types"].append(ctype)
            a["dirs"].add(direction)
            a["ladings"] += 1
            if start:
                a["dates"] += [start, end]
            else:
                a["undated"] += 1

            lading_items = 0
            cs = lad.get("cargos") or []
            rec = records.get(lid) or {}
            if set(rec) != {str(i) for i in range(len(cs))}:
                raise SystemExit(f"{lid}: records do not match the cargos; run process.cargo_records --write")
            for ci, cargo in enumerate(cs):
                cid = f"{lid}-{cargo_number(cargo, ci)}"
                uri = f"{BASE_URI}/{cid}"
                text = cargo.get("text") or ""
                anns = cargo.get("annotations") or []
                record = rec[str(ci)]
                rows = record.get("rows") or []

                m_ids, m_names, m_people = names_by_pid(anns)
                origins, roles, words, by_pid = statuses_of(cargo)

                heading = cargo.get("ship_heading") or label
                hanns, htext = heading.get("annotations") or [], heading.get("text") or ""
                own_ids, own_names, own_people = names_by_pid(anns, "master-")
                x_ids, x_names, x_people = names_by_pid(hanns, "master-")
                # a clause of a several-ship cargo may refer back to the heading's master
                from_heading = any((c.get("master") or {}).get("from") == "lading heading"
                                   for c in record.get("carriers") or [])
                if own_people:
                    masters = [(p, n, "cargo") for p, n in own_people]
                    if from_heading:
                        masters += [(p, n, "heading") for p, n in x_people if p not in own_ids]
                else:
                    masters = [(p, n, "heading") for p, n in x_people]

                # ships and their ports
                own_ships = [x for x in anns if x.get("type") == "ship"]
                ship_names, ship_source, found = [], "", []
                if own_ships:
                    ship_source = "cargo"
                    ordered = sorted((x for x in anns if x.get("start") is not None), key=lambda x: x["start"])
                    cuts = [c["s"] for c in record.get("carriers") or []] or [0]
                    for j, s in enumerate(cuts):
                        e = cuts[j + 1] if j + 1 < len(cuts) else len(text) + 1
                        part = [x for x in ordered if (s if j else 0) <= x["start"] < e]
                        got = ports.of_ship(volume, window, text, part)
                        if got:
                            found.append(got)
                    ship_names = uniq(x.get("text") for x in own_ships)
                elif record.get("carriers"):
                    ship_names = uniq((c.get("ship") or {}).get("name") for c in record["carriers"])
                    if ship_names:
                        ship_source = "heading"
                        if head_port:
                            found.append(head_port)
                elif (record.get("frame") or {}).get("ship"):
                    ship_names = [record["frame"]["ship"].get("name")]
                    ship_source = "heading"
                    got = head_port if heading is label else ports.of_ship(volume, window, htext, hanns)
                    if got:
                        found.append(got)
                port_names = joined(f[0] for f in found)
                port_ids = joined(f[1] for f in found)
                port_basis = joined(f[2] for f in found)

                place = next((x for x in anns if x.get("type") == "merchant-place"), None)
                money = money_of(text, anns, ctype)
                stats["value disagrees with sum of items"] += money.pop("_disagrees")
                stats["cargos with a money figure"] += bool(money.pop("_figures"))

                concept_keys = []
                for row in rows:
                    concept = row.get("concept") or {}
                    key = concept.get("key") or ""
                    g = gloss.get(key, {})
                    q = row.get("quantity") or None
                    measure = row.get("measure") or None
                    quals = row.get("qualifiers") or []
                    container = []
                    for c in row.get("container") or []:
                        n = quantity_number(c.get("quantity"))
                        container.append(f"{'' if n is None else n} {c.get('key') or c.get('w')}".strip())
                    other = [f"{kind}:{measure_text(m)}" for kind in ("also", "content", "equiv")
                             for m in row.get(kind) or []]
                    if key:
                        concept_keys.append((key, concept.get("label"), concept.get("groups")))
                    items.append({
                        "item_id": f"{cid}#{row['row_seq']}", "cargo_id": cid, "cargo_uri": uri,
                        "lading_id": lid, **common,
                        "concept_key": key,
                        "concept_label": g.get("label") or concept.get("label") or "",
                        "form": (row.get("span") or {}).get("w") or "",
                        "groups": joined(g.get("groups") or concept.get("groups") or []),
                        "match_exact": joined(g.get("exact", [])), "match_close": joined(g.get("close", [])),
                        "match_broad": joined(g.get("broad", [])),
                        "qualifiers": joined(x.get("canonical") or x.get("w") for x in quals),
                        "qualifier_places": joined((x.get("geo") or {}).get("label") for x in quals),
                        "quantity": quantity_number(q),
                        "quantity_text": ((q or {}).get("w") or "").strip(),
                        "quantity_sign": (q or {}).get("sign") or "",
                        "unit": (measure or {}).get("key") or "",
                        "unit_text": ((measure or {}).get("w") or "").strip(),
                        "packaging": "; ".join(container),
                        "other_measures": "|".join(other),
                        "has_other_measures": bool(other),
                        "quantity_shared": bool(row.get("quantity_shared_with")),
                        "match_quality": concept.get("match_quality") or "",
                    })
                lading_items += len(rows)
                stated, checks = amounts_of(text, anns, rows, ctype)
                keys_by_row = {r["row_seq"]: (r.get("concept") or {}).get("key") or "" for r in rows}
                for amount in stated:
                    seq = amount.pop("row_seq")
                    amounts.append({"item_id": f"{cid}#{seq}", "cargo_id": cid,
                                    "concept_key": keys_by_row[seq], **amount})
                for verdict, _, _ in checks:
                    if ctype == "wool":
                        stats[f"wool stated totals: parts {verdict}"] += 1

                cargos.append({
                    "cargo_id": cid, "cargo_uri": uri, "lading_id": lid, "position": ci, **common,
                    "merchant_name_ids": joined(m_ids), "merchant_names": joined(m_names),
                    "master_name_ids": joined(p for p, _, _ in masters),
                    "master_names": joined(n for _, n, _ in masters),
                    "master_source": joined(s for _, _, s in masters),
                    "status_origin": joined(origins), "status_roles": joined(roles),
                    "status_text": joined(words),
                    "merchant_place": (place or {}).get("text") or "",
                    "merchant_place_id": ((place or {}).get("geo") or {}).get("id") or "",
                    "ship_names": joined(ship_names), "ship_source": ship_source,
                    "home_port": port_names, "home_port_ids": port_ids, "home_port_basis": port_basis,
                    **money, "n_items": len(rows), "text": text,
                })

                # who is in it
                for pid in m_ids:
                    own = by_pid.get(pid) or (origins if len(m_ids) == 1 else [])
                    cargo_persons.append({"cargo_id": cid, "name_id": pid, "role": "merchant",
                                          "source": "cargo", "status_origin": joined(own)})
                    st = person_stats[pid]
                    st["merchant"] += 1
                    st["origins"].update(own)
                seen = set()
                for pid, name, source in masters:
                    if pid is None or pid in seen:
                        continue
                    seen.add(pid)
                    cargo_persons.append({"cargo_id": cid, "name_id": pid, "role": "master",
                                          "source": source, "status_origin": ""})
                    st = person_stats[pid]
                    st["master"] += 1
                    if len(found) == 1 and len(masters) == 1:
                        st["ports"].add(found[0][0])
                for pid, name in [*m_people, *[(p, n) for p, n, _ in masters]]:
                    if pid is not None and not person_stats[pid]["name"]:
                        person_stats[pid]["name"] = name
                net.append((m_ids, uniq((p, n) for p, n, _ in masters),
                            uniq((f[0], f[1]) for f in found), concept_keys))

            a["cargos"] += len(cs)
            a["items"] += lading_items
            date_info = lad.get("date") or {}
            ladings.append({
                "lading_id": lid, "lading_uri": f"{BASE_URI}/{lid}", **common,
                "date_stated": date_info.get("stated") or "",
                "date_inferred": bool(date_info.get("inferred")),
                "overland": bool(lad.get("overland")),
                "page": page_number(lad),
                "heading_text": ltext,
                "ship_name": joined(x.get("text") for x in lanns if x.get("type") == "ship"),
                "master_name_ids": joined(h_ids),
                "home_port": head_port[0] if head_port else "",
                "home_port_ids": head_port[1] if head_port else "",
                "home_port_basis": head_port[2] if head_port else "",
                "n_cargos": len(cs), "n_items": lading_items,
            })
            for pid, name in h_people:
                if pid is not None and not person_stats[pid]["name"]:
                    person_stats[pid]["name"] = name

    persons = []
    for pid in sorted(set(person_stats) | {int(k) for k in persons_raw}):
        p = persons_raw.get(str(pid)) or {}
        st = person_stats.get(pid)
        name = (st or {}).get("name") or ""
        stats["name ids on ladings but not in persons.json"] += not p
        persons.append({
            "name_id": pid,
            "forename": p.get("forename") or ("" if p else name.rsplit(" ", 1)[0] if " " in name else name),
            "surname": p.get("surname") or ("" if p else name.rsplit(" ", 1)[1] if " " in name else ""),
            "year_min": p.get("year_min"), "year_max": p.get("year_max"),
            "n_cargos_merchant": st["merchant"] if st else 0,
            "n_cargos_master": st["master"] if st else 0,
            "status_origin": ";".join(sorted(st["origins"])) if st else "",
            "home_ports": ";".join(sorted(st["ports"])) if st else "",
        })

    account_rows = []
    for acc, a in accounts.items():
        book = meta.get(a["volume"]) or {}
        m = (book.get("accounts") or {}).get(a["section"]) or {}
        title = m.get("title") or book.get("title") or ""
        period = period_from_title(m.get("title") or "")
        basis = "title"
        if not period:
            basis = "lading dates"
            period = (min(a["dates"]), max(a["dates"])) if a["dates"] else ("", "")
        account_rows.append({
            "account": acc, "volume": a["volume"], "lading_prefix": a["prefix"], "title": title,
            "customs_type": joined(a["types"]), "period_from": period[0], "period_to": period[1],
            "period_basis": basis, "period_text": title,
            "date_min": min(a["dates"], default=""), "date_max": max(a["dates"], default=""),
            "lading_unit": (m.get("lading_unit") or {}).get("value") or "unknown",
            "date_basis": (m.get("date_basis") or {}).get("value") or "unknown",
            "directions": ";".join(sorted(a["dirs"])), "n_ladings": a["ladings"],
            "n_undated": a["undated"], "n_cargos": a["cargos"], "n_items": a["items"],
        })
    stats["ladings dated outside their account's title period"] = sum(
        1 for l in ladings if l["date_start"] and l["date_precision"] == "day"
        for x in [next(r for r in account_rows if r["account"] == l["account"])]
        if x["period_basis"] == "title" and not x["period_from"] <= l["date_start"] <= x["period_to"])

    places = []
    for r in ports.places:
        places.append({
            "place_id": r["id"], "name": r["title"], "type": r.get("types") or "",
            "lat": r.get("lat") or "", "lon": r.get("lon") or "",
            "geo_source": r.get("geo_source") or "", "geo_id": r.get("geo_id") or "",
            "ccodes": r.get("ccodes") or "", "county": r.get("county") or "",
            "country": r.get("country") or "", "match": r.get("whg_match") or "",
            "variants": r.get("variants") or "", "description": r.get("description") or "",
        })

    inputs += [data / n for n in ("glossary_data.json", "accounts_meta.json", "persons.json.gz",
                                  "index_places_lp.tsv", "index_ship_attestations.json")]
    h = hashlib.sha256(Path(__file__).read_bytes())
    h.update(Path(__file__).with_name("amounts.py").read_bytes())
    for p in inputs:
        if p.exists():
            raw = p.read_bytes()
            h.update(p.name.encode())
            h.update(gzip.decompress(raw) if p.suffix == ".gz" else raw)
    js = ROOT / "docs" / "js" / "db_operations.js"
    versions = re.findall(r"db\.version\((\d+)\)", js.read_text(encoding="utf-8")) if js.exists() else []
    return {
        "tables": {"items": items, "item_amounts": amounts, "cargos": cargos, "cargo_persons": cargo_persons,
                   "ladings": ladings, "persons": persons, "accounts": account_rows, "places": places},
        "net": net, "stats": stats, "stamp": h.hexdigest()[:16],
        "data_version": max(map(int, versions), default=None), "ports": ports,
    }


# ---------------------------------------------------------------------------
# Writing

def gz_bytes(payload: bytes) -> bytes:
    buf = io.BytesIO()
    with gzip.GzipFile(filename="", fileobj=buf, mode="wb", mtime=0, compresslevel=9) as fh:
        fh.write(payload)
    return buf.getvalue()


def cell(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    return v


def csv_bytes(rows, columns):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(columns)
    for r in rows:
        w.writerow([cell(r.get(c)) for c in columns])
    return buf.getvalue().encode("utf-8")


def datapackage(built):
    missing = []
    if not built["ports"].available_places:
        missing.append("The gazetteer was not available to this build: places is empty and no home port is resolved.")
    if not built["ports"].available_index:
        missing.append("The editors' index of ships was not available to this build: home ports come from headings only.")
    resources = []
    for name, description, columns in TABLES:
        schema = {"fields": [{"name": c, "type": t, "description": d} for c, t, d in columns],
                  "missingValues": [""]}
        key = {"items": "item_id", "cargos": "cargo_id", "ladings": "lading_id", "persons": "name_id",
               "accounts": "account", "places": "place_id"}.get(name)
        if key:
            schema["primaryKey"] = key
        resources.append({"name": name.replace("_", "-"), "path": f"{name}.csv.gz", "format": "csv",
                          "mediatype": "text/csv", "compression": "gz", "encoding": "utf-8",
                          "profile": "tabular-data-resource", "description": description,
                          "rows": len(built["tables"][name]), "schema": schema})
    return {
        "profile": "tabular-data-package",
        "name": "london-customs-accounts-tables",
        "title": "London Customs Accounts, 1380-1560: tidy tables",
        "homepage": BASE_URI,
        "id": DOI,
        "licenses": [{"name": "CC-BY-4.0", "path": "https://creativecommons.org/licenses/by/4.0/",
                      "title": "Creative Commons Attribution 4.0 International"}],
        "citation": "Colson, J., Scheltjens, W., Benbow, E., Gadd, S., & Grove-Gordillo, M. London Customs "
                    f"Accounts, 1380-1560: machine-readable data and research tools [Data set]. Zenodo. {DOI}. "
                    "Derived from the transcriptions of Stuart Jenks.",
        "sources": [{"title": "Stuart Jenks (ed.), The London Customs Accounts (transcriptions, CC BY 4.0)"}],
        "build": {"stamp": built["stamp"], "data_version": built["data_version"]},
        "caveats": CAVEATS + missing,
        "resources": resources,
    }


def dictionary(values):
    out = {}
    for v in values:
        out.setdefault(v, len(out))
    return out


def analysis_files(built):
    t, stamp = built["tables"], built["stamp"]
    ladings, cargos, items, accounts = t["ladings"], t["cargos"], t["items"], t["accounts"]
    types = dictionary(sorted({l["customs_type"] for l in ladings}))
    precisions = dictionary(sorted({l["date_precision"] for l in ladings}))
    lunits = dictionary(sorted({a["lading_unit"] for a in accounts}))
    acc = dictionary(a["account"] for a in accounts)
    unit_of = {a["account"]: lunits[a["lading_unit"]] for a in accounts}
    lix = {l["lading_id"]: i for i, l in enumerate(ladings)}
    cix = {c["cargo_id"]: i for i, c in enumerate(cargos)}

    def unit_key(i):
        return i["unit"] or (f"~{i['unit_text'].lower()}" if i["unit_text"] else "")

    amounts = t["item_amounts"]

    def amount_unit(a):
        return "" if a["unit"] == NONE_UNIT else a["unit"]

    units = dictionary([""] + sorted(({unit_key(i) for i in items} | {amount_unit(a) for a in amounts}) - {""}))
    concept_info = {}
    for keys in (n[3] for n in built["net"]):
        for key, label, groups in keys:
            concept_info.setdefault(key, (label, groups))
    for i in items:
        if i["concept_key"]:
            concept_info[i["concept_key"]] = (i["concept_label"], i["groups"].split(";") if i["groups"] else [])
    concepts = dictionary(sorted(concept_info))
    groups = dictionary(sorted({g for _, gs in concept_info.values() for g in gs or []}))
    ports = dictionary(sorted({p for n in built["net"] for p in n[2]}))

    def port_info(name, pid):
        r = built["ports"].by_id.get(pid) or {}
        return {"id": pid, "name": name, "lat": float(r["lat"]) if r.get("lat") else None,
                "lon": float(r["lon"]) if r.get("lon") else None}

    meta = {
        "stamp": stamp, "data_version": built["data_version"],
        "types": list(types), "directions": DIRECTIONS, "precisions": list(precisions),
        "lading_units": list(lunits),
        "accounts": [{"id": a["account"], "volume": a["volume"], "title": a["title"],
                      "types": a["customs_type"].split(";"), "lading_unit": a["lading_unit"],
                      "date_basis": a["date_basis"], "from": a["period_from"], "to": a["period_to"],
                      "n_ladings": a["n_ladings"], "n_cargos": a["n_cargos"]} for a in accounts],
        "units": list(units), "groups": list(groups),
        "concepts": [{"key": k, "label": concept_info[k][0],
                      "groups": [groups[g] for g in concept_info[k][1] or []]} for k in concepts],
        "statuses": STATUSES,
        "ports": [port_info(*p) for p in ports],
    }

    def day(d):
        return int(d.replace("-", "")) if d else 0

    lad = {
        "stamp": stamp, "n": len(ladings), "id": [l["lading_id"] for l in ladings],
        "date": [day(l["date_start"]) for l in ladings], "date_end": [day(l["date_end"]) for l in ladings],
        "precision": [precisions[l["date_precision"]] for l in ladings],
        "year": [int(l["date_start"][:4]) if l["date_start"] else 0 for l in ladings],
        "mich_year": [michaelmas_year(l["date_start"]) for l in ladings],
        "type": [types[l["customs_type"]] for l in ladings],
        "dir": [DIRECTIONS.index(l["direction"]) for l in ladings],
        "account": [acc[l["account"]] for l in ladings],
        "lading_unit": [unit_of[l["account"]] for l in ladings],
        "n_cargos": [l["n_cargos"] for l in ladings],
    }

    def flags(c):
        return (bool(c["money_incomplete"]) | bool(c["nil_stated"]) << 1
                | (c["value_basis"] == "sum of items") << 2 | (c["value_basis"] == "stated total") << 3)

    car = {
        "stamp": stamp, "n": len(cargos),
        "lading": [lix[c["lading_id"]] for c in cargos],
        "no": [c["cargo_id"][len(c["lading_id"]) + 1:] for c in cargos],
        "status": [sum(1 << STATUSES.index(s) for s in c["status_origin"].split(";") if s) for c in cargos],
        "value": [c["value_pence"] for c in cargos], "custom": [c["custom_pence"] for c in cargos],
        "subsidy": [c["subsidy_pence"] for c in cargos],
        "combined": [c["custom_subsidy_pence"] for c in cargos],
        "other": [c["other_duty_pence"] for c in cargos],
        "unclassified": [c["unclassified_pence"] for c in cargos],
        "flags": [int(flags(c)) for c in cargos], "n_items": [c["n_items"] for c in cargos],
    }
    itm = {
        "stamp": stamp, "n": len(items),
        "cargo": [cix[i["cargo_id"]] for i in items],
        "concept": [concepts[i["concept_key"]] if i["concept_key"] else -1 for i in items],
        "unit": [units[unit_key(i)] for i in items],
        "qty": [i["quantity"] for i in items],
        "flags": [int(bool(i["has_other_measures"]) | bool(i["quantity_shared"]) << 1
                      | bool(i["packaging"]) << 2 | (i["match_quality"] == "implied") << 3) for i in items],
    }
    iix = {i["item_id"]: n for n, i in enumerate(items)}
    am = sorted(amounts, key=lambda a: iix[a["item_id"]])
    amt = {
        "stamp": stamp, "n": len(am),
        "item": [iix[a["item_id"]] for a in am],
        "unit": [units[amount_unit(a)] for a in am],
        "qty": [a["quantity"] for a in am],
        "flags": [int((a["role"] == "container") | (a["basis"] == "stated total") << 1
                      | (a["basis"] == "sum of parts") << 2 | bool(a["flag"]) << 3) for a in am],
    }
    # a master key is a name group where there is one, else the name as written, folded
    master_keys, master_dict = {}, []

    def master_index(pid, name):
        key = ("p", pid) if pid is not None else ("n", fold(name))
        if key not in master_keys:
            master_keys[key] = len(master_dict)
            master_dict.append([pid, name])
        return master_keys[key]

    network = {
        "stamp": stamp, "n": len(cargos),
        "merchants": [n[0] for n in built["net"]],
        "masters": [uniq(master_index(p, name) for p, name in n[1]) for n in built["net"]],
        "master_dict": master_dict,
        "concepts": [uniq(concepts[k] for k, _, _ in n[3]) for n in built["net"]],
        "ports": [[ports[p] for p in n[2]] for n in built["net"]],
    }
    used = sorted({p for n in built["net"] for p in n[0]} | {p for p, _ in master_dict if p is not None})
    by_id = {p["name_id"]: p for p in t["persons"]}
    per = {"stamp": stamp, "n": len(used), "pid": used,
           "forename": [by_id[p]["forename"] for p in used], "surname": [by_id[p]["surname"] for p in used]}
    return {"meta": meta, "ladings": lad, "cargos": car, "items": itm, "amounts": amt,
            "network": network, "persons": per}


def write(built, out):
    tables_dir, analysis_dir = out / "tables", out / "analysis"
    tables_dir.mkdir(parents=True, exist_ok=True)
    analysis_dir.mkdir(parents=True, exist_ok=True)
    members = []
    for name, _, columns in TABLES:
        payload = gz_bytes(csv_bytes(built["tables"][name], [c for c, _, _ in columns]))
        (tables_dir / f"{name}.csv.gz").write_bytes(payload)
        members.append((f"{name}.csv.gz", payload))
    package = (json.dumps(datapackage(built), ensure_ascii=False, indent=1) + "\n").encode("utf-8")
    (tables_dir / "datapackage.json").write_bytes(package)
    members.append(("datapackage.json", package))
    with zipfile.ZipFile(tables_dir / ZIP_NAME, "w") as z:
        for name, payload in members:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.external_attr = 0o644 << 16
            z.writestr(info, payload, compress_type=zipfile.ZIP_STORED)
    for name, obj in analysis_files(built).items():
        payload = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        (analysis_dir / f"{name}.json.gz").write_bytes(gz_bytes(payload))


# ---------------------------------------------------------------------------
# --check

# What may not stand between a quantity and its unit: another number, a break in the
# entry, or a unit word, which is then the number's real unit.
NOT_ONE_MEASURE = re.compile(
    r"[0-9¼½¾⅛⅜⅝⅞⅓⅔;£…]|\bsum+a\b|\b(?:centen|m[i]ll?iar|duoden|dos+en|gros\b|gro[sc]+e\b|doliis?\b|"
    r"bar+ell|ulnas|last)", re.I)


def cross_pairs(text, rows):
    """The (quantity, measure) pairs of a record that are not one stated measure of the text.
    Written apart from process.cargo_records, which makes the pairs."""
    out = []
    for row in rows:
        pairs = [(row.get("quantity"), row.get("measure"))]
        pairs += [(m.get("quantity"), m.get("measure"))
                  for kind in ("also", "content", "equiv") for m in row.get(kind) or []]
        for q, m in pairs:
            if q and m and (m["s"] < q["e"] - 1 or NOT_ONE_MEASURE.search(text[q["e"]:m["s"]])):
                out.append(f"{(q.get('w') or '').strip()} + {(m.get('w') or '').strip()}")
    return out


def check(data, out):
    """Reconcile the written files against the ladings and records, read afresh."""
    tables_dir, analysis_dir = out / "tables", out / "analysis"
    problems = []

    def expect(ok, message):
        print(("  ok    " if ok else "  FAIL  ") + message)
        if not ok:
            problems.append(message)

    lading_ids, cargo_ids, rows_by_cargo = [], [], collections.Counter()
    crossed = []
    for path in lading_files(data):
        records = read_json(data / "records" / path.name)["ladings"]
        for lad in read_json(path):
            lading_ids.append(lad["lading_id"])
            for i, c in enumerate(lad.get("cargos") or []):
                cid = f"{lad['lading_id']}-{cargo_number(c, i)}"
                cargo_ids.append(cid)
                record = records[lad["lading_id"]][str(i)]
                rows_by_cargo[cid] += len(record["rows"])
                if record.get("from") == "published spans":
                    crossed += [f"{cid} {pair}" for pair in cross_pairs(c.get("text") or "", record["rows"])]
    n_rows = sum(rows_by_cargo.values())
    print(f"source: {len(lading_ids):,} ladings, {len(cargo_ids):,} cargos, {n_rows:,} commodity rows")
    expect(bool(cargo_ids) and bool(n_rows), "the source is not empty")
    expect(len(set(lading_ids)) == len(lading_ids), "source lading identifiers are unique")
    expect(len(set(cargo_ids)) == len(cargo_ids), "source cargo identifiers are unique")
    expect(not crossed, f"records: every quantity is paired with its own unit ({len(crossed):,} are not"
                        + (f", e.g. {'; '.join(crossed[:3])})" if crossed else ")"))

    csv.field_size_limit(10 ** 7)

    def table(name):
        with gzip.open(tables_dir / f"{name}.csv.gz", "rt", encoding="utf-8", newline="") as fh:
            return list(csv.DictReader(fh))

    ladings = [r["lading_id"] for r in table("ladings")]
    cargos = table("cargos")
    items = table("items")
    ids = [r["cargo_id"] for r in cargos]
    expect(sorted(ladings) == sorted(lading_ids), f"ladings table: {len(ladings):,} rows, same identifiers")
    expect(len(set(ids)) == len(ids), "cargos table: no identifier duplicated")
    expect(set(ids) == set(cargo_ids) and len(ids) == len(cargo_ids),
           f"cargos table: {len(ids):,} rows, no identifier lost or invented")
    per = collections.Counter(r["cargo_id"] for r in items)
    expect(len(items) == n_rows, f"items table: {len(items):,} rows")
    expect(+per == +rows_by_cargo, "items table: every cargo has the rows its record has")
    expect(all(int(c["n_items"]) == rows_by_cargo[c["cargo_id"]] for c in cargos), "cargos.n_items agrees")
    expect(len({r["item_id"] for r in items}) == len(items), "items table: item_id unique")
    amounts = table("item_amounts")
    item_cargo = {r["item_id"]: r["cargo_id"] for r in items}
    expect(bool(amounts) and all(item_cargo.get(r["item_id"]) == r["cargo_id"] for r in amounts),
           f"item_amounts: {len(amounts):,} rows, each of an item of that cargo")
    expect(len({(r["item_id"], r["unit"]) for r in amounts}) == len(amounts),
           "item_amounts: one row per item and unit, so a unit cannot be counted twice")
    expect(all(r["unit"] and (r["quantity"] != "") == (r["basis"] != "not readable") for r in amounts),
           "item_amounts: every row has a unit, and a quantity unless 'not readable'")
    # independent of process/amounts.py: a row whose only measure is the one nearest the noun
    halves = collections.defaultdict(list)          # nor "2 dimidiis pipis": half-pipes
    for r in amounts:
        halves[r["item_id"]].append(r["unit"])
    plain = {r["item_id"]: r for r in items
             if r["quantity"] and not r["has_other_measures"] == "true" and r["unit"]
             # not these: "6 centenis lb." is six hundreds, where items has "pound" or "dozen"
             and r["unit"] not in ("pound", "dozen", "gross", "vasa")
             and not any(a.startswith("~half ") for a in halves.get(r["item_id"], ()))
             and r["customs_type"] in ("petty", "tunnage")}
    mine = collections.defaultdict(dict)
    for r in amounts:
        mine[r["item_id"]][r["unit"]] = r["quantity"]
    agree = sum(1 for i, r in plain.items() if mine[i].get(r["unit"]) == r["quantity"])
    expect(len(plain) > 1000 and agree / len(plain) > 0.98,
           f"item_amounts agrees with items on {agree:,} of {len(plain):,} petty/tunnage rows with one measure")
    persons = {r["name_id"] for r in table("persons")}
    linked = table("cargo_persons")
    expect(all(r["name_id"] in persons for r in linked) and bool(linked),
           f"cargo_persons: {len(linked):,} links, every name id in persons")
    accounts = table("accounts")
    expect(sum(int(a["n_cargos"]) for a in accounts) == len(cargo_ids)
           and sum(int(a["n_ladings"]) for a in accounts) == len(lading_ids)
           and sum(int(a["n_items"]) for a in accounts) == n_rows,
           f"accounts: {len(accounts)} accounts whose counts add up")
    expect(all(a["period_from"] and a["period_from"] <= a["period_to"] for a in accounts),
           "accounts: every account has a period")

    package = read_json(tables_dir / "datapackage.json")
    for res in package["resources"]:
        with gzip.open(tables_dir / res["path"], "rt", encoding="utf-8", newline="") as fh:
            reader = csv.reader(fh)
            header = next(reader)
            count = sum(1 for _ in reader)
        expect(header == [f["name"] for f in res["schema"]["fields"]] and count == res["rows"],
               f"datapackage describes {res['path']} ({count:,} rows)")
    with zipfile.ZipFile(tables_dir / ZIP_NAME) as z:
        expect(z.testzip() is None and len(z.namelist()) == len(package["resources"]) + 1
               and all(z.read(n) == (tables_dir / n).read_bytes() for n in z.namelist()),
               "zip holds exactly the files beside it")

    a = {n: read_json(analysis_dir / f"{n}.json.gz")
         for n in ("meta", "ladings", "cargos", "items", "amounts", "network", "persons")}
    expect({x["stamp"] for x in a.values()} == {package["build"]["stamp"]}, "one build stamp throughout")
    lad, car, itm, net = a["ladings"], a["cargos"], a["items"], a["network"]
    expect(sorted(lad["id"]) == sorted(lading_ids), "analysis/ladings: same identifiers")
    rebuilt = [f"{lad['id'][l]}-{no}" for l, no in zip(car["lading"], car["no"])]
    expect(rebuilt == ids, "analysis/cargos: identifiers rebuild, in the tables' order")
    expect(itm["n"] == n_rows and [rebuilt[c] for c in itm["cargo"]] == [r["cargo_id"] for r in items],
           "analysis/items: same rows against the same cargos")
    amt = a["amounts"]
    names = [r["item_id"] for r in items]
    expect([(names[i], a["meta"]["units"][u] or "(none)") for i, u in zip(amt["item"], amt["unit"])]
           == sorted(((r["item_id"], r["unit"]) for r in amounts),
                     key=lambda k, at={x: n for n, x in enumerate(names)}: at[k[0]])
           and amt["item"] == sorted(amt["item"]), "analysis/amounts: the same rows as item_amounts")
    lengths_ok = all(len(v) == x["n"] for x in (lad, car, itm, amt, net, a["persons"])
                     for k, v in x.items() if isinstance(v, list) and k != "master_dict")
    expect(lengths_ok, "analysis arrays all have n entries")
    used = {p for m in net["merchants"] for p in m} | {p for p, _ in net["master_dict"] if p is not None}
    expect(used == set(a["persons"]["pid"]), "analysis/persons covers the network's name ids")
    print("check passed" if not problems else f"check FAILED: {len(problems)} problem(s)")
    return 1 if problems else 0


# ---------------------------------------------------------------------------

def report(built, out):
    t = built["tables"]
    cargos, items = t["cargos"], t["items"]
    print(f"stamp {built['stamp']} (data version {built['data_version']})")
    for name, rows in t.items():
        print(f"  {name:14} {len(rows):9,} rows")

    def share(rows, test, label):
        n = sum(1 for r in rows if test(r))
        print(f"  {label:34} {n:9,}  {100 * n / max(len(rows), 1):5.1f}%")

    print("coverage of cargos:")
    for col in ("merchant_name_ids", "master_name_ids", "status_origin", "status_roles", "ship_names",
                "home_port", "merchant_place", "value_pence", "custom_pence", "subsidy_pence",
                "custom_subsidy_pence", "other_duty_pence", "duty_total_stated_pence",
                "unclassified_pence"):
        share(cargos, lambda r: r[col] not in (None, ""), col)
    share(cargos, lambda r: r["money_incomplete"], "money_incomplete")
    print("coverage of items:")
    for col in ("concept_key", "quantity", "unit", "packaging", "other_measures", "match_exact"):
        share(items, lambda r: r[col] not in (None, ""), col)
    for k, v in sorted(built["stats"].items()):
        print(f"  {k}: {v:,}")
    for sub in ("tables", "analysis"):
        for p in sorted((out / sub).iterdir()):
            if p.is_file():
                print(f"  {p.stat().st_size / 1e6:7.2f} MB  {sub}/{p.name}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--check", action="store_true", help="reconcile the written files; write nothing")
    ap.add_argument("--out", type=Path, default=DATA, help="default: docs/data")
    args = ap.parse_args()
    if args.check:
        return check(DATA, args.out)
    built = build(DATA)
    if not built["ports"].available_places or not built["ports"].available_index:
        print("WARNING: gazetteer or ship index absent: places/home ports will be incomplete", file=sys.stderr)
    write(built, args.out)
    report(built, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
