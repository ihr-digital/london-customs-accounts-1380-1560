"""
How much of each lot the entry states, per unit (the item_amounts table of process.build_tables).

A cargo record gives each commodity a `quantity` and `measure` (the pair nearest the noun)
and the further pairs in `also`. "5 sacci, 2 clavi lane" is therefore 2 cloves with 5 sacks
beside it. This module reads all the pairs of a lot and says, for each unit separately, what
the entry states in that unit:

  * parts in the same unit are added ("2 saccis, 23 clavis; 2 saccis, 23 clavis");
  * where a stated total covers them ("... Summa 4½ sacci, 9 clavi lane"), the total is used
    once and the parts are not added to it;
  * nothing is converted, and different units are never added;
  * what a lot contains, weighs or makes is left out, as are counts of "which" (unde,
    wherof), breakdowns after videlicet, restatements in the wool duty clauses, figures for
    each piece or package, and figures that plainly belong to another lot;
  * a unit with an illegible part has NO quantity (not a partial sum).

Standard library only. The wool conversion of 52 cloves to the sack is used ONLY to test
whether parts agree with a stated total, never in a published quantity.
"""
from __future__ import annotations

import collections
import re

NONE_UNIT = "(none)"
CLOVES_PER_SACK = 52          # for checking totals only
WOOL_FAMILY = {"sack", "clove"}
UNIT_TYPES = ("unit", "commodity-unit")

NUMBER_WORDS = {w: n for n, ws in {
    1: "unus una unum", 2: "duo duae due", 3: "tres tria", 4: "quatuor quattuor", 5: "quinque",
    6: "sex", 7: "septem", 8: "octo", 9: "novem", 10: "decem", 11: "undecim", 12: "duodecim",
    13: "tredecim", 14: "quatuordecim", 15: "quindecim", 16: "sedecim", 17: "septendecim",
    18: "octodecim", 19: "novemdecim", 20: "viginti"}.items() for w in ws.split()}
# further spellings and case forms, read where a figure has already been identified as one
MORE_NUMBERS = {"sexdecim": 16, "septemdecim": 17, "quyndecim": 15, "unam": 1, "uno": 1, "duos": 2,
                "duas": 2, "duobus": 2, "duabus": 2, "tribus": 3}
FRACTIONS = {"¼": 0.25, "½": 0.5, "¾": 0.75, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
             "⅓": 1 / 3, "⅔": 2 / 3}

# words that follow a container: "1 bala cum", "1 maunde continente"
HOLDS = re.compile(r"^\s*,?\s*(?:(?:parv|magn)\w*\s+)?(?:cum|with|contin\w*|content\w*|conten\w*|conteyn\w*|"
                   r"contayn\w*|tenen\w*)\b", re.I)
# "uno fardello et 1 cista cum": the chest has no figure of its own, but both hold what follows
CHEST_HOLDS = re.compile(r"^[\s,]*(?:et\s+)?(?:(?:una?|uno|\d+)\s+)?(?:parv\w+\s+)?cist(?:a|is)\s+"
                         r"(?:cum|contin\w*)\b", re.I)
PIECES = {NONE_UNIT, "pecia", "pannus", "roll", "~peces"}
NEVER_CONTAINER = {NONE_UNIT, "pannus", "pecia", "virga", "ell", "pound", "hundred", "dozen", "gross",
                   "clove", "yard", "pair", "timber", "dicker", "thousand"}
