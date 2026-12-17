# The Table

**[Open the Table](https://ihr-digital.github.io/london-customs-accounts-1380-1560/)** — opens in the site itself.

The Table is the edition itself: one row per **lading** — a consignment entered
under a ship's heading — with its cargos beneath. Everything else on the site
shows the same set of ladings in another form, so **the filters described here
govern the Chart and the Map as well**.

- The [Chart](using-the-chart.md) always plots the filtered set.
- The [Map](using-the-map.md) will narrow to it, but only if you ask: its
  *Follow the table filters* switch is off until you turn it on.

## Reading a row

- **Dates** — the lading's date. What it records depends on the account (hover it;
  see [What the dates mean](#what-the-dates-mean)). Ladings the accounts leave
  undated are held back by the date filter; a note below the table says how many.
- **Categories** — the commodity groups the cargos fall into.
- **Ladings** — the heading and, indented under it, each cargo.
- **Annotations / Footnotes** — switches how the editors' apparatus is shown.
  - *Annotations*: names, places, ships, commodities and units highlighted in
    the text.
  - *Footnotes*: the editors' notes, as printed.
- **Source words** — where the accounts point back rather than name someone
  ("De eodem", "de dicto magistro", "Et pro"), the table fills in the person meant,
  underlined with dots; hover to see the words of the source. Switch *Source words*
  on to show those words in place of the names instead. The setting is remembered.
- The **PDF icon** on a row opens the page image for that lading. Hover it for the
  page, what a numbered entry is in that account, and where its text comes from.

## Cargos

- Each lading heading carries a **`cargos` button**. Click it to open the list of
  cargos entered under that heading, and again to close it.
- A row you leave open **stays open** while you scroll, even though the table
  only keeps the visible rows in the page.
- With a kind of goods chosen, the cargos that carry it are highlighted, and a
  chosen commodity, measure or quality is outlined wherever it occurs in the
  cargo text, so you can see which part of a lading matched.
- The clipboard icon beside a cargo copies its text.
- The table icon opens the cargo's record: goods, quantities, merchant, master and
  ship, and what the edition says about the account. A cargo shipped in several
  vessels lists each, and each line of goods says which it stands under.
- **Partly supplied from another source (see footnote)** marks a heading or cargo
  whose footnote says that words were supplied from another document.

## Clicking a name

Merchant and shipmaster names are clickable wherever the person could be
identified. Clicking one opens the **name picker**:

- It shows that person, and **other name forms judged to be the same or similar**
  — the corpus spells a name many ways, and this is where those are gathered.
- Tick any of them to **add them to the Person filter**. The table narrows at
  once.
- Chosen people appear as **chips** above the table; the × on a chip removes
  one, and *clear* removes them all.
- A name the project could not resolve to a person is **not clickable** and is
  shown underlined rather than highlighted.

:::{tip}
This is the way to follow one merchant through the corpus. The search box finds
people by a single forename **or** surname; the name picker starts from an actual
person in an actual lading and gathers their variant spellings for you. It is
also one click away in the search box: *similar…* on any person it offers.
:::

### Groups of people

With people chosen, **Open in network** (beside their names) makes them a cluster on the
[merchant network page](network.md). The network page can send a cluster back to the Table. Groups sent either
way are remembered by your browser, and are offered again under **Advanced → Saved groups of people**.

## Reading the accounts

### What the dates mean

The bracketed date does not mean the same thing in every account.

- In most accounts it is the day the **cocket** (the customs receipt) was issued,
  which was not necessarily the day the ship arrived or sailed. Some volumes of the
  edition add that this is itself uncertain; the note is shown with the date.
- In the wine accounts (IV-26) the headings give the day the **ship arrived**.
  The last fifteen entries of one account (IV-26, section O) give a date without
  saying that.
- Two journals (IV-19 and IV-21) date their **entries**.
- For the packer's books (IV-20) the edition does not say what the dates record.
- For a few other documents it does not say either.

Where the edition gives only a month, a year, a pair of dates or a qualified date, the
date is shown as the editor gives it. Where an account gives no date and the project has
supplied limits, hovering the date says so. In the CSV, `date_precision` and
`date_stated` carry the same information, and `date` stops at the month or year where
no more is stated.

### What a lading is

The editor numbered the entries of each account in square brackets, for reference.
The site calls each numbered entry a *lading*. In most accounts it is a ship's
heading with the cargos under it, but not in all: in some it is a day's heading, a
journal entry, or a merchant's entry, and in the later accounts a single heading may
cover goods from several ships. Do not count ladings as ships without checking the
account.

### Sources of the text

An account may survive in more than one document (the particulars of account, the
controlment roll and others), which the edition calls its witnesses and labels *L*,
*L1*, *L2* and so on. Where the edition says which one its text follows, the site
says so, sometimes for a range of numbered entries only; otherwise it says "not
stated".

The editor prints words supplied by the editor, or from another witness, in square
brackets. **The brackets are not kept in the data**: supplied words cannot be told
from the rest in the headings and cargos here. Use the PDF page to check.

### Number signs

Some numbers carry a sign, which the site prints as the edition does. The
introductions to the volumes explain them:

| Printed | Meaning |
|---|---|
| `2000†` | written with the sign for a thousand (`ij Ml lb.`); `xxc lb.` is printed as plain `2000` |
| `50*` | written with the sign for one half (`di' c lb.`); `l lb.` is plain `50` |
| `125‡` | written with the sign for one quarter (`c q' lb.`) |
| `10,000⁂` | (III-1 only) written with a second form of the sign for a thousand, which the editor records although it probably means the same |

The signs record how a number was written, which matters because a hundredweight
could be 100, 112 or 120 lb. The numbers are not converted.

### Cargo identifiers

Each cargo has an identifier such as `2-8-A-0224-0002`: the lading, then the cargo's
number in it. Identifiers may have been cited, so they are **never reused**. A cargo
added later takes the number of the one before it with a letter (`0001A`, `0001B`),
and if an entry is removed its number is left unused. The numbers are therefore not
always consecutive, and the highest number is not always the count of cargos.

### Cloth: pannus, tela and tela lini

In Stuart Jenks's edition the subject index distinguishes *pannus* (domestic cloth;
foreign cloth in places), *tela* (cloth of foreign manufacture) and *tela lini/linea*
(linen cloth). This database records *pannus*, *tela* and *telum* alike as the general
commodity "cloth" and infers no fibre from the noun. Where the account writes *lini*
or similar the cloth is also marked "linen"; where it writes *lane* or woollen it is
marked "wool". A bare *tela* is neither linen nor woollen here.

A few spellings are not yet marked in this way (for example *linei*, and *panni lane*
in some entries). Where the words name a particular kind, such as *panni curti* or
*tela auri*, the commodity recorded is that kind.

## What the colours mean

In *Annotations* mode each highlight is a kind of thing the pipeline has
identified:

| Colour | |
|---|---|
| **red / pink** | merchant — forename, surname, status (*alienigena*, *indigena*) |
| **blue** | shipmaster — forename, surname, status |
| **orange** | an alias form of a name |
| **purple** | ship name and ship type |
| **green** | place |
| **yellow** | commodity |
| **teal** | unit of measure |
| **light blue** | quantity |
| **lavender** | money |

- Hovering a commodity or unit shows what it was matched to; the tooltip links
  to the [Glossary](more-resources.md#glossary) entry.
- Colours mark what the pipeline **recognised**. Unhighlighted words are text the
  annotation has not claimed — which is itself worth seeing.

## Filters

Everything you choose appears as a **chip** in the *Filters* row above the table;
the × on a chip removes it. Chips of **different kinds** combine — a lading must
satisfy all of them (wine *and* from Spain). Several chips of **one kind** mean
*any* of them; when there are two or more, a switch beside the chips offers *all*
instead. The result count sits beside the *Ladings* heading.

### The search box

One box searches everything the accounts are tagged with. Type two or more
letters and choose from the suggestions, each of which says what it is and how
many ladings it would show:

- **Goods**, by any spelling — `vinum`, `wyne` and `wine` all offer *wine*.
  Misspellings are caught too, marked **≈** (`saphron` → *saffron*).
- **Kinds of goods** — groups such as *Spices* or *Textiles & cloth*, drawn from
  the Getty Art & Architecture Thesaurus.
- **Measures** (`pipe`, `pot`) and **qualities** (`Ghent`, `Spain`, `white`).
- **Places**, in three roles: *goods from* (the place the goods are named from),
  *ship's port* (the place in a lading's heading) and *merchant from*.
- **Ships**, by the name in the lading's heading.
- **People**, by **one forename or one surname** — a full name such as
  `Marten de Lazera` will not match; search `Lazera`.
  - **Ctrl/Cmd-click** (or Space) a person to add them **without closing the
    list**, and so choose several; a plain click chooses one and closes it.
  - The ear in the list's header adds names that **sound** alike (`kristofer`
    finds *Cristofer*). It loads a phonetic model of about 28 MB the first time.
  - *similar…* opens the name picker for that person.
