// people_sets.js: groups of people carried between the Table (index.html) and the
// network page (network.html). Both pages name a person by the same number, the id of a
// name group (data/persons.json.gz; "m<id>" on the network page).
//
// A group is {id, name, source: "table"|"network", saved, people: [{pid, label}]}.
// Groups are kept in this browser's localStorage and nowhere else. The ids can be
// renumbered when the data are rebuilt, so each is saved with the name it stood for,
// and whoever reads a group should check the two still agree.

const PeopleSets = (() => {
    const KEY = "LCA_peopleSets";
    const KEEP = 20;

    function list() {
        try {
            const v = JSON.parse(localStorage.getItem(KEY));
            return Array.isArray(v) ? v : [];
        } catch (e) {
            return [];
        }
    }

    function write(sets) {
        // a full or unavailable store loses the oldest groups first, then all of them
        for (let n = Math.min(sets.length, KEEP); n > 0; n--) {
            try {
                localStorage.setItem(KEY, JSON.stringify(sets.slice(0, n)));
                return true;
            } catch (e) { /* try with fewer */ }
        }
        if (!sets.length) {
            try { localStorage.removeItem(KEY); } catch (e) { /* private window */ }
        }
        return false;
    }

    const get = id => list().find(s => s.id === id) || null;

    // "Alan Bell, John Frost and 3 others"
    function describe(people) {
        const names = people.slice(0, 2).map(p => plainName(p.label));
        const rest = people.length - names.length;
        return names.join(", ") + (rest > 0 ? ` and ${rest} other${rest === 1 ? "" : "s"}` : "");
    }

    // the Table adds a stated status in brackets to a name
    const plainName = label => String(label || "").replace(/\s*\([^)]*\)\s*$/, "").trim();

    // Saving the same people again replaces the earlier copy. Returns the group, or null
    // if the browser would not keep it.
    function save({name, source, people}) {
        const seen = new Set();
        const mine = [];
        for (const p of people) {
            const pid = String(p.pid);
            if (seen.has(pid)) continue;
            seen.add(pid);
            mine.push({pid, label: p.label});
        }
        const signature = mine.map(p => p.pid).sort().join(",");
        const others = list().filter(s => s.people.map(p => p.pid).sort().join(",") !== signature);
        const set = {id: "g" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36),
            name: name || describe(mine), source, saved: new Date().toISOString(), people: mine};
        return write([set, ...others]) ? set : null;
    }

    const remove = id => write(list().filter(s => s.id !== id));

    // the people chosen on the Table tab, as it last recorded them
    function tableSelection() {
        try {
            const state = JSON.parse(localStorage.getItem("LCA_FilterState"));
            return (state && state.personFilter) || [];
        } catch (e) {
            return [];
        }
    }

    return {list, get, save, remove, describe, plainName, tableSelection};
})();
