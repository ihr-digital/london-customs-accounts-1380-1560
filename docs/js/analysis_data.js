// analysis_data.js
//
// The data side of the Analysis tab: loads docs/data/analysis/ on demand (schema in the
// docstring of process/build_tables.py), turns the table's filtered ladings into a mask
// over cargos, and computes the figures each view draws. Nothing is aggregated from the
// Dexie database; Dexie is read only to decide WHICH cargos meet a person, goods, group
// or word filter, with the same function the CSV export uses (_cargoMatcher, export.js).

const AnalysisData = (() => {
    const BASE = "data/analysis/";
    let D = null;               // {meta, ladings, cargos, items, amounts}
    let loading = null;
    let net = null, netLoading = null;

    async function fetchPart(name) {
        return _fetchGzippedJson(BASE + name + ".json.gz", {revalidate: true});
    }

    function load() {
        if (!loading) {
            loading = Promise.all(["meta", "ladings", "cargos", "items", "amounts"].map(fetchPart))
                .then(([meta, ladings, cargos, items, amounts]) => {
                    for (const part of [ladings, cargos, items, amounts]) {
                        if (part.stamp !== meta.stamp) {
                            throw new Error("the analysis files come from different builds; reload the page");
                        }
                    }
                    D = index({meta, ladings, cargos, items, amounts});
                    return D;
                })
                .catch(err => { loading = null; throw err; });
        }
        return loading;
    }

    function loadNetwork() {
        if (!netLoading) {
            netLoading = load().then(() => Promise.all([fetchPart("network"), fetchPart("persons")]))
                .then(([network, persons]) => {
                    if (network.stamp !== D.meta.stamp || persons.stamp !== D.meta.stamp) {
                        throw new Error("the analysis files come from different builds; reload the page");
                    }
                    const names = new Map(persons.pid.map((p, i) =>
                        [p, `${persons.forename[i] || ""} ${persons.surname[i] || ""}`.trim()]));
                    net = {merchants: network.merchants, names};
                    return net;
                })
                .catch(err => { netLoading = null; throw err; });
        }
        return netLoading;
    }

    // Offsets so that the cargos of lading l are first[l] .. first[l+1]-1, the rows of
    // cargo c are itemFirst[c] .. itemFirst[c+1]-1, the amounts of row r are
    // amountFirst[r] .. amountFirst[r+1]-1 (one per unit), and each cargo's distinct concepts.
    function index(d) {
        const L = d.ladings.n, C = d.cargos.n, I = d.items.n;
        d.ladingIndex = new Map(d.ladings.id.map((id, i) => [id, i]));
        const offsets = (owner, nOwners) => {
            const first = new Int32Array(nOwners + 1);
            for (const o of owner) first[o + 1]++;
            for (let i = 0; i < nOwners; i++) first[i + 1] += first[i];
            return first;
        };
        d.first = offsets(d.cargos.lading, L);
        d.itemFirst = offsets(d.items.cargo, C);
        d.amountFirst = offsets(d.amounts.item, I);
        d.cargoConcepts = new Array(C);     // distinct concept indices of each cargo
        d.single = new Uint8Array(C);       // 1: every row is the same one concept
        for (let c = 0; c < C; c++) {
            const list = [];
            let unnamed = false;
            for (let i = d.itemFirst[c]; i < d.itemFirst[c + 1]; i++) {
                const k = d.items.concept[i];
                if (k < 0) unnamed = true;
                else if (!list.includes(k)) list.push(k);
            }
            d.cargoConcepts[c] = list;
            d.single[c] = (list.length === 1 && !unnamed) ? 1 : 0;
        }
        d.conceptByKey = new Map(d.meta.concepts.map((c, i) => [c.key, i]));
        d.nItems = I;
        return d;
    }

    // ── which cargos ────────────────────────────────────────────────────────

    const LADING_ID = /^\d+-\d+-[A-Z]-\d{4}(?:-[A-Z]+)?$/i;

    // The filters in force that can tell one cargo of a lading from another.
    function cargoFilters(fs) {
        const query = (fs.searchQuery || "").trim();
        const kinds = [];
        if ((fs.personFilter || []).length) kinds.push("people");
        if ((fs.groupFilter || []).length) kinds.push("kinds of goods");
        if ((fs.termFilter || []).length) kinds.push("search choices");
        if (query && !LADING_ID.test(query)) kinds.push("text");
        return kinds;
    }

    function filterKey(fs, ladings) {
        let h = 0;
        for (const v of ladings) {
            const s = v.lading_id;
            for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
        }
        return JSON.stringify([fs.searchQuery || "", (fs.personFilter || []).map(p => String(p.pid)),
            fs.groupFilter || [], (fs.termFilter || []).map(t => t.id), ladings.length, h]);
    }

    let cache = null;           // the last selection, by filterKey

    // The table's ladings -> {mask over cargos, ladings with a selected cargo, ...}.
    // `stale()` is asked between slices so that a newer filter abandons this one.
    async function select(ladings, fs, progress, stale) {
        await load();
        const key = filterKey(fs, ladings);
        if (cache && cache.key === key) return cache;
        const kinds = cargoFilters(fs);
        const mask = new Uint8Array(D.cargos.n);
        const rows = [], objects = [];
        let unknownLadings = 0, unknownCargos = 0, ladingCargos = 0;
        for (const v of ladings) {
            const l = D.ladingIndex.get(v.lading_id);
            if (l === undefined) { unknownLadings++; continue; }
            rows.push(l);
            objects.push(v);
            ladingCargos += D.first[l + 1] - D.first[l];
        }
        if (!kinds.length) {
            for (const l of rows) mask.fill(1, D.first[l], D.first[l + 1]);
        } else {
            if (typeof TermSearch !== "undefined"
                && (fs.termFilter || []).some(t => /^(pp|s):/.test(t.id))) await TermSearch.load();
            const matches = _cargoMatcher();
            const BATCH = 400;
            for (let at = 0; at < rows.length; at += BATCH) {
                const slice = objects.slice(at, at + BATCH);
                const stored = await db.cargos.where("lading_id").anyOf(slice.map(v => v.lading_id)).toArray();
                if (stale()) return null;
                const ladingOf = new Map(slice.map(v => [v.lading_id, v]));
                const idx = new Map();
                for (const l of rows.slice(at, at + BATCH)) {
                    for (let c = D.first[l]; c < D.first[l + 1]; c++) idx.set(D.ladings.id[l] + "-" + D.cargos.no[c], c);
                }
                for (const s of stored) {
                    // the shape the CSV export hands to the same matcher
                    const cargo = {id: s.id, text: s.cargo, annotations: s.annotations || [],
                        ...(s.ship_heading ? {ship_heading: s.ship_heading} : {})};
                    if (!matches(ladingOf.get(s.lading_id), cargo)) continue;
                    const c = idx.get(s.id);
                    if (c === undefined) unknownCargos++;
                    else mask[c] = 1;
                }
                progress(Math.min(1, (at + BATCH) / rows.length));
                await new Promise(r => setTimeout(r, 0));
                if (stale()) return null;
            }
        }
        let nCargos = 0;
        const ladingHit = [];
        for (const l of rows) {
            let n = 0;
            for (let c = D.first[l]; c < D.first[l + 1]; c++) n += mask[c];
            nCargos += n;
            if (n) ladingHit.push([l, n]);
        }
        cache = {key, mask, kinds, nCargos, ladingHit, tableLadings: ladings.length,
            ladingCargos, unknownLadings, unknownCargos};
        return cache;
    }

    // The comparison set: every cargo of the ticked customs types, directions and years,
    // whatever goods, people or words are filtered. Used for denominators and coverage.
    function context(fs) {
        const types = new Set(fs.visibleTypes || []);
        const showIn = fs.import !== false, showOut = fs.export !== false;
        const [y0, y1] = (fs.yearRange && fs.yearRange.length === 2) ? fs.yearRange : [0, 9999];
        const mask = new Uint8Array(D.cargos.n);
        const ladings = [];
        for (let l = 0; l < D.ladings.n; l++) {
            const type = D.meta.types[D.ladings.type[l]];
            if (!types.has(type)) continue;
            const dir = D.meta.directions[D.ladings.dir[l]];
            if (!(dir === "export" ? showOut : dir === "import" ? showIn : showIn && showOut)) continue;
            const y = D.ladings.mich_year[l];
            if (y && (y < y0 || y > y1)) continue;
            if (D.first[l + 1] === D.first[l]) continue;
            ladings.push(l);
            mask.fill(1, D.first[l], D.first[l + 1]);
        }
        return {mask, ladings, y0, y1};
    }

    // ── dates and coverage ──────────────────────────────────────────────────

    const DAY = 86400000;
    const ordinal = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY);
    const isoOrdinal = s => ordinal(+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10));

    // For each customs type, the set of days covered by an account that has at least one
    // lading in the context (so an import-only account does not "cover" exports), clipped
    // to the selected years.
    function coveredDays(ctx) {
        const accountsByType = new Map();
        for (const l of ctx.ladings) {
            const t = D.meta.types[D.ladings.type[l]];
            if (!accountsByType.has(t)) accountsByType.set(t, new Set());
            accountsByType.get(t).add(D.ladings.account[l]);
        }
        const lo = ctx.y0 > 0 ? ordinal(ctx.y0, 9, 29) : -Infinity;
        const hi = ctx.y1 < 9999 ? ordinal(ctx.y1 + 1, 9, 28) : Infinity;
        const out = new Map();
        for (const [t, accounts] of accountsByType) {
            const days = new Set();
            for (const a of accounts) {
                const acc = D.meta.accounts[a];
                if (!acc.from || !acc.to) continue;
                const to = Math.min(isoOrdinal(acc.to), hi);
                for (let d = Math.max(isoOrdinal(acc.from), lo); d <= to; d++) days.add(d);
            }
            out.set(t, {days, accounts});
        }
        return out;
    }

    // Share of the accounting year from 29 September of `y` that `days` covers.
    function yearCoverage(days, y) {
        const from = ordinal(y, 9, 29), to = ordinal(y + 1, 9, 29);
        let n = 0;
        for (let d = from; d < to; d++) if (days.has(d)) n++;
        return n / (to - from);
    }

    // Covered months, by calendar month (index 0 = January), as fractions of a month.
    function monthCoverage(days) {
        const out = new Array(12).fill(0);
        for (const d of days) {
            const date = new Date(d * DAY);
            const y = date.getUTCFullYear(), m = date.getUTCMonth();
            out[m] += 1 / new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
        }
        return out;
    }

    return {
        load, loadNetwork, select, context, cargoFilters, coveredDays, yearCoverage, monthCoverage,
        ordinal, isoOrdinal,
        get data() { return D; },
    };
})();