- A **lading reference** (`3-5-A-0485`) offers *Go to lading*, which shows that
  one record.

The tabs at the top of the list — *All, Goods, Places, Ships, People* — narrow
it. ↑/↓ move, **Enter** chooses, **Esc** closes.

### Years and accounts

**Years** — the two selectors set the range. The arrow between them reverses the
sort order.

**Accounts** — wool, tunnage, petty, miscellaneous and wine (the butler's accounts
of the customs on alien wine, IV-26), and beneath them imports, exports, or both.

### Advanced

**Advanced** (beside the red *clear* icon) opens two more tools.

**Filter text** — searches the words of the headings and cargos as transcribed.
Searching begins one second after you stop typing.

| Syntax | Meaning | Example |
|---|---|---|
| `*` | any number of characters | `tim*` → *timber*, *Timothy* |
| `?` | any single character | `j?h*n*` → *John*, *Johannes* |
| space | all of these words | `Marten de Lazera` |
| `"…"` | this exact phrase | `"de Lazera"` |
| `&` or `AND` | both terms | `Antwerp & barge` |
| `\|` or `OR` | either term | `Jansson OR silver` |
| `!` or `NOT` | excludes the term anywhere in the lading | `wool & !Antwerp` |
| `( )` | grouping | `(fish\|salt) & Yarm*th` |

