# Using the data in Python / Jupyter

The whole edition is also published as a set of plain tables (spreadsheet-like files), for
use in Python, R, a Jupyter notebook or Excel. You do not need them to use the site: they are
for questions the site cannot answer, or answers you want to be able to repeat.

## Where the files are

Everything in one download (about 22 MB):
[london-customs-accounts-tables.zip](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/london-customs-accounts-tables.zip).

Or one at a time, from `https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/`:

| File | One row is | Rows (3 Dec 2026) | Compressed size |
|---|---|---|---|
| [items.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/items.csv.gz) | a commodity in a cargo | 324,501 | 6 MB |
| [item_amounts.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/item_amounts.csv.gz) | the amount of a commodity stated in one unit | 398,903 | 3 MB |
| [cargos.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/cargos.csv.gz) | a cargo (a merchant's entry) | 216,870 | 9 MB |
| [cargo_persons.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/cargo_persons.csv.gz) | a name in a cargo, as merchant or master | 411,570 | 2 MB |
| [ladings.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/ladings.csv.gz) | a numbered entry of an account | 34,703 | 1 MB |
| [persons.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/persons.csv.gz) | a name group (not a person) | 121,123 | 1 MB |
| [accounts.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/accounts.csv.gz) | an account, with the dates it covers | 169 | under 10 KB |
| [places.csv.gz](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/places.csv.gz) | a port or region | 396 | 20 KB |
| [datapackage.json](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/datapackage.json) | a description of every column | | |

The files are CSV, UTF-8, compressed with gzip. A blank cell means *not stated* or *not read*,
never zero. The tables are rebuilt each time the site is published; `datapackage.json` records
which build you have (`build.stamp` and `build.data_version`). Quote the data version in
anything you publish, and keep a copy of the files you used: the readings are corrected over time.

You can also download just part of the data from the site itself: see
[Downloads from the table](#downloads-from-the-table).

## Loading the tables

### The starter notebook

The quickest way in is the ready-made notebook
[commodity_analysis.ipynb](https://ihr-digital.github.io/london-customs-accounts-1380-1560/notebooks/commodity_analysis.ipynb).
Save it, then open it in Jupyter, JupyterLab, VS Code or PyCharm; or go to
[Google Colab](https://colab.research.google.com/), choose *File → Upload notebook* and pick the
saved file (nothing to install). You change the commodity, years, direction and customs types in
one cell and run the whole notebook. It downloads the tables itself and writes CSV files and
PNG charts of:

- how many cargos contain each commodity per quarter or year, one figure per customs type, with
  the dates covered by accounts shaded and partly covered periods marked;
- quantities (from `item_amounts`), added only within one unit;
- values, taken only from cargos holding that one commodity, with the share left out stated;
- the entries themselves, with permanent links.

As supplied it looks at dyestuffs imported in 1480–1492.

To work offline, unzip the tables into a folder and set `LOCAL_DIR` in the settings cell.

### The Analysis tab's notebook

[analysis_tab.ipynb](https://ihr-digital.github.io/london-customs-accounts-1380-1560/notebooks/analysis_tab.ipynb) rebuilds
the views of the [Analysis tab](analysis-tab.md). The button on that tab gives you a copy already set to your
own selection; the link here gives the unfiltered one.

### pandas

```python
import pandas as pd

BASE = "https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/"
def table(name):
    # read everything as text, so that identifiers stay as written and blanks stay blank
    return pd.read_csv(BASE + name + ".csv.gz", dtype=str, keep_default_na=False)

items, cargos, accounts = table("items"), table("cargos"), table("accounts")
amounts = table("item_amounts")     # how much of each lot: one row per item and unit
amounts["quantity"] = pd.to_numeric(amounts["quantity"], errors="coerce")
cargos["value_pounds"] = pd.to_numeric(cargos["value_pence"], errors="coerce") / 240

woad = items[(items.concept_key == "woad") & (items.direction == "import")]

got = woad[["item_id", "customs_type"]].merge(amounts[["item_id", "unit", "role", "quantity"]], on="item_id")
got.groupby(["customs_type", "unit", "role"]).quantity.agg(["count", "sum"])    # never add across units

woad = woad.merge(cargos[["cargo_id", "merchant_names", "status_origin", "text"]], on="cargo_id")
```

Dates are text (`1480-11-03`). Take the year with `items.date_start.str[:4]`. Older versions of
pandas cannot turn dates before 1678 into their default date type, so do not rely on
`pd.to_datetime`.

### R and Excel

In R, `read.csv("items.csv.gz", colClasses = "character", fileEncoding = "UTF-8")` works
directly. To add quantities:

```r
items   <- read.csv("items.csv.gz", colClasses = "character", fileEncoding = "UTF-8")
amounts <- read.csv("item_amounts.csv.gz", colClasses = "character", fileEncoding = "UTF-8")
amounts$quantity <- as.numeric(amounts$quantity)      # blank (not readable) becomes NA, not 0
got <- merge(items[items$concept_key == "woad", c("item_id", "customs_type")], amounts, by = "item_id")
aggregate(quantity ~ customs_type + unit + role, data = got, FUN = sum)
```

For Excel, unzip the download, uncompress the `.csv.gz` file you want, and open it
with *Data → From Text/CSV*, choosing UTF-8; each table fits within Excel's row limit.

## How the tables fit together

- `item_amounts.item_id` → `items.item_id` (none, one or several amounts to an item).
- `items.cargo_id` → `cargos.cargo_id` → `cargos.lading_id` → `ladings.lading_id`.
- `account` → `accounts.account`.
- `cargo_persons.name_id`, `merchant_name_ids`, `master_name_ids` → `persons.name_id`.
- `home_port_ids` → `places.place_id`.

Several values in one cell are separated by `;`.

## What a historian needs to know first

**A lading is not always a ship.** The editor numbered the entries of each account; the project
calls each a *lading*. In most accounts that is a ship, but in some it is a day, a journal
entry or a merchant, and some are mixed. `accounts.lading_unit` says which. Do not count
ladings as ships without it. Likewise `accounts.date_basis` says what a date records (usually
the issue of the cocket, not an arrival or sailing).

**Customs types are different things.** Petty custom, tunnage and poundage, wool custom, wine
custom and miscellaneous accounts tax different goods and people and record different
details. Group by `customs_type`; do not add them together without saying so.

**Coverage has gaps.** The surviving accounts cover only parts of the period 1378–1559. A year
with no account is **unknown, not zero**, and a year covered for three months is not comparable
with a full one. `accounts.period_from` and `period_to` give the dates each account covers;
`period_basis` is `title` where the account's title states them and `lading dates` where only
the first and last entries are known. A surviving account may itself be incomplete or damaged.

**Direction has three values**: `import`, `export` and `unknown`. A filter for imports and
exports only drops the unknown ones (about 1,400 ladings).

**Some entries name no goods.** About 3,600 cargos have no row in `items`, because the entry
does not name a commodity (mostly tunnage and petty custom entries). In the wine accounts, and
in wool entries giving only sacks and cloves, the goods are understood and are supplied: such
rows have `match_quality` = `implied` and a blank `form`. A search by commodity cannot find a
cargo with no row, so check `cargos.n_items` before concluding that something is absent.

### Quantities: use item_amounts

`items.quantity` and `items.unit` are one stated measure of the lot, not the whole of it. Usually it
is the measure nearest the noun: "5 sacci, 2 clavi lane" gives 2 cloves there, and "31 dolia, 1 pipa
vini" gives 1 pipe. Where a wool entry states a total (*Summa*) it is the total's sacks: "... *Summa*
4½ sacci, 15 clavi lane" gives 4½ sacks, without the 15 cloves. The two columns always belong
together: a number is never paired with the unit of another number. Dozens and grosses of pounds
("2 dossenis lb.") have the units `~dozen pound` and `~gross pound`, and half-units ("22 dimidiis
peciis") units such as `~half pecia`. **Do not add up that column.**
Use `item_amounts`, which gives for each item what the entry states in each unit:

| The entry | Rows in item_amounts |
|---|---|
| 5 sacci, 2 clavi lane | 5 sack; 2 clove |
| ½ saccus, 8 clavi; ½ saccus, 8 clavi. Summa unus saccus, 16 clavi | 1 sack; 16 clove (the editor's *Summa*, once) |
| 10 pannis, 16 virgis | 10 (none); 16 virga |
| 1 barello cum 6 centenis lb. vasorum stanni | 1 barrel (`role` = container); 6 hundredweight |

- **Group by `unit`.** Units are never converted and must never be added together. A lot stated in
  two units has two rows: adding sacks does not include its odd cloves. A bale, a barrel and a
  pound are different measures whose size varied.
- **`role`** is `container` where the unit is only what the goods travelled in. Leave those out
  for amounts of the goods themselves; keep them if you are counting bales or barrels.
- **Contents and equivalent weights** ("containing 400 ells", "weighing 12 cwt") are not included.
  They are in `items.other_measures`.
- **A blank `quantity`** (`basis` = `not readable`) is an amount that is there but cannot be read.
  It is not zero, and no partial sum is given.
- **`flag`** says why to check an entry. Where the parts differ from the editor's *Summa*, the
  *Summa* is given (this happens in about 1 in 100 of the wool entries that can be checked).
- Amounts per unit are read by rule from the Latin. Some are wrong or missing: a number the
  software did not read (apart from sacks and cloves) is not there, an unrecognised word may put a
  figure on the wrong goods, and a unit word can be misread. A unit written as half-pieces,
  half-bales and so on ("22 dimidiis peciis") is kept apart as `~half pecia` and the like.
- About 4 item rows in 10 state no unit; their amounts have unit `(none)`.

Also check in `items`:

- `quantity_shared`: several goods share one count; the number is on one row only;
- `quantity_sign`: how the number was written (see [Number signs](using-the-table.md#number-signs)).

**Value and duty are different, and both belong to the cargo.** `value_pence` is the stated
valuation of the goods (*precium*); `custom_pence`, `subsidy_pence` and the rest are what was
paid. Neither is divided between the commodities of a cargo. To say what a commodity was worth,
use only cargos containing nothing else, and say how many that leaves out. If you join money to
`items`, the same sum appears on every row of the cargo: do not add up that column.

**Money was read automatically and is incomplete.** Of all cargos, about 46% have a value, 27%
a custom, 10% a subsidy and 10% a figure whose nature the entry does not say
(`unclassified_pence`). It varies greatly by type: a value is given for about 75% of tunnage
and 45% of petty cargos, and essentially none of wool, wine or miscellaneous ones. A blank is
not nil: `nil_stated` marks entries that say *nichil*, and `money_incomplete` those with an
illegible figure (the affected amount is left blank). Check `money_text`. Amounts are in pence
(240 to the pound).

**Name groups are not people.** `name_id` groups identical spellings within a span of years.
Two people of one name may share an id, and one person spelt two ways has two. The ids may
change when the grouping is rebuilt, so do not cite them.

**Status is only what is stated.** `status_origin` (denizen, alien, hanse, spanish) is blank in
about a third of cargos. Blank does not mean denizen.

**Ships' home ports and merchants' places are thin.** About 17% of cargos have a home port and
under 1% a stated place of the merchant. A place named by a qualifier of the goods
(`qualifier_places`) is not proof of where they came from.

**Cargo identifiers are not positions.** Cite `cargo_id` (or `cargo_uri`), such as
`2-8-A-0224-0001C`. Numbers carry letters where a cargo was found later, and gaps where an
entry was removed, so never rebuild an identifier by counting. `cargos.position` is the order
within the lading and is not an identifier; `item_id` is not citable either.

**Dates can be partial or missing.** `date_precision` is `day`, `month`, `year`, `range`,
`circa`, `before`, `after` or `unknown`. For a month or year only, `date_start` holds the first
day of it. In a few accounts a ship's heading inside a lading gives its own day; the tables
carry the lading's date.

**Everything was read automatically.** Concepts, quantities, names, status and money come from
the project's software reading the transcription, and some are wrong. `match_quality` shows how
a word was matched to its concept. Check what matters against `text` and the edition.

## Downloads from the table

The icons beside the tabs of the [Table](using-the-table.md#sharing-and-export) download the
**filtered** selection:

| Icon | File | One row is |
|---|---|---|
| Spreadsheet (CSV) | `LCA_export.csv` | a cargo, with every cargo of each matching lading; `matches_filter` says which meet the filter |
| **Goods table** | `LCA_goods.csv` | a commodity in a cargo, **only cargos that meet the filter themselves** |
| JSON | `LCA_export.json` | a lading, with its cargos |

### Masters, ships and merchants

The spreadsheet ends with these columns, taken from `cargos.csv` (it fetches about 9 MB):

- `master_names`, as written, often in a Latin case, and `master_name_ids`. An id is a
  *name group* (one spelling within a period), not a person, so one master may have several;
- `master_source`: `cargo`, or `heading` where the master is named in the lading or ship heading;
- `ship_names`, `home_port` and `home_port_basis` (`heading`, or `index` for the editors' index
  of ships). A home port is stated for only a minority of cargos;
- `merchant_names`.

Several values in one cell are separated by `; `. There is no filter for "names a master":
most cargos do, so export and drop the rows where `master_names` is empty. To pick out ships of
particular ports, choose the ports in the search box first, then use `matches_filter`.

The **goods table** has the same columns as `items.csv`, with the same names and values,
followed by:

- `amounts`: what the entry states for the lot, from `item_amounts`: `unit=quantity` for each
  unit, `; ` between them, such as `sack=5; clove=2`. `:container` after an amount means that unit
  is only what the goods travelled in, `:flagged` that the entry needs checking; `unit=` with no
  number is unreadable. Add quantities from this column, not from `quantity`;
- `matches_goods_filter`: if you chose goods or kinds of goods, `yes` on the rows that are
  those goods and `no` on the other goods of the same cargos; blank otherwise;
- `lading_unit`, `date_basis`, `heading_text`, `page`;
- from `cargos.csv`: `merchant_names`, `merchant_name_ids`, `master_names`, `master_name_ids`,
  `status_origin`, `merchant_place`, `ship_names`, `home_port`, and `cargo_text`;
- the money, renamed with `cargo_` in front (`cargo_value_pence`, `cargo_value_basis`,
  `cargo_custom_pence`, `cargo_subsidy_pence`, `cargo_custom_subsidy_pence`,
  `cargo_other_duty_pence`, `cargo_unclassified_pence`, `cargo_money_incomplete`,
  `cargo_n_items`) to show that it belongs to the whole cargo and repeats on each row.

A cargo naming no goods has no row; the site says how many such there were. The goods table is
made in your browser from the published tables, fetching about 19 MB the first time. For a
selection of most of the corpus, download the full tables instead.

The cargo CSV writes an unknown direction as `indeterminate`; the goods table, the JSON
(`direction`) and the full tables write `unknown`.

## Citation and licence

The tables are published under the
[Creative Commons Attribution 4.0 International licence (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
Please cite:

> Colson, J., Scheltjens, W., Benbow, E., Gadd, S., & Grove-Gordillo, M. *London Customs
> Accounts, 1380-1560: machine-readable data and research tools* [Data set]. Zenodo.
> <https://doi.org/10.5281/zenodo.22709785>. Derived from the transcriptions of Stuart Jenks.

Add the data version and the date you downloaded. Coordinates in `places` come from the sources
named in `geo_source`, whose terms apply to them.

## Data dictionary

Every column of every table. `datapackage.json` is the authoritative copy for the build you
downloaded.

### items.csv.gz

One row per commodity per cargo.

| Column | Type | Meaning |
|---|---|---|
| `item_id` | string | cargo_id + '#' + row number within the cargo (from 0). Not a citable identifier |
| `cargo_id` | string | Citable cargo identifier |
| `cargo_uri` | string | Linked Data URI of the cargo |
| `lading_id` | string | Lading identifier |
| `account` | string | Account id: account book and section, e.g. III-5-A (see accounts) |
| `customs_type` | string | petty, tunnage, wool, wine or miscellaneous. Do not pool these silently |
| `direction` | string | import, export or unknown |
| `date_start` | date | First date of the lading (ISO). Blank where undated. May stand for a month or year only: see date_precision |
| `date_end` | date | Last date where the lading gives a range; otherwise equal to date_start |
| `date_precision` | string | day, month, year, range, circa, before, after or unknown |
| `concept_key` | string | Glossary concept key. Blank where no concept was assigned |
| `concept_label` | string | Headword of the concept |
| `form` | string | The goods as written in the cargo. Blank where the goods are implied (wine accounts; wool entries giving only sacks, cloves, sarplers or pockets) |
| `groups` | string | Commodity groups of the concept, ';'-separated (a concept may be in several) |
| `match_exact` | string | Confirmed exact identifiers, ';'-separated: aat:&lt;id&gt; or wd:&lt;Q-id&gt; |
| `match_close` | string | Confirmed close matches |
| `match_broad` | string | Confirmed broader matches. Unconfirmed and doubtful mappings are left out |
| `qualifiers` | string | Canonical qualifiers on the goods, ';'-separated, deduplicated |
| `qualifier_places` | string | Places named by qualifiers, ';'-separated. Not proof of origin |
| `quantity` | number | The number in one stated measure of the lot, the one in `unit`: the measure nearest the goods word or, for a wool lot with a stated total, the total's sacks. Blank where none was read. NOT the amount of the lot where the entry gives several measures ('5 sacci, 2 clavi' gives 2): to add quantities use item_amounts |
| `quantity_text` | string | The quantity as written |
| `quantity_sign` | string | Edition's number sign ending the quantity (thousand, half or quarter). Nothing is converted |
| `unit` | string | Glossary key of the unit; '~dozen pound', '~gross pound' and '~half pecia' (etc.) for dozens or grosses of pounds and half-units, which have none. Blank where no unit is stated (about 4 rows in 10). Never add quantities across units |
| `unit_text` | string | The unit as written |
| `packaging` | string | Containers the lot travelled in ('1 chest; 2 barrel'). Not goods, not units |
| `other_measures` | string | Further measures: 'also:' a further part of a mixed lot, 'content:' what it contains, 'equiv:' what it weighs or makes. NOT ADDITIVE with quantity (item_amounts has the amounts per unit) |
| `has_other_measures` | boolean | True where quantity alone does not describe the lot |
| `quantity_shared` | boolean | True where these goods share one count with others; the number is on one row of the set only |
| `match_quality` | string | How the word was matched to the concept: exact, fuzzy, implied, etc. |

### item_amounts.csv.gz

How much of each lot the entry states, per unit: one row per item and unit.

| Column | Type | Meaning |
|---|---|---|
| `item_id` | string | The row of items this amount belongs to (join for dates, direction, account, etc.) |
| `cargo_id` | string | Cargo identifier |
| `concept_key` | string | Glossary concept key of the item (blank where none) |
| `unit` | string | Glossary key of the unit; '~word' for a unit word without one; '(none)' where the number stands with no unit (a count, or a unit left unsaid) |
| `unit_text` | string | The unit as written, ';'-separated where it varies |
| `quantity` | number | The amount the entry states in this unit: parts added, or the stated total (Summa) in their place. Nothing is converted. Blank where not readable: blank is not zero, and no partial sum is given |
| `basis` | string | 'single', 'sum of parts', 'stated total' or 'not readable' |
| `role` | string | 'goods', or 'container' where this unit is only the bale, barrel, etc. that the lot travelled in |
| `n_figures` | integer | Numbers in the entry that make up the quantity |
| `flag` | string | Blank, or why to check the entry: 'parts differ from stated total' (the total is given), 'stated total not readable' (the parts are given), 'a part is illegible', 'figure is for each piece or package' |

### cargos.csv.gz

One row per cargo (a merchant's entry).

| Column | Type | Meaning |
|---|---|---|
| `cargo_id` | string | Citable cargo identifier: lading id and cargo number |
| `cargo_uri` | string | Linked Data URI |
| `lading_id` | string | Lading identifier |
| `position` | integer | Position in the lading from 0 (the key used by docs/data/records). Not an identifier |
| `account` | string | Account id: account book and section, e.g. III-5-A (see accounts) |
| `customs_type` | string | petty, tunnage, wool, wine or miscellaneous. Do not pool these silently |
| `direction` | string | import, export or unknown |
| `date_start` | date | First date of the lading (ISO). Blank where undated. May stand for a month or year only: see date_precision |
| `date_end` | date | Last date where the lading gives a range; otherwise equal to date_start |
| `date_precision` | string | day, month, year, range, circa, before, after or unknown |
| `merchant_name_ids` | string | Name-group ids of the merchant(s), ';'-separated (see persons). Name groups, not reconciled people |
| `merchant_names` | string | Merchant names as written, ';'-separated |
| `master_name_ids` | string | Name-group ids of the master(s) |
| `master_names` | string | Master names as written |
| `master_source` | string | 'cargo' or 'heading' (the master is named in the lading or ship heading) |
| `status_origin` | string | Stated status of the merchant(s): denizen, alien, hanse, spanish (';'-separated; from status words and the Ind', Al', Hans', Hisp' marks). Blank = not stated, which is not the same as denizen. An agent's status (accusative) and 'ut Ind’' (paying at the denizen rate) are not counted |
| `status_roles` | string | Other stated descriptions: merchant, master, factor, attorney, widow, knight, trade:&lt;word&gt;, etc. |
| `status_text` | string | The status words and marks as written |
| `merchant_place` | string | Place stated of the merchant |
| `merchant_place_id` | string | Wikidata id of that place |
| `ship_names` | string | Ship name(s), ';'-separated |
| `ship_source` | string | 'cargo' or 'heading' |
| `home_port` | string | Home port(s) of the ship(s), where our data gives one |
| `home_port_ids` | string | Place ids (see places), where the port resolves to the gazetteer |
| `home_port_basis` | string | 'heading' (the entry says 'de &lt;port&gt;') or 'index' (the editors' index of ships, matched on volume, page, ship and master) |
| `value_pence` | number | Stated valuation of the whole cargo, in pence. NOT per commodity |
| `value_basis` | string | 'single', 'stated total' (a Summa) or 'sum of items' |
| `custom_pence` | number | Custom paid (cust', custuma, or a bare figure after Ind'/Al'/Hans'; in the wine accounts the bare figure) |
| `subsidy_pence` | number | Subsidy (subs', sb', sub'a) |
| `custom_subsidy_pence` | number | Where one sum is given for custom and subsidy together |
| `other_duty_pence` | number | Other levies named (deveria) |
| `duty_total_stated_pence` | number | A stated total of the duties (do not add it to its parts) |
| `unclassified_pence` | number | Money figures whose nature the entry does not say |
| `money_incomplete` | boolean | A figure is partly or wholly illegible; the affected amount is blank |
| `nil_stated` | boolean | The entry says nichil for some duty |
| `money_text` | string | The part of the entry the money columns were read from |
| `n_items` | integer | Number of rows in items |
| `text` | string | Text of the entry (the edition's transcription) |

### cargo_persons.csv.gz

One row per name group named in a cargo, in either role.

| Column | Type | Meaning |
|---|---|---|
| `cargo_id` | string | Cargo identifier |
| `name_id` | integer | Name-group id |
| `role` | string | merchant or master |
| `source` | string | 'cargo' or 'heading' |
| `status_origin` | string | Status stated of this name in this cargo (merchants) |

### ladings.csv.gz

One row per lading. A lading is not always a ship: see accounts.lading_unit.

| Column | Type | Meaning |
|---|---|---|
| `lading_id` | string | Lading identifier |
| `lading_uri` | string | Linked Data URI |
| `account` | string | Account id: account book and section, e.g. III-5-A (see accounts) |
| `customs_type` | string | petty, tunnage, wool, wine or miscellaneous. Do not pool these silently |
| `direction` | string | import, export or unknown |
| `date_start` | date | First date of the lading (ISO). Blank where undated. May stand for a month or year only: see date_precision |
| `date_end` | date | Last date where the lading gives a range; otherwise equal to date_start |
| `date_precision` | string | day, month, year, range, circa, before, after or unknown |
| `date_stated` | string | The date as stated, where it is not a single day |
| `date_inferred` | boolean | The date was inferred rather than stated |
| `overland` | boolean | Goods carried by land |
| `page` | integer | Page of the edition. Blank where the stored number is implausible (IV-26) |
| `heading_text` | string | The heading |
| `ship_name` | string | Ship named in the heading |
| `master_name_ids` | string | Name-group ids of the heading's master(s) |
| `home_port` | string | Home port of the heading's ship |
| `home_port_ids` | string | Place ids |
| `home_port_basis` | string | 'heading' or 'index' |
| `n_cargos` | integer | Cargos |
| `n_items` | integer | Commodity rows |

### persons.csv.gz

Name groups: identical spellings within a time window. NOT reconciled people.

| Column | Type | Meaning |
|---|---|---|
| `name_id` | integer | Name-group id. May change when the grouping is rebuilt; do not cite |
| `forename` | string | Forename as written |
| `surname` | string | Surname as written |
| `year_min` | integer | First year |
| `year_max` | integer | Last year |
| `n_cargos_merchant` | integer | Cargos in which this name is a merchant |
| `n_cargos_master` | integer | Cargos in which this name is a master (own or heading) |
| `status_origin` | string | Every origin status stated of this name |
| `home_ports` | string | Home ports of ships this name is master of |

### accounts.csv.gz

One row per account (a section of an account book).

| Column | Type | Meaning |
|---|---|---|
| `account` | string | Account id |
| `volume` | string | Account book |
| `lading_prefix` | string | Lading ids of the account begin with this |
| `title` | string | Title in the edition |
| `customs_type` | string | Customs type(s), ';'-separated |
| `period_from` | date | Start of the period the account covers |
| `period_to` | date | End of the period covered. Years with no account are gaps, not zeros |
| `period_basis` | string | 'title' (from the account's title) or 'lading dates' (the earliest and latest dated lading: coverage not stated) |
| `period_text` | string | The title or heading the period was read from |
| `date_min` | date | Earliest dated lading |
| `date_max` | date | Latest dated lading |
| `lading_unit` | string | What one numbered lading is: ship, date, journal entry, merchant, arrival, mixed or unknown |
| `date_basis` | string | What the date records: cocket issue, arrival, journal entry, packer's book or unknown |
| `directions` | string | Directions present |
| `n_ladings` | integer | Ladings |
| `n_undated` | integer | Ladings without a date |
| `n_cargos` | integer | Cargos |
| `n_items` | integer | Commodity rows |

### places.csv.gz

The gazetteer of places in the editors' indices (ports and regions).

| Column | Type | Meaning |
|---|---|---|
| `place_id` | string | Project place id |
| `name` | string | Name |
| `type` | string | port or region |
| `lat` | number | Latitude (WGS84); blank where not located |
| `lon` | number | Longitude |
| `geo_source` | string | Where the coordinates come from |
| `geo_id` | string | Identifier in the source gazetteer; its terms govern the coordinates |
| `ccodes` | string | Modern country code |
| `county` | string | County, where the editors give one |
| `country` | string | Country as the editors give it |
| `match` | string | Matched gazetteer identifier |
| `variants` | string | Attested spellings, ';'-separated |
| `description` | string | The editors' identification |
