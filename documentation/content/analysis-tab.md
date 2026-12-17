# The Analysis tab

Choose **Analysis** beside the Table, Chart and Map tabs. It summarises what the table is showing:
set your filters on the Table tab, then switch across. Where a filter can tell cargos apart (people,
kinds of goods, search choices, words), only the matching cargos are counted, by the same rule as the
`matches_filter` column of the CSV download.

The views are **examples** of what can be done with the data, not findings. Take what is useful, then
download the data and ask your own questions.

## The Jupyter notebook

**Jupyter notebook for this tab** downloads `LCA_analysis.ipynb`, which rebuilds every view in Python from the
[public tables](python-jupyter.md). Its settings cell records what you were looking at, including any filters,
so *Run all* starts from your selection and every step of the calculation is there to read and change. Open it
in Jupyter, or upload it to [Google Colab](https://colab.research.google.com/). Each view's own CSV button
gives the figures behind that view alone.

Series are shown for one **customs type** at a time, and **Good in focus** drives the views of
quantity, value and goods entered together.

| View | What it shows |
|---|---|
| Coverage | Which accounts survive, and which of them hold the selection |
| Goods through time | Cargos naming each good, optionally per 100 cargos |
| Direction | Imports, exports and direction not known |
| Units and quantity | The units used for the good in focus, then quantities with one panel per unit |
| Value | How many cargos state a value, and values by year, with one-good and several-goods cargos apart |
| Merchant status | The status stated for merchants, by good |
| Ladings | The dated entries holding selected cargos, each linking to its record |
| Season | Cargos per covered calendar month |
| Goods entered together | Goods entered with the good in focus more often than expected, comparing within the same account and direction |
| Merchants | The most frequent names, and how concentrated the trade is among them |

Each chart states how many cargos or rows it rests on, and offers the data (CSV), the picture (SVG or
PNG) and a table view.

## Reading the charts

- A hatched year has no surviving account. It is unknown, not zero. Partly covered years are marked.
- A count of cargos says nothing about the amounts shipped.
- Panels in different units must not be added together, and units are not converted.
- A quantity is what the entry states in that unit: "5 sacci, 2 clavi" counts in both the sack and the
  clove panel; parts in one unit are added, or the editor's *Summa* is used. Contents and equivalent
  weights are left out. Panels for bales, barrels and the like may count containers, as the panel says.
  The data are `item_amounts` in the [downloadable tables](python-jupyter.md#quantities-use-item_amounts).
- A value belongs to a whole cargo. It is not divided between the goods, and it is not the duty paid.
- Merchants are name groups (one spelling within a period), not identified people.
- A lading is not always a ship.

See [what a historian needs to know first](python-jupyter.md#what-a-historian-needs-to-know-first).
For connections between merchants and shipmasters, see [merchant networks](network.md).