CONTENT_LEAD = re.compile(r"(?:contin\w*|content\w*|conten\w*|conteyn\w*|contayn\w*)\W*(?:ad\s+)?$", re.I)
EQUIV_LEAD = re.compile(r"(?:ponder\w*|facien\w*|facient\w*|weying\w*)\W*(?:ad\s+)?$", re.I)
IN_TOTO = re.compile(r"\bin\s+(?:toto|all)\s*(?:ad\s+)?(?:[—–-]\s*)?$", re.I)
OF_WHICH = re.compile(r"\bunde\s+(?:(?:extra|stage|de)\s+)?$", re.I)
EACH_LEAD = re.compile(r"(?:qualibet|quolibet|cuiuslibet)\b[^;£]{0,40}$", re.I)
# "1000 lb. le pec": each piece weighs that. Not "16 peciis precii le pece 60s", a price.
EACH_AFTER = re.compile(r"^(?:(?!\b(?:precii|price|at|valor\w*)\b)[^\d;,.]){0,20}?\b(?:le|the)\s+pec", re.I)
# "8 dossenas quolibet casse": the words after a figure say it is for each package
EACH_NEXT = re.compile(r"\s*(?:in\s+)?(?:qualibet|quolibet)\s+[^\W\d_]+")
EYCHE = re.compile(r"\b(?:eyche|eche|each|every)\s+(?:contin\w*|content\w*|conteyn\w*)", re.I)
IN_EVERY = re.compile(r"\bin\s+(?:every|everye|eche)\b", re.I)
WHEROF = re.compile(r"\bwher+[\s-]*[eo]*of+\b", re.I)
VIDELICET = re.compile(r"\b(?:videlicet|viz\b|scilicet)", re.I)
DUTY = re.compile(r"\b(?:custum|cust\b|cust['’]|subs|sub['’]|sb['’])", re.I)
RESIDUE = re.compile(r"\bde\s+residuo|\bparcell\w*\s+dict", re.I)
DE_PARTE = re.compile(r"\bde\s+parte\s+$", re.I)
SUMMA = re.compile(r"\b[Ss]u[m]+a\b(?:\s+totalis\b)?(?:\s+patet\b)?(?:\s*[.:]?\s*[—–-]?\s*[Ss]umm?a\b)?")
WOOL_SUMMA = re.compile(SUMMA.pattern + r"|\bin toto\b")
BEFORE_SUMMA = re.compile(r"(?:[.;:,—–\]]|\b(?:clav\w*|sacc?\w*|lane))\s*$")
NUMBER = r"(?:\d[\d,]*\s?[¼½¾⅛⅜⅝⅞⅓⅔]?|[¼½¾⅛⅜⅝⅞⅓⅔]|(?:%s)\b)" % "|".join(NUMBER_WORDS)
WOOL_TOTAL = re.compile(r"[\s,:—–]*(?:et\s+)?(?P<n>%s)\*?\s*(?P<u>sac+\w*|sak\w*|clav\w*)(?:\s+clavi\b)?" % NUMBER, re.I)
WOOL_FIGURE = re.compile(r"(?<![\w¼½¾])(?<!\d,)(?P<n>%s)\*?\s*(?P<u>sac+\w*|sak\w*|clav(?:i|is|us|o|os)\b)" % NUMBER, re.I)
COMPOUND = re.compile(r"\*?\s*(?:parv\w+\s+)?(?P<mult>centen\w*|miliar\w*|mille\b|duoden\w*|dos+en\w*|gros+e?\b)"
                      r"\.?\s+(?:vasorum\s+)?lb\b\.?", re.I)
# "22 dimidiis peciis" are 22 half-pieces: a unit of their own, never counted as 22 pieces
HALF = re.compile(r"\*?\s*(?:parv\w+\s+)?(?:dimidi(?:is|os|as|ibus|a|us|um|o)\b(?!\s+gran)|"
                  r"half[e]?\s+(?=pec|pac|pak|fard|bal|pip|barr?el))", re.I)
HALF_UNIT = "~half "
MULTIPLES = [("centen", "hundredweight"), ("mil", "thousandweight_2"), ("duoden", "~dozen pound"),
             ("dos", "~dozen pound"), ("gros", "~gross pound")]
# words that may stand between two measures of ONE lot ("10 pannis, 16 virgis sine grano");
# any other word is some other goods, which the record did not recognise
BETWEEN_MEASURES = re.compile(
    r"(?:et|and|ac|more|extra|cum|with|parv\w*|magn\w*|dimidi\w*|large|stricti|lati|longi|long\w*|s?c?h?ort\w*|"
    r"curt\w*|sine|grano|de|in|scarleta|colorat\w*|albi?|crudi?|vasorum|stanni|lb|centen\w*|miliar\w*|dos+en\w*|"
    r"duoden\w*|gros+|cist\w*|una?|uno|facien\w*|vini|dulcis|half|quarter|a|broad|brode?|northern?|western|"
    r"clothes|clothys|panni)$", re.I)
