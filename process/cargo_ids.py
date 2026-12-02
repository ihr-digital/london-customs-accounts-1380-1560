"""
The public identifier of a cargo: `<lading_id>-<number>`.

The number is the cargo's position in its lading, counting from 0001, UNLESS the cargo
carries `seq`. Researchers may have cited these identifiers, so a cargo found later must
not renumber its neighbours: it takes the number of the cargo it follows plus a letter
(0001A, 0001B; 0000A if it comes first), and every cargo displaced by it is stamped with
the number it had before. The same rule is in docs/js/db_operations.js,
docs/js/export.js and docs/entity.html.
"""
import string


def cargo_number(cargo, index):
    return cargo.get("seq") or f"{index + 1:04d}"


def number_inserted(cargos, original_positions):
    """
    Stamp `seq` after cargos have been inserted into a lading, in place.

    `original_positions[i]` is where the i-th cargo that was there before now sits.
    """
    before = {}
    for old_index, position in enumerate(original_positions):
        before[position] = cargo_number(cargos[position], old_index)
    last, letters = "0000", iter(string.ascii_uppercase)
    for index, cargo in enumerate(cargos):
        if index in before:
            number = before[index]
            last, letters = number[:4], iter(string.ascii_uppercase)
            # a cargo that was itself inserted earlier keeps its letter
            for used in number[4:]:
                for letter in letters:
                    if letter == used:
                        break
        else:
            number = last + next(letters)
        if number == f"{index + 1:04d}":
            cargo.pop("seq", None)
        else:
            cargo["seq"] = number
    numbers = [cargo_number(c, i) for i, c in enumerate(cargos)]
    assert numbers == sorted(set(numbers)), f"cargo numbers not unique and in order: {numbers}"


def remove(cargos, positions):
    """
    Remove the cargos at `positions`, in place, leaving their numbers unused.

    Returns the removed cargos. `data/records` is keyed by position: rebuild it.
    """
    for index, cargo in enumerate(cargos):
        cargo["seq"] = cargo_number(cargo, index)
    removed = [cargos.pop(i) for i in sorted(positions, reverse=True)][::-1]
    for index, cargo in enumerate(cargos):
        if cargo["seq"] == f"{index + 1:04d}":
            del cargo["seq"]
    for cargo in removed:
        cargo.pop("seq", None)
    return removed
