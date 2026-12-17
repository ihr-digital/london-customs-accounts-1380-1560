# The Chart

**[Open the Chart](https://ihr-digital.github.io/london-customs-accounts-1380-1560/?view=chart)** — opens in the site itself.

The Chart is the overview. It counts the ladings **currently passing the Table's
filters**, period by period and customs type by customs type, and sets them against
two things: the periods for which an account of that type survives at all, and the
enrolled national totals of cloth and wool exports. Above all it shows **where there
is no evidence**. Breakdowns by goods, quantity, value, status or merchant are on the
Analysis tab.

## Reading it

There is one panel per customs type ticked on the Table tab, all sharing one time
axis, and each with its own vertical scale (the Petty Custom has far more ladings than
the wine accounts, and one scale would flatten the small ones). In each panel:

- **Blue bars** are the ladings in the selection in that period.
- **Hatching** means no account of that type survives for the period (or none that
  records the Table's chosen directions). Nothing can be said about it: it is a gap,
  not a nought, and the baseline is deliberately hidden under it.
- **A dark rule along the baseline** means an account survives for the period but
  holds nothing in the selection: a real nought.
- **The thin strip under each panel** shows how much of each period surviving
  accounts cover: grey for the whole period, light blue for part of it. A year with a
  short bar and a light-blue strip may simply be a year of which only a few months
  survive.
- **A paler top to a bar** is the ladings dated only to a span (for example "between
  April and June") that reaches beyond the period: each is counted in the period its
  span begins.

Point at any period, or tab to a panel and use the arrow keys, for the exact dates,
how much of the period the accounts cover, which accounts they are, and the count.

An account's period is taken from its title where the title states one, otherwise from
its first and last dated lading. A covered period does not promise that every entry of
that period survives.

## What is not plotted

The notes above the chart say how many ladings match the filters, how many are drawn,
and how many **match but carry no usable date**. Those cannot be placed on a time axis
(the Table lists them on request, from the link beside its count).

## Controls

- **Accounting year starts** — the date the accounting year begins on (Michaelmas by
  default). It moves every period boundary: the year, quarter or month runs from that
  day.
- **Periods** — years, quarters or months.
- **Compare with all surviving ladings of each type** — appears when the Table's
  filters pick out particular goods, people or words. It draws, in grey behind the
  blue, every lading of that type, direction and year, so that you can see what share
  of the surviving record the selection is.
- **Zoom** — drag across any panel to zoom to those periods; double-click, or press
  **Reset zoom**, to see everything again. From the keyboard, in a focused panel, `+`
  and `-` zoom in and out around the current period and `0` resets. The zoom is kept
  when you change the periods or the start of the year.

## The enrolled totals

Below the panels are the **enrolled accounts**: the crown's own annual totals of cloth
exports (in cloths) and wool exports (in sacks), by denizen, Hanse and alien
merchants, against which the surviving particular accounts are a sample.

- They are drawn **exactly as compiled**, year by year from Michaelmas, whatever
  start of year is chosen above. They are not smoothed, rescaled or interpolated: a
  **break in a line is a year with no figure**, and hatching marks years with no figure
  for any group. Wool, for instance, stops in 1542, and the alien wool figures have
  many single-year holes.
- Point at a year for the figures and the compiler's notes on it: many years cover
  only part of the year, some have "No account", and before 1400 the Hanse cloth
  figure often includes other aliens' imports.
- The figures were compiled by **Maria Grove-Gordillo** from the sources listed behind
  *various sources* beneath the chart (Carus-Wilson & Coleman, Fischer, Gould, and
  Jenks); the spreadsheet link downloads her compilation.

:::{note}
The chart used to draw these totals as a "normalised 5-year exponential moving
average". That series rescaled each group to a maximum of 100 and, in smoothing, filled
every hole in the record (it carried wool on, flat, from 1542 to 1560). It is no longer
used. The figures now come straight from the spreadsheet, by way of
`python3 -m process.enrolled_series --write`.
:::

## Downloads

- **Download the figures (CSV)** — one row per customs type and period, for the whole
  time span (not only the zoomed part): the period's dates, whether an account
  survives (`no_surviving_account`, `account_covers_part`, `account_covers_period`,
  `ladings_outside_account_periods`), the share of the period covered, the accounts,
  the ladings in the selection (blank, not 0, where no account survives), those dated
  only to a longer span, and all surviving ladings of that type.
- **Enrolled figures (CSV)** — the compiled annual totals with the compiler's notes.
- **SVG** and **PNG** — the chart as shown, with its title, notes and credits written
  in. **Show table** lists the figures on the page.

:::{note}
The chart follows the Table's filters. A narrow filter will show a small series
against a large enrolled total — that gap is the point of the comparison, not a
fault in it.
:::