ELLIPSIS = r"(?:…|\.\.\.)"
ILLEGIBLE_UNIT = re.compile(ELLIPSIS + r"[\]\*\s½¼¾]*(?P<u>sac+\w*|clav\w*|doli\w*|pip\w*|pann\w*|peci\w*|"
                            r"bal\w*|barel\w*|ulnis|ulnas|virg\w*|lb\b|centen\w*|dossen\w*)", re.I)
LOST_PART = re.compile(r"[;]\s*\[?" + ELLIPSIS + r"\]?\s*(?=[;.]\s)")
STEMS = [("sac", "sack"), ("clav", "clove"), ("doli", "dolium"), ("pip", "pipe"), ("pann", "pannus"),
         ("peci", "pecia"), ("bal", "bale"), ("barel", "barrel"), ("uln", "ell"), ("virg", "virga"),
         ("lb", "pound"), ("centen", "hundred"), ("dossen", "dozen")]


def parse_number(text):
    t = (text or "").strip().lower().rstrip("*").strip()
    if t in NUMBER_WORDS or t in MORE_NUMBERS:
        return NUMBER_WORDS.get(t) or MORE_NUMBERS[t]
    m = re.fullmatch(r"(\d{1,3}(?:,\d{3})+|\d+)?\s?([¼½¾⅛⅜⅝⅞⅓⅔]|\.\d+)?", t)
    if not t or not m or not (m.group(1) or m.group(2)):
        return None
    frac = m.group(2) or ""
    return tidy(int((m.group(1) or "0").replace(",", ""))
                + (FRACTIONS[frac] if frac in FRACTIONS else float(frac or 0)))


def tidy(x):
    if x is None:
        return None
    x = round(float(x), 6)
    return int(x) if x == int(x) else x


def label_number(label):
    try:
        return tidy(str(label).replace(",", ""))
    except ValueError:
        return None


def gap(text, a, b):
    return text[a:b] if b > a else ""


class Figure:
    __slots__ = ("row", "kind", "unit", "word", "value", "s", "e", "drop", "container", "total")

    def __init__(self, row, kind, unit, word, value, s, e):
        self.row, self.kind, self.unit, self.word, self.value, self.s, self.e = row, kind, unit, word, value, s, e
        self.drop, self.container, self.total = "", False, False


def adjacent(text, a_end, b_start):
    """Do a quantity ending at a_end and a unit starting at b_start belong together?"""
    between = text[a_end:b_start]
    return b_start >= a_end and len(between) <= 30 and not re.search(r"[;.\d£]|[Ss]um+a", between)