A **lading ID** typed here (for example `3-5-A-0485`) shows that one record and
**ignores every other filter**.

**Kinds of goods** — every group as a tree, to browse rather than search.
*Any* keeps ladings carrying any selected group; *All* only those carrying
every one.

**Clear all filters** — the red icon at the right of the filter row.

## Sharing and export

The icons beside the tabs act on **the current filtered set**, not on
the whole corpus, except the last, which is a link.

- **Link** — copies the page URL. The URL carries the filters *and* the open
  tab, so a link reproduces exactly what you are looking at.
- **Quotation mark** — copies a citation.
- **CSV** — the filtered ladings as a spreadsheet, one row per cargo.
  `matches_filter` says whether the cargo itself meets the filter; with a ship or
  ship's-port filter it is "no" for a cargo that names a master other than the
  heading's. `date_basis`, `lading_unit`, `witnesses`, `text_from` and
  `supplied_note` say what is described under
  [Reading the accounts](#reading-the-accounts). Number signs are written into
  `cargo_text` and `heading`.
  `direction` is `import`, `export` or `indeterminate` (not known).
  The last columns say who and what each cargo travelled with: see
  [Masters, ships and merchants](python-jupyter.md#masters-ships-and-merchants).
- **JSON** — the filtered ladings as data, with the same account fields.
  *Right-click* to include annotations. Here `text` is left without number signs;
  `number_signs` lists them as `[position, sign]`. `direction` is `import`,
  `export` or `unknown`; the older `export` field (true or false) is absent where
  the direction is not known, so do not read its absence as "import".
- **Goods table** — a CSV with one row per commodity per cargo, keeping only the
  cargos that meet the filter themselves, with quantities, units, concepts,
  merchants and the cargo's money. It fetches about 16 MB the first time. Its
  columns are described under
  [Downloads from the table](python-jupyter.md#downloads-from-the-table).
- **PDF** — prints the filtered table, keeping the colour coding. Cargos that
  do not name a chosen term, kind of goods or person are omitted.
- **Full data tables** — a link to
  [Using the data in Python / Jupyter](python-jupyter.md): the whole corpus as
  tables, and a ready-made notebook.
