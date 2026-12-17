# Merchant networks

The [network page](https://ihr-digital.github.io/london-customs-accounts-1380-1560/network.html) builds a group of
merchants and draws how they are connected. Analysis design and initial development: María
Grove-Gordillo, who first built it for the importers of cordovan leather; that example loads in one click.

It is **an example** of what can be done with the data, not a finished instrument. Take what is useful from
it, then [download the data](python-jupyter.md) and ask your own questions. Every calculation is set out in
[How the network page calculates](network-methods.md).

## Moving people between the Table and the network

Choose people in the search box on the Table tab and press **Open in network**: they become the members of a
new cluster (people recorded only as shipmasters are left out, and the page says so). In the other
direction, **Show these members on the Table**, under *Members*, filters the Table to them, and the Chart,
Map and Analysis tabs follow. Groups are remembered by your browser only; *Save to file* keeps a cluster
for good or sends it to someone else.

## 1. Choose a group

Set conditions on cargos (goods, stated status, place, surname, master, ship's home port, years,
customs type, account, direction), combined as *all*, *any* or *is not*. Every merchant in a matching
cargo is a member.

## 2. Review it

**Suggestions** ranks other names that resemble the members (goods, shared ladings, shared masters,
names, ports) and says why each is suggested. Nothing is added unless you accept it, and each decision
re-ranks the list. It is a list to check, not a finding.

## 3. Say who is who

A name here is one spelling within a period, not an identified person, and one merchant is often
split across several. You can merge names you judge to be one person, separate them again and undo.
Shipmasters are especially fragmented: merge them before relying on a network of masters.

## 4. Read the network

Three views: merchants and shipmasters; merchants who share a lading; masters who share a merchant.
Click a name or a line to see its ladings. Names can be sized or coloured by number of connections,
bridging position, separate component or detected group. Detected groups are exploratory: they change
with the filters and with every merge.

Large networks are reduced to keep them readable, and ladings with very many merchants are left out.
The page states both limits, which you can change. The measures are worked out on the names drawn.

## 5. Through time

Play or drag the timeline (one year, five years, or accumulating); names keep their places. A year
with no surviving account is missing evidence, not an absence of trade.

## 6. Keep and share

Save the group to a file and load it again later. Export pictures (PNG, SVG), a video of the timeline,
the network for [Gephi](https://gephi.org/) (GEXF, with years), the names and links (CSV) and the
members' cargos (CSV).

A lading is not always a ship: tick the option to use only ladings that are ships if that matters.