def figures_of(text, anns, rows, customs_type=""):
    """Every (quantity, measure) of the cargo, in order of the text: the pairs of the record,
    with the unit that actually stands after the number, and for the wool accounts every
    number of sacks and cloves in the entry.

    The record's pairs are checked against the text here too (a record built from other
    annotations may cross them), and it does not hold every number of a wool entry."""
    labels = {a["start"]: a.get("label") for a in anns if a.get("type") in ("quantity", "quantity_word")}
    keys = {a["start"]: ((a.get("matches") or [{}])[0] or {}).get("key")
            for a in anns if a.get("type") in UNIT_TYPES and a.get("start") is not None}
    units = sorted((a for a in anns if a.get("type") in UNIT_TYPES and a.get("start") is not None),
                   key=lambda a: a["start"])
    out = []

    def add(row, kind, q, m, key=None):
        if not q or q.get("s") is None:
            return
        value = label_number(labels[q["s"]]) if labels.get(q["s"]) is not None else None
        if value is None:
            value = tidy(q["value"]) if isinstance(q.get("value"), (int, float)) else parse_number(q.get("w"))
        near = next((a for a in units if a["start"] >= q["e"]), None)
        if near is not None and not adjacent(text, q["e"], near["start"]):
            near = None
        if m and not adjacent(text, q["e"], m["s"]):
            m = {"s": near["start"], "e": near["end"], "w": near.get("text")} if near else None
        elif not m and near is not None and near["type"] == "unit" and not text[q["e"]:near["start"]].strip():
            m = {"s": near["start"], "e": near["end"], "w": near.get("text")}
        word = ((m or {}).get("w") or "").strip()
        key = key or (m or {}).get("key") or (keys.get(m.get("s")) if m else None)
        unit = key or (f"~{word.lower()}" if word else NONE_UNIT)
        end = max(q.get("e") or 0, (m or {}).get("e") or 0)
        # "2½ centenis lb.": 2½ hundreds of pounds, not 2½ pounds (the record often says pound)
        compound = COMPOUND.match(text, q["e"])
        if compound:
            stem = compound.group("mult").lower()
            unit = next(u for prefix, u in MULTIPLES if stem.startswith(prefix))
            word = text[compound.start("mult"):compound.end()]
            end = max(end, compound.end())
        elif HALF.match(text, q["e"]) and unit != "~half" and not unit.startswith(HALF_UNIT):
            unit = HALF_UNIT + ("piece" if unit == NONE_UNIT else unit.lstrip("~"))
        if "…" in gap(text, max(0, q["s"] - 1), q["s"]) or "…" in (q.get("w") or ""):
            value = None
        out.append(Figure(row, kind, unit, word, value, q["s"], end))

    for r in rows:
        seq = r["row_seq"]
        add(seq, "primary", r.get("quantity"), r.get("measure"))
        for kind in ("also", "content", "equiv"):
            for m in r.get(kind) or []:
                add(seq, kind, m.get("quantity"), m.get("measure"))
    if customs_type == "wool" and rows:
        out = wool_figures(text, rows, out)
    out.sort(key=lambda f: (f.s, f.kind != "primary"))
    seen, unique = set(), []
    for f in out:
        if f.s not in seen:
            seen.add(f.s)
            if f.kind in ("content", "equiv"):
                f.drop = f.kind
            unique.append(f)
    return unique


def wool_figures(text, rows, recorded):
    """The sacks and cloves read from the text itself, in place of the record's pairs."""
    by_start = {f.s: f for f in recorded}
    # content and equivalences stay as the record read them, so that they are left out
    out = [f for f in recorded if f.unit not in WOOL_FAMILY or f.kind in ("content", "equiv")]
    taken = {f.s for f in out}
    for m in WOOL_FIGURE.finditer(text):
        s = m.start("n")
        old = by_start.get(s)
        if old is not None and old.kind in ("content", "equiv"):
            continue
        unit = "clove" if m.group("u").lower().startswith("clav") else "sack"
        value = parse_number(m.group("n"))
        if "…" in text[max(0, s - 1):s]:
            value = None
        if old is not None:
            row = old.row
        else:
            row = next((r["row_seq"] for r in rows if (r.get("span") or {}).get("s", -1) >= m.end()),
                       rows[-1]["row_seq"])
        if s in taken:
            out = [f for f in out if f.s != s]
        out.append(Figure(row, old.kind if old else "also", unit, m.group("u"), value, s, m.end()))
    return out


def compatible(first, then, concept):
    """Is `then` the odd amount of the same weighing as `first`: "11½ saccos, 40 pelles"?"""
    if first == "sack":
        return then == "clove" or (then == NONE_UNIT and ("fell" in concept or "pel" in concept or "skin" in concept))
    if first == "pannus":
        return then in ("virga", "ell")
    return first == "hundred" and then == "pound"


