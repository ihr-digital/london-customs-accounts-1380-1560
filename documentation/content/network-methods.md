# How the network page calculates

This page describes every calculation made by the
[merchant network page](https://ihr-digital.github.io/london-customs-accounts-1380-1560/network.html), so that you can
judge its results, reproduce them, or do something different. It describes what the code does, not what an
ideal method would do. For how to use the page, see [Merchant networks](network.md).

The network page is **one example** of what can be done with the data. Its choices (what counts as a link,
how links are weighted, which names are drawn) are all open to argument.

The code is in the project's repository: `docs/js/network-core.js` (all the calculations),
`docs/js/network-graph.js` (drawing) and `process/build_tables.py` (the data files read).

## The units

* **Cargo**: one entry for goods, normally one merchant's (sometimes several jointly).
* **Lading**: a numbered entry of the edition holding one or more cargos. In many accounts it is a ship;
  in others a day, a journal entry or a merchant.
* **Name group**: what the page calls a merchant or shipmaster. It is every mention of exactly the same
  forename and surname spelling within a limited period (no group spans more than 40 years). It is **not**
  an identified person: one person spelled two ways is two groups, and namesakes may share one.
  Grouping is automatic.
* Merchants and shipmasters are kept apart: the same spelling can be one of each.

## Your cluster: the rules

Each condition is true or false of a cargo. Text conditions ignore case, accents and punctuation; commas
separate alternatives.

* *The conditions must be met by one and the same cargo*: a merchant is a member if at least one of
  their cargos satisfies the whole rule.
* *…by the same merchant, across their cargos*: each condition may be satisfied by a different cargo of
  theirs; "is not" then means *none* of their cargos.
* A merchant needs at least the stated number of matching cargos.
* **Leave out** removes any merchant with *any* cargo matching an exclusion.
* Names you add by hand are members whatever the rules say; names you reject never are.
* A matching cargo with no readable merchant name makes nobody a member; the page counts these.

## Merging, separating and saved decisions

Merging treats several name groups as one; separating moves ticked cargos into a new one. They are applied
in the order made. Decisions are stored with sample cargo identifiers rather than name-group numbers,
which can change when the data are rebuilt: on reloading, each is matched to the name group holding most
of its sample cargos, preferring one with the same name.

**Possibly the same person?** lists two kinds of candidate, and merges nothing itself:

1. the same name allowing common spelling changes (y/i, w/u, doubled letters, Latin case endings of the
   forename, a final -e of the surname);
2. for merchants, similar-*sounding* names: each name group's 30 nearest neighbours (cosine similarity of
   0.7 or more) in a space combining a phonetic embedding of forename and surname
   ([Symphonym](name-matching.md)) with date and stated status, restricted to groups within 50 years.
   Surnames beginning with a particle (*de*, *van*, *atte* …) are instead matched on the surname without
   it, with a similar forename.

Candidates active more than the stated number of years apart (default 20) are dropped; at most 25 are shown.

## Suggested additions

A ranking of names outside the cluster by resemblance to its members. **It is not a probability and has
not been validated against any independent list.**

### Five signals