def exclude(text, anns, rows, figures, customs_type):
    """Mark the figures that are not an amount of their lot."""
    concept = {r["row_seq"]: ((r.get("concept") or {}).get("key") or "") for r in rows}
    spans = {r["row_seq"]: r.get("span") or {} for r in rows}
    money = [a["start"] for a in anns if a.get("type") == "pence" and a.get("start") is not None]

    def drop(f, why):
        if not f.drop:
            f.drop = why

    # restatements: the wool accounts repeat the sacks and fells in the duty clauses
    cut = None
    if customs_type == "wool" or RESIDUE.search(text):
        duty = DUTY.search(text)
        residue = RESIDUE.search(text)
        marks = [m.end() for m in (duty, residue) if m]
        if marks and (customs_type == "wool" or residue):
            cut = min(marks)
    wherof = WHEROF.search(text)
    prev_end = 0
    for i, f in enumerate(figures):
        lead = gap(text, max(prev_end, f.s - 60), f.s)
        tail = text[f.e:f.e + 30]
        if cut is not None and f.s >= cut:
            drop(f, "restated")
        if DE_PARTE.search(text[:f.s]):
            drop(f, "reference")
        if (wherof and f.s > wherof.start()) or OF_WHICH.search(text[max(0, f.s - 20):f.s]):
            drop(f, "of which")
        each = EACH_NEXT.match(tail)
        if EACH_LEAD.search(lead) or EACH_AFTER.match(tail) or each:
            drop(f, "each")
        if IN_TOTO.search(lead) and customs_type != "wool":      # in wool: a stated total, below
            drop(f, "in toto")
        elif EQUIV_LEAD.search(lead) and any(g.s < f.s and g.row == f.row for g in figures):
            drop(f, "equiv")
        elif CONTENT_LEAD.search(lead) and any(
                # "21 peciis Haustre continentibus 1505 ulnas": what the pieces contain.
                # (After containers only, "2 barellis continentibus 240 lb.", it is the amount.)
                g.s < f.s and g.row == f.row and not g.drop and g.unit in PIECES
                and not any(g.e <= m < f.s for m in money) for g in figures[max(0, i - 1):i]):
            drop(f, "content")
        prev_end = f.e + (each.end() if each else 0)     # those words are this figure's

    # "2 fardels with 24 schort clothes and 20 goodes cotton in every fardel": per package
    for m in IN_EVERY.finditer(text):
        before = [f for f in figures if f.s < m.start()]
        for i in range(len(before) - 1, -1, -1):
            if HOLDS.match(text[before[i].e:before[i].e + 30]):
                for f in before[i + 1:]:
                    drop(f, "each")
                break

    # "2 fardells eyche continente 32 shorte clothes": 32 is what each one holds
    for m in EYCHE.finditer(text):
        first = next((f for f in figures if f.s >= m.end()), None)
        if first is not None and not re.search(r"[,;.]", text[m.end():first.s]):
            drop(first, "each")

    # the odd amount of a weighing that was itself left out
    for a, b in zip(figures, figures[1:]):
        if a.drop in ("content", "equiv", "in toto") and not b.drop \
                and re.fullmatch(r"[\s,]*(?:lane\s+)?(?:et\s+)?", gap(text, a.e, b.s), re.I) \
                and compatible(a.unit, b.unit, concept.get(b.row, "")):
            drop(b, a.drop)

    # a breakdown of a figure already given
    for m in VIDELICET.finditer(text):
        if any(f.e <= m.start() and not f.drop for f in figures):
            for f in figures:
                if f.s > m.start():
                    drop(f, "breakdown")
            break

    # containers: "1 bala cum 35 pannis", "in 5 fardellis"
    for i, f in enumerate(figures):
        if f.unit.removeprefix(HALF_UNIT) in NEVER_CONTAINER | {"piece"}:
            continue
        if HOLDS.match(text[f.e:f.e + 30]) or CHEST_HOLDS.match(text[f.e:f.e + 40]) or re.search(r"(?<![\w])in\s+$", text[max(0, f.s - 5):f.s]):
            f.container = True
    for a, b in zip(figures[::-1][1:], figures[::-1]):
        if b.container and not a.container and a.unit.removeprefix(HALF_UNIT) not in NEVER_CONTAINER | {"piece"} \
                and re.fullmatch(r"[\s,]*(?:et\s+)?(?:(?:(?:una?|uno|\d+)\s+)?(?:parv\w+\s+)?cist(?:a|is)[\s,]+(?:et\s+)?)?",
                                 gap(text, a.e, b.s)):
            a.container = True

    # a further measure that belongs to some other lot: a sum of money, or illegible
    # words, stand between it and the goods it was attached to
    for i, f in enumerate(figures if customs_type != "wool" else ()):
        if f.kind == "also" and not f.drop and not f.container:
            after = next((g.s for g in figures[i + 1:] if g.row == f.row and g.s >= f.e), None)
            own = (spans.get(f.row, {}).get("w") or "")[:4].lower()   # "4 reme papiri reali": paper
            if after is not None and any(not BETWEEN_MEASURES.match(w) and w[:4].lower() != own and w != "reali"
                                         for w in re.findall(r"[^\W\d_]+", text[f.e:after])):
                drop(f, "other goods")
        if f.kind != "also" or f.drop:
            continue
        goods = spans.get(f.row, {}).get("s")
        if goods is not None and any(f.e <= m < goods for m in money):
            drop(f, "other lot")
        elif re.match(r"\s*\[?\s*" + ELLIPSIS, text[f.e:f.e + 8]) and not any(
                g.row == f.row and g.s < f.s and compatible(g.unit, f.unit, "") for g in figures):
            drop(f, "illegible goods")


def apply_totals(text, rows, figures, customs_type):
    """Put each stated total in the place of the parts it covers. Returns
    (checks [(verdict, parts, total)], {(row, unit): flag})."""
    flags, checks = {}, []
    segment = 0
    for m in (WOOL_SUMMA if customs_type == "wool" else SUMMA).finditer(text):
        if m.start() < segment or not BEFORE_SUMMA.search(text[:m.start()]):
            continue
        if m.group(0).lower() == "in toto" and not WOOL_TOTAL.match(text, m.end()):
            continue
        parts = [f for f in figures if segment <= f.s < m.start() and not f.drop]
        stated, at = [], m.end()
        if customs_type == "wool":
            while True:
                t = WOOL_TOTAL.match(text, at)
                if not t:
                    break
                unit = "clove" if t.group("u").lower().startswith("clav") else "sack"
                stated.append((unit, parse_number(t.group("n")), t.group("u"), t.start("n"), t.end()))
                at = t.end()
            # what follows the figures read must be the end of the total, not more of it
            rest = text[at:at + 40]
            broken = bool(re.match(r"[\s,:]*(?:et\s+)?(?:\d|[¼½¾]|…|\.\.\.|clav|sacc)", rest))
            if not stated and re.match(r"[\s,.:—–]*(?:patet\W*)?(?:\d|[¼½¾]|…|(?:%s)\b|clav|sacc)"
                                       % "|".join(NUMBER_WORDS), rest, re.I):
                broken = True
            if broken:
                # unreadable or garbled total: keep the parts, drop the total's own figures
                tail = re.compile(r"[.]?\s*(?:lane|in\s|cust|subs|$)").search(text, m.end() + 1)
                stop = tail.start() if tail else len(text)
                for f in figures:
                    if m.end() <= f.s < stop and not f.drop:
                        f.drop = "total unreadable"
                for f in parts:
                    flags[f.row, f.unit] = "stated total not readable"
                checks.append(("unreadable", None, None))
                segment = stop
                continue
        else:
            for f in figures:
                if f.s >= at and not f.drop and re.fullmatch(r"[\s,:]*(?:et\s+)?", gap(text, at, f.s)) \
                        and f.unit != NONE_UNIT:
                    stated.append((f.unit, f.value, f.word, f.s, f.e))
                    at = f.e
        if not stated or any(v is None for _, v, *_ in stated):
            continue
        units = {u for u, *_ in stated}
        family = units | (WOOL_FAMILY if units & WOOL_FAMILY else set())
        covered = [f for f in parts if f.unit in family]
        inside = [f for f in figures if m.end() <= f.s < at]
        if customs_type != "wool" and not covered and any(
                f.drop in ("each", "equiv") and f.s < m.start() for f in figures):
            for f in inside:                       # "... qualibet pecia ponderante 250 lb., Summa 7500 lb."
                f.drop = f.drop or "equiv"
            segment = at
            continue
        later = [r["row_seq"] for r in rows if (r.get("span") or {}).get("s", -1) >= m.end()]
        earlier = [f.row for f in covered]
        if later:
            target = later[0]
        elif earlier:
            target = earlier[-1]
        elif rows:
            target = rows[-1]["row_seq"]
        else:
            continue
        if customs_type == "wool" and covered:
            def cloves(items):
                if any(v is None or u not in WOOL_FAMILY for u, v in items):
                    return None
                return tidy(sum(v * (CLOVES_PER_SACK if u == "sack" else 1) for u, v in items))
            a = cloves([(f.unit, f.value) for f in covered])
            b = cloves([(u, v) for u, v, *_ in stated])
            verdict = "unreadable" if a is None or b is None or LOST_PART.search(text[:m.start()]) \
                or ILLEGIBLE_UNIT.search(text[:m.start()]) else "agrees" if a == b else "differs"
            checks.append((verdict, a, b))
        else:
            verdict = ""
        for f in covered:
            f.drop = "covered by total"
        for f in inside:
            f.drop = "total"
        for unit, value, word, s, e in stated:
            g = Figure(target, "total", unit, word.strip(), value, s, e)
            g.total = True
            figures.append(g)
            if verdict == "differs":
                flags[target, unit] = "parts differ from stated total"
        segment = at
    return checks, flags