For each candidate (every signal is measured without that person's own membership counting):

| Signal | Measured as |
|---|---|
| Similar other goods | Each merchant's goods as a vector weighted (1 + ln *n*) × ln((*N* + 1) / (*df* + 1)), where *n* is their cargos naming the good, *df* the merchants who trade it and *N* all merchants, scaled to unit length. The signal is the cosine similarity with the sum of the members' vectors. Goods named in your rules are left out, so that members are not found by the thing that defined them. |
| Shipped alongside members | Over the candidate's ladings, the mean share of the *other* merchants on the lading who are members. Ladings with more merchants than the size limit are ignored. |
| Used members' masters | The same, over the candidate's shipmasters: the share of each master's other merchants who are members. |
| Surname like a member's | The largest overlap (Jaccard index) of three-letter sequences between the surname and any member's, after treating y as i, collapsing doubled letters and dropping a patronymic *-son*. |
| Home ports | The same share as for masters, over the home ports of the ships used. |

A name is listed only if it has some actual connection: a shared lading or master, a surname score of at
least 0.4, or a goods score of at least 0.15.

### Weighting the signals

With five or more members, the weights are learned afresh by logistic regression each time:

* **positive** examples: the members (a sample of 1,500 if more);
* **negative** examples: non-members with a similar number of cargos (same power of two), drawn at random
  with a fixed seed, between 5 and 20 for each member, plus every name you rejected, counted five times;
* signals standardised; positives weighted to balance the negatives; ridge penalty λ = 2; fitted by
  Newton's method.

The "negatives" are merely not-yet-members, so some of them may belong in the cluster. With fewer than five
members, fixed weights are used instead (1 for goods, shared ladings and masters, 0.5 for surname, 0.25
for ports). "What the ranking is weighing" shows the weights; the bar beside a name is its position within
the list shown; the reasons listed are the signals that raised it.

## The three networks

First the filters are applied (years, customs type, direction, merchant status, ships only, and, if
chosen, only cargos matching the rules). Ladings with more merchants than the limit (default 50) are left
out entirely, and the page says how many. Unless you choose *Everyone*, only ladings with a member remain.

| Network | A line joins | **Count** weight |
|---|---|---|
| Merchants and shipmasters | a merchant and the master of one of their cargos | ladings in which that merchant had goods under that master |
| Merchants who shared a lading | two merchants on one lading | ladings both appear in |
| Shipmasters who shared a merchant | two masters used by one merchant, at any time within the filters | merchants who used both |

**Size-corrected** weight: each shared occasion counts 1/(*n* − 1) instead of 1 (when *n* > 2), where *n*
is the number of merchants on the lading, or for shipmaster pairs the number of masters that merchant
used. A crowded lading then says less about any one pair.

Lines below the *weakest line shown* (default 1; 0 for size-corrected) are hidden, and names left without a
line are not drawn unless you ask for members with no line.

## Which names are drawn

At most the stated number (default 300). With a cluster:

1. each member's strongest line, strongest first, so that a drawn member has a line (in the
   merchant–master network showing co-shippers, this and step 2 take at most three-quarters of the places);
2. members' other lines, by weight;
3. remaining places go to the names most strongly tied to those already chosen.

Without a cluster, the names with the greatest total line weight. In the two-mode network, merchants and
masters are taken alternately at step 3 and without a cluster.

**This selection changes the measures below**, which are worked out only on what is drawn. To measure a
whole network, raise the limit (the maximum is 1,500) or export the cargos and use your own tools.

## Measures and groups

* **Degree**: number of lines at a name.
* **Weighted degree**: the sum of their weights.
* **Betweenness**: Brandes' algorithm on shortest paths counted in *steps*, ignoring weights, divided by
  (*n* − 1)(*n* − 2) / 2 so that it lies between 0 and 1.
* **Connected components**: sets of names joined by some path, numbered from the largest.
* **Detected groups**: the Louvain method (modularity, resolution 1), using line weights, names visited in
  a fixed order, so the same network gives the same groups. A different order or method could divide it
  differently. Treat them as exploratory.

In the two-mode network these are computed without allowing for the two kinds of node, which affects how
degree and betweenness should be read.

## Through time

The timeline uses the **calendar year** of each lading's date (the Analysis tab uses years from
Michaelmas). In a window, a line's weight counts only the occasions dated within it (for shipmaster pairs,
merchants who used both within the window); undated ladings drop out. Line widths, and sizes by degree or
weighted degree, follow the window. Betweenness, components, detected groups, the choice of names and their
positions stay as computed for the whole period. The strip below shows which years any account of the
chosen customs types covers: an empty year is missing evidence.

In the GEXF export, each name and line carries the years in which it is attested. A shipmaster pair never
used by one merchant in the same year is dated to the first year by which both had been used, and marked.

## The drawing

A force-directed layout (d3-force): names repel one another, lines pull their ends together (more weakly at
busy names) and a gentle pull holds the picture in the middle. **Position and direction carry no meaning**;
only which names are joined does. The area available, the *Spread* and *Line length* sliders and dragging
all change the picture without changing the network. Size is drawn proportional to the square root of the
chosen measure, and line width to the square root of weight.

## Doing it your own way

Every cargo, with its merchants, masters, goods and dates, is in the
[downloadable tables](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/london-customs-accounts-tables.zip)
(columns described in
[datapackage.json](https://ihr-digital.github.io/london-customs-accounts-1380-1560/data/tables/datapackage.json)). The
page's own exports give the network as drawn (GEXF for [Gephi](https://gephi.org/), CSV) and all the
members' cargos. See also [Python and Jupyter](python-jupyter.md).

## Credit

The analysis design (three networks and a focus group of merchants with their co-shippers, first worked for
the importers of cordovan leather) is by María Grove-Gordillo.