def amounts_of(text, anns, rows, customs_type):
    """([{row_seq, unit, unit_text, quantity, basis, role, n_figures, flag}], checks)."""
    figures = figures_of(text, anns, rows, customs_type)
    exclude(text, anns, rows, figures, customs_type)
    checks, flags = apply_totals(text, rows, figures, customs_type)
    totalled = {(f.row, f.unit) for f in figures if f.total}

    groups = collections.defaultdict(list)
    for f in figures:
        if not f.drop:
            groups[f.row, f.unit].append(f)

    # parts that are illegible, so that the sum of the rest would be too small
    lost = set()
    duty = DUTY.search(text)
    limit = duty.start() if duty else len(text)
    for m in ILLEGIBLE_UNIT.finditer(text[:limit]):
        word = m.group("u").lower()
        lost.add(next(u for stem, u in STEMS if word.startswith(stem)))
    if customs_type == "wool" and LOST_PART.search(text[:limit]):
        lost |= WOOL_FAMILY
    for row, unit in list(groups):
        if unit in lost:
            lost_here = (row, unit)
        else:
            continue
        if lost_here not in totalled:
            flags[lost_here] = "a part is illegible"
    # a figure for each package left out of a unit makes the rest of that unit partial
    each = {(f.row, f.unit) for f in figures if f.drop == "each"}
    per_package = {f.row for f in figures if f.drop == "each"}
    for key in groups:
        if key in each and customs_type == "miscellaneous":
            flags[key] = "figure is for each piece or package"
        elif key[0] in per_package and customs_type == "miscellaneous" and not flags.get(key):
            flags[key] = "figure is for each piece or package"
    # an illegible unit with no other figure in it still deserves a line saying so
    first_row = {f.row for f in figures}
    for unit in lost:
        if not any(u == unit for _, u in groups) and len(first_row) == 1:
            row = next(iter(first_row))
            groups[row, unit] = []
            flags[row, unit] = "a part is illegible"

    out = []
    order = {}
    for f in figures:
        order.setdefault((f.row, f.unit), f.s)
    for (row, unit), fs in sorted(groups.items(), key=lambda kv: (kv[0][0], order.get(kv[0], 0))):
        goods = [f for f in fs if not f.container]
        use = goods or fs
        flag = flags.get((row, unit), "")
        if any(f.total for f in use):
            use = [f for f in use if f.total]
            basis = "stated total"
        else:
            basis = "sum of parts" if len(use) > 1 else "single"
        quantity = None
        partial = flag == "a part is illegible" or (
            flag == "figure is for each piece or package" and (row, unit) in each)
        if use and all(f.value is not None for f in use) and not partial:
            quantity = tidy(sum(f.value for f in use))
        else:
            basis = "not readable"
            flag = flag or "a part is illegible"
        out.append({"row_seq": row, "unit": unit,
                    "unit_text": ";".join(dict.fromkeys(f.word for f in use if f.word)),
                    "quantity": quantity, "basis": basis,
                    "role": "goods" if goods or not fs else "container",
                    "n_figures": len(use), "flag": flag})

    # a lot whose only figures are for each piece or package: say so rather than say nothing
    have = {o["row_seq"] for o in out}
    for f in figures:
        if f.drop == "each" and f.row not in have:
            have.add(f.row)
            out.append({"row_seq": f.row, "unit": f.unit, "unit_text": f.word, "quantity": None,
                        "basis": "not readable", "role": "goods", "n_figures": 1,
                        "flag": "figure is for each piece or package"})
    out.sort(key=lambda o: o["row_seq"])
    return out, checks
