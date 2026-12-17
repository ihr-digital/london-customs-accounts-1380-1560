// network-core.js
//
// Everything the Networks page computes, with no DOM: the data model over
// docs/data/analysis/ (see the docstring of process/build_tables.py), cluster rules,
// identity (name groups, merges, splits), suggested additions, the three network
// projections and the graph measures. network-worker.js loads it.
//
// The analysis design (three projections, a focus group of merchants with their
// co-shippers) follows work by Maria Grove-Gordillo. This code is written afresh.
//
// Node ids: "m<pid>" a merchant name group, "s<i>" a master (index into master_dict),
// "mx<n>" / "sx<n>" a part split off by the user. Merchants and masters are separate
// namespaces, so one spelling can be both.

(function (global) {
"use strict";

const STATUS_NAMES = ["denizen", "alien", "hanse", "spanish"];
const DIR_NAMES = ["unknown", "import", "export"];

// ---------------------------------------------------------------- small helpers

function fold(s) {
    return (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
        .replace(/[^a-z0-9æœðþȝ ]/g, "").replace(/\s+/g, " ").trim();
}

// A looser key for "could these be one person": common spelling swaps and the Latin
// case endings of forenames. Only ever used to SUGGEST.
function looseKey(forename, surname) {
    const squash = s => fold(s).replace(/y/g, "i").replace(/w/g, "u").replace(/(.)\1+/g, "$1");
    const f = squash(forename).replace(/(ibus|ium|us|um|em|am|is|es|ae|i|o|e|a)$/, "");
    const s = squash(surname).replace(/ /g, "").replace(/e$/, "");
    return f + "|" + s;
}

function mulberry32(a) {
    return function () {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const push = (map, key, value) => {
    const a = map.get(key);
    if (a) a.push(value); else map.set(key, [value]);
};

// ---------------------------------------------------------------- data

function Model(files) {
    const {meta, ladings, cargos, items, network, persons} = files;
    const stamps = [meta, ladings, cargos, items, network, persons].map(f => f.stamp);
    if (new Set(stamps).size !== 1) {
        throw new Error("The analysis files are from different builds (" + stamps.join(", ") +
            "). Reload the page; if it persists the site is mid-update.");
    }
    this.meta = meta; this.L = ladings; this.C = cargos; this.I = items; this.N = network;
    const nC = cargos.n, nL = ladings.n;

    this.names = new Map();                        // pid -> [forename, surname]
    for (let i = 0; i < persons.n; i++) this.names.set(persons.pid[i], [persons.forename[i] || "", persons.surname[i] || ""]);

    this.ladingStart = new Int32Array(nL + 1);
    this.ladingStart.fill(-1);
    for (let c = nC - 1; c >= 0; c--) this.ladingStart[cargos.lading[c]] = c;
    this.ladingStart[nL] = nC;
    for (let l = nL - 1; l >= 0; l--) if (this.ladingStart[l] < 0) this.ladingStart[l] = this.ladingStart[l + 1];

    this.itemStart = new Int32Array(nC + 1);
    let k = 0;
    for (let c = 0; c < nC; c++) {
        this.itemStart[c] = k;
        while (k < items.n && items.cargo[k] === c) k++;
    }
    this.itemStart[nC] = k;

    this.ladingIndex = new Map(ladings.id.map((id, i) => [id, i]));
    this.conceptIndex = new Map(meta.concepts.map((c, i) => [c.key, i]));
    this.conceptCargos = new Int32Array(meta.concepts.length);
    for (const list of network.concepts) for (const i of list) this.conceptCargos[i]++;

    this.extra = null;          // columns of tables/cargos.csv, loaded on demand
    this.qualRows = null;       // rows of tables/items.csv with a qualifier, on demand
    this.setIdentity({});
}

Model.prototype.cargoId = function (c) {
    return this.L.id[this.C.lading[c]] + "-" + this.C.no[c];
};

Model.prototype.cargoIndex = function (id) {
    const cut = id.lastIndexOf("-");
    const l = this.ladingIndex.get(id.slice(0, cut));
    if (l === undefined) return undefined;
    const no = id.slice(cut + 1);
    for (let c = this.ladingStart[l]; c < this.ladingStart[l + 1]; c++) if (this.C.no[c] === no) return c;
    return undefined;
};

// ---------------------------------------------------------------- identity

// decisions: {merges: [{at, refs: [ref, ...]}], splits: [{at, ref, cargos: [cargo id]}],
//             accepted: [ref], rejected: [ref]}
// ref: {role: "merchant"|"master", name, cargos: [cargo id, ...]}
// Everything is keyed on cargo identifiers, so a saved cluster survives a rebuild that
// renumbers the name groups. `at` is the order in which merges and separations were
// made: they are replayed in that order, so either can act on the result of the other.
Model.prototype.setIdentity = function (decisions) {
    const N = this.N, nC = this.C.n;
    const base = {merchant: N.merchants, master: N.masters};
    const prefix = {merchant: "m", master: "s"};
    this.unresolved = [];
    const ids = this.decisionIds = {accepted: [], rejected: [], merges: [], splits: []};
    this.splitInfo = new Map();                    // split node id -> {from, label}
    this.mergeMembers = new Map();                 // merged node id -> the ids in it
    const parent = new Map();                      // absorbed node id -> the one it joined
    const find = x => {
        let r = x;
        while (parent.has(r)) r = parent.get(r);
        return r;
    };
    this.find = find;

    // 1. name groups
    const occ = {};
    for (const role of ["merchant", "master"]) {
        occ[role] = new Array(nC);
        const p = prefix[role];
        for (let c = 0; c < nC; c++) occ[role][c] = base[role][c].map(x => p + x);
    }
    this.occ = occ;

    // 2. the user's merges and separations, in the order they were made
    const ops = [...(decisions.merges || []).map((d, i) => ({kind: "merge", d, i})),
                 ...(decisions.splits || []).map((d, i) => ({kind: "split", d, i}))]
        .sort((a, b) => (a.d.at || 0) - (b.d.at || 0));
    for (const {kind, d, i} of ops) {
        if (kind === "split") {
            const from = this.resolveRef(d.ref);
            ids.splits[i] = from;
            if (!from) { this.unresolved.push({kind, ref: d.ref}); continue; }
            const role = d.ref.role, id = prefix[role] + "x" + (i + 1);
            for (const cid of d.cargos) {
                const c = this.cargoIndex(cid);
                if (c === undefined) continue;
                occ[role][c] = occ[role][c].map(x => x === from ? id : x);
            }
            this.splitInfo.set(id, {from, base: this.baseName(from), surname: this.surnameOf(from),
                                    forename: this.forenameOf(from), label: d.ref.name + " [separated " + (i + 1) + "]"});
            continue;
        }
        const found = d.refs.map(ref => {
            const id = this.resolveRef(ref);
            if (!id) this.unresolved.push({kind, ref});
            return id;
        });
        ids.merges[i] = found;
        const distinct = [...new Set(found.filter(Boolean))];
        if (distinct.length < 2) continue;
        const into = distinct[0], others = new Set(distinct.slice(1)), role = this.roleOf(into);
        const parts = new Set(this.parts(into));
        for (const o of others) {
            for (const x of this.parts(o)) parts.add(x);
            this.mergeMembers.delete(o);
            parent.set(o, into);
        }
        this.mergeMembers.set(into, parts);
        for (let c = 0; c < nC; c++) {
            const a = occ[role][c];
            if (a.some(x => others.has(x))) occ[role][c] = [...new Set(a.map(x => others.has(x) ? into : x))];
        }
    }

    // 3. node -> cargos
    this.nodeCargos = {merchant: new Map(), master: new Map()};
    for (const role of ["merchant", "master"]) {
        const m = this.nodeCargos[role];
        for (let c = 0; c < nC; c++) for (const id of occ[role][c]) push(m, id, c);
    }
    this._goods = null;
    this._loose = null;
};

// Which present node does a saved reference mean? Majority vote of its cargos.
Model.prototype.resolveRef = function (ref) {
    if (!ref || !Array.isArray(ref.cargos)) return null;
    const role = ref.role === "master" ? "master" : "merchant";
    const votes = new Map(), named = new Map(), want = fold(ref.name || "").replace(/ separated \d+$/, "");
    const occ = this.occ && this.occ[role];
    if (!occ) return null;
    for (const cid of ref.cargos) {
        const c = this.cargoIndex(cid);
        if (c === undefined) continue;
        let ids = occ[c];
        if (ids.length > 1) {
            const same = ids.filter(id => fold(this.baseName(id)) === want);
            if (same.length) ids = same;
        }
        for (const id of ids) {
            votes.set(id, (votes.get(id) || 0) + 1);
            if (fold(this.baseName(id)) === want) named.set(id, (named.get(id) || 0) + 1);
        }
    }
    // a node of the saved name wins over a mere co-occupant of the same cargos
    let best = null, top = 0;
    for (const [id, v] of named.size ? named : votes) if (v > top) { best = id; top = v; }
    return best;
};

Model.prototype.parts = function (id) {
    const set = this.mergeMembers && this.mergeMembers.get(id);
    return set ? [...set] : [id];
};

Model.prototype.baseName = function (id) {
    if (id[1] === "x") {
        const s = this.splitInfo.get(id);
        return s ? s.label : id;
    }
    const n = +id.slice(1);
    if (id[0] === "m") {
        const p = this.names.get(n);
        return p ? (p[0] + " " + p[1]).trim() : "name group " + n;
    }
    const d = this.N.master_dict[n];
    return d ? d[1] : "master " + n;
};

Model.prototype.surnameOf = function (id) {
    if (id[1] === "x") {
        const s = this.splitInfo.get(id);
        return s ? s.surname : "";
    }
    const n = +id.slice(1);
    if (id[0] === "m") return (this.names.get(n) || ["", ""])[1];
    const d = this.N.master_dict[n];
    if (!d) return "";
    const known = d[0] != null && this.names.get(d[0]);
    return known ? known[1] : d[1].split(" ").slice(1).join(" ");
};

Model.prototype.forenameOf = function (id) {
    if (id[1] === "x") {
        const s = this.splitInfo.get(id);
        return s ? s.forename : "";
    }
    const n = +id.slice(1);
    if (id[0] === "m") return (this.names.get(n) || ["", ""])[0];
    const d = this.N.master_dict[n];
    const known = d && d[0] != null && this.names.get(d[0]);
    return known ? known[0] : (d ? d[1].split(" ")[0] : "");
};

Model.prototype.label = function (id) {
    const parts = this.parts(id);
    const extra = new Set(parts.map(p => this.baseName(p)));
    extra.delete(this.baseName(id));
    return this.baseName(id) + (parts.length > 1 ? (extra.size ? " (+ " + [...extra].join(", ") + ")" : " (merged)") : "");
};

Model.prototype.roleOf = id => id[0] === "s" ? "master" : "merchant";

Model.prototype.cargosOf = function (id) {
    return this.nodeCargos[this.roleOf(id)].get(id) || [];
};

Model.prototype.refOf = function (id) {
    const cargos = this.cargosOf(id);
    const step = Math.max(1, Math.floor(cargos.length / 12));
    const pick = [];
    for (let i = 0; i < cargos.length && pick.length < 12; i += step) pick.push(this.cargoId(cargos[i]));
    return {role: this.roleOf(id), name: this.baseName(id), cargos: pick};
};

// the members as they stand, for the record in a saved file: cargo identifiers, not name ids
Model.prototype.memberRecord = function () {
    return [...(this.members || [])].map(id => ({
        name: this.baseName(id),
        names: this.parts(id).map(p => this.baseName(p)),
        how: this.accepted.has(id) ? "added or confirmed by hand" : "rules",
        cargos: this.cargosOf(id).map(c => this.cargoId(c)),
    }));
};

Model.prototype.summary = function (id) {
    const cargos = this.cargosOf(id), L = this.L, C = this.C;
    let min = 0, max = 0, status = 0;
    const lad = new Set();
    for (const c of cargos) {
        const l = C.lading[c], y = L.year[l];
        lad.add(l);
        if (y) { if (!min || y < min) min = y; if (y > max) max = y; }
        if (id[0] === "m") status |= C.status[c];
    }
    return {id, label: this.label(id), role: this.roleOf(id), cargos: cargos.length,
            ladings: lad.size, yearMin: min, yearMax: max, status};
};

// ---------------------------------------------------------------- rules

// rules: {scope: "cargo"|"merchant", match: "all"|"any", minCargos,
//         groups: [{match: "all"|"any", conditions: [cond]}], exclude: [cond]}
// cond:  {field, not, ...}
Model.prototype.needs = function (rules, view) {
    const conds = [...(rules.groups || []).flatMap(g => g.conditions), ...(rules.exclude || [])];
    return {
        extra: conds.some(c => c.field === "place" && (c.text || "").trim()),
        quals: conds.some(c => (c.field === "concept" || c.field === "group") && (c.qualifier || "").trim()),
    };
};

function complete(c) {
    switch (c.field) {
        case "concept": case "group": case "status": case "type": case "direction": case "port":
            return !!(c.values && c.values.length) || !!(c.qualifier || "").trim();
        case "surname": case "forename": case "master": case "place": case "account":
            return !!(c.text || "").trim();
        case "years": return !!(c.from || c.to);
        default: return false;
    }
}

function textMatcher(op, text) {
    const alts = String(text).split(/[,|;]/).map(fold).filter(Boolean);
    return value => {
        const v = fold(value);
        return alts.some(a => op === "is" ? v === a : op === "starts" ? v.startsWith(a)
            : op === "ends" ? v.endsWith(a) : v.includes(a));
    };
}

// -> predicate (cargo index, merchant node id)
Model.prototype.predicate = function (cond) {
    const m = this.meta, L = this.L, C = this.C, N = this.N, I = this.I;
    switch (cond.field) {
        case "concept":
        case "group": {
            const q = fold(cond.qualifier || "");
            if (q) {
                if (!this.qualRows) throw new Error("The qualifier table is not available on this copy of the site.");
                const want = new Set(cond.values || []);
                const hits = new Set();
                for (const r of this.qualRows) {
                    if (want.size && !(cond.field === "concept" ? want.has(r.concept) : r.groups.some(g => want.has(g)))) continue;
                    if (r.quals.some(x => x === q || x.split(" ").includes(q))) hits.add(r.cargo);
                }
                return c => hits.has(c);
            }
            const wanted = new Set();
            if (cond.field === "concept") {
                for (const k of cond.values) if (this.conceptIndex.has(k)) wanted.add(this.conceptIndex.get(k));
            } else {
                const gs = new Set(cond.values.map(g => m.groups.indexOf(g)));
                m.concepts.forEach((c, i) => { if (c.groups.some(g => gs.has(g))) wanted.add(i); });
            }
            return c => N.concepts[c].some(i => wanted.has(i));
        }
        case "status": {
            let mask = 0, none = false;
            for (const v of cond.values) {
                if (v === "none") none = true;
                else mask |= 1 << STATUS_NAMES.indexOf(v);
            }
            return c => (C.status[c] & mask) !== 0 || (none && C.status[c] === 0);
        }
        case "type": {
            const set = new Set(cond.values.map(v => m.types.indexOf(v)));
            return c => set.has(L.type[C.lading[c]]);
        }
        case "direction": {
            const set = new Set(cond.values.map(v => DIR_NAMES.indexOf(v)));
            return c => set.has(L.dir[C.lading[c]]);
        }
        case "years": {
            const from = +cond.from || 0, to = +cond.to || 9999;
            return c => { const y = L.year[C.lading[c]]; return y > 0 && y >= from && y <= to; };
        }
        case "account": {
            const alts = cond.text.split(/[,;\s]+/).filter(Boolean).map(s => s.toUpperCase());
            const set = new Set();
            m.accounts.forEach((a, i) => {
                if (alts.some(x => a.volume === x || a.id === x)) set.add(i);
            });
            return c => set.has(L.account[C.lading[c]]);
        }
        case "port": {
            const match = textMatcher("is", cond.values.join(","));
            const set = new Set();
            m.ports.forEach((p, i) => { if (match(p.name)) set.add(i); });
            return c => N.ports[c].some(i => set.has(i));
        }
        case "surname":
        case "forename": {
            const match = textMatcher(cond.op || "contains", cond.text), cache = new Map();
            return (c, node) => {
                let v = cache.get(node);
                if (v === undefined) {
                    v = this.parts(node).some(p => match(cond.field === "surname" ? this.surnameOf(p) : this.forenameOf(p)));
                    cache.set(node, v);
                }
                return v;
            };
        }
        case "master": {
            const match = textMatcher(cond.op || "contains", cond.text), cache = new Map();
            return c => this.occ.master[c].some(id => {
                let v = cache.get(id);
                if (v === undefined) {
                    v = this.parts(id).some(p => match(this.baseName(p)));
                    cache.set(id, v);
                }
                return v;
            });
        }
        case "place": {
            if (!this.extra) throw new Error("Stated merchant places need the cargo table, which is not available on this copy of the site.");
            const match = textMatcher(cond.op || "contains", cond.text), place = this.extra.merchant_place;
            return c => !!place[c] && match(place[c]);
        }
        default: return () => false;
    }
};

Model.prototype.setCluster = function (rules, decisions) {
    decisions = decisions || {};
    this.setIdentity(decisions);
    const groups = (rules.groups || []).map(g => ({
        match: g.match || "all",
        conds: g.conditions.filter(complete).map(c => ({not: !!c.not, test: this.predicate(c), field: c.field})),
    })).filter(g => g.conds.length);
    const exclude = (rules.exclude || []).filter(complete).map(c => this.predicate(c));
    const any = (rules.match || "all") === "any";
    const merchantScope = rules.scope === "merchant";
    const minCargos = Math.max(1, +rules.minCargos || 1);
    const matched = new Set();             // cargos that put members in the cluster
    const ruleCount = new Map();           // node -> matching cargos
    const ruleMembers = new Set();

    if (groups.length) {
        for (const [node, cargos] of this.nodeCargos.merchant) {
            let ok, mine;
            if (merchantScope) {
                const gv = groups.map(g => {
                    const vals = g.conds.map(c => {
                        const hit = cargos.some(x => c.test(x, node));
                        return c.not ? !hit : hit;
                    });
                    return g.match === "any" ? vals.some(Boolean) : vals.every(Boolean);
                });
                ok = any ? gv.some(Boolean) : gv.every(Boolean);
                if (!ok) continue;
                mine = cargos.filter(x => groups.some(g => g.conds.some(c => !c.not && c.test(x, node))));
                if (!mine.length) mine = cargos;
            } else {
                const test = x => {
                    const f = c => c.not ? !c.test(x, node) : c.test(x, node);
                    const g = gr => gr.match === "any" ? gr.conds.some(f) : gr.conds.every(f);
                    return any ? groups.some(g) : groups.every(g);
                };
                mine = cargos.filter(test);
                ok = mine.length > 0;
            }
            if (!ok || mine.length < minCargos) continue;
            if (exclude.some(t => cargos.some(x => t(x, node)))) continue;
            ruleMembers.add(node);
            ruleCount.set(node, mine.length);
            for (const x of mine) matched.add(x);
        }
    }

    const resolve = (list, kind) => {
        const out = new Set();
        for (const ref of list || []) {
            const id = this.resolveRef(ref);
            this.decisionIds[kind].push(id);
            if (id) out.add(id); else this.unresolved.push({kind, ref});
        }
        return out;
    };
    this.accepted = resolve(decisions.accepted, "accepted");
    this.rejected = resolve(decisions.rejected, "rejected");
    this.members = new Set(ruleMembers);
    for (const id of this.accepted) if (id[0] === "m") this.members.add(id);
    for (const id of this.rejected) this.members.delete(id);
    // a rejected name takes its matching cargos with it
    this.matched = new Set();
    for (const c of matched) if (this.occ.merchant[c].some(n => this.members.has(n))) this.matched.add(c);
    for (const id of this.accepted) {
        if (this.members.has(id) && !ruleMembers.has(id)) for (const c of this.cargosOf(id)) this.matched.add(c);
    }
    this.ruleMembers = ruleMembers;
    this.ruleCount = ruleCount;

    // concepts the rules themselves ask for: left out of "goods similarity"
    this.ruleConcepts = new Set();
    for (const g of rules.groups || []) for (const c of g.conditions) {
        if (c.not || !complete(c)) continue;
        if (c.field === "concept") for (const k of c.values || []) {
            if (this.conceptIndex.has(k)) this.ruleConcepts.add(this.conceptIndex.get(k));
        }
        if (c.field === "group") {
            const gs = new Set((c.values || []).map(g => this.meta.groups.indexOf(g)));
            this.meta.concepts.forEach((x, i) => { if (x.groups.some(v => gs.has(v))) this.ruleConcepts.add(i); });
        }
    }

    const list = [...this.members].map(id => {
        const s = this.summary(id);
        s.matching = ruleCount.get(id) || 0;
        s.how = this.accepted.has(id) ? (ruleMembers.has(id) ? "rules, confirmed" : "added by you") : "rules";
        return s;
    }).sort((a, b) => b.matching - a.matching || b.cargos - a.cargos || a.label.localeCompare(b.label));
    let unnamed = 0;
    for (const c of this.matched) if (!this.occ.merchant[c].length) unnamed++;

    return {
        members: list,
        matchedCargos: this.matched.size,
        ruleMembers: ruleMembers.size,
        rejected: [...this.rejected].map(id => ({id, label: this.label(id)})),
        unresolved: this.unresolved,
        decisionIds: {
            accepted: this.decisionIds.accepted, rejected: this.decisionIds.rejected,
            // as they appear now, i.e. after merging
            merges: this.decisionIds.merges.map(g => (g || []).map(id => id && this.find(id))),
            splits: this.decisionIds.splits,
        },
        splitNodes: [...this.splitInfo.keys()],
        unnamed,
        anonymousMatches: this.anonymousMatches(groups, any),
    };
};

// matching cargos with no readable merchant name: they cannot make anyone a member
Model.prototype.anonymousMatches = function (groups, any) {
    if (!groups.length) return 0;
    let n = 0;
    for (let c = 0; c < this.C.n; c++) {
        if (this.occ.merchant[c].length) continue;
        const f = x => {
            if (x.field === "surname" || x.field === "forename") return false;
            return x.not ? !x.test(c, null) : x.test(c, null);
        };
        const g = gr => gr.match === "any" ? gr.conds.some(f) : gr.conds.every(f);
        if (any ? groups.some(g) : groups.every(g)) n++;
    }
    return n;
};

// ---------------------------------------------------------------- suggestions

const FEATURES = [
    ["goods", "similar other goods"],
    ["colading", "shipped alongside members"],
    ["master", "used members' masters"],
    ["name", "surname like a member's"],
    ["port", "ships from members' home ports"],
];

function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
        [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
        const d = A[i][i] || 1e-12;
        for (let r = i + 1; r < n; r++) {
            const f = A[r][i] / d;
            for (let k = i; k < n; k++) A[r][k] -= f * A[i][k];
            b[r] -= f * b[i];
        }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let s = b[i];
        for (let k = i + 1; k < n; k++) s -= A[i][k] * x[k];
        x[i] = s / (A[i][i] || 1e-12);
    }
    return x;
}

// Ridge-penalised logistic regression by Newton's method. rows: [{x, y, w}]
function logistic(rows, d, lambda) {
    let beta = new Array(d + 1).fill(0);
    for (let it = 0; it < 25; it++) {
        const g = new Array(d + 1).fill(0);
        const H = Array.from({length: d + 1}, () => new Array(d + 1).fill(0));
        for (const r of rows) {
            let z = beta[d];
            for (let j = 0; j < d; j++) z += beta[j] * r.x[j];
            const p = 1 / (1 + Math.exp(-z));
            const v = r.w * Math.max(p * (1 - p), 1e-6), e = r.w * (r.y - p);
            for (let j = 0; j <= d; j++) {
                const xj = j === d ? 1 : r.x[j];
                g[j] += e * xj;
                for (let k = j; k <= d; k++) H[j][k] += v * xj * (k === d ? 1 : r.x[k]);
            }
        }
        for (let j = 0; j <= d; j++) {
            for (let k = 0; k < j; k++) H[j][k] = H[k][j];
            if (j < d) { H[j][j] += lambda; g[j] -= lambda * beta[j]; }
            H[j][j] += 1e-8;
        }
        const step = solve(H, g);
        let size = 0;
        for (let j = 0; j <= d; j++) { beta[j] += step[j]; size += Math.abs(step[j]); }
        if (size < 1e-6) break;
    }
    return beta;
}

Model.prototype.trigrams = function (surname) {
    let s = fold(surname).replace(/ /g, "").replace(/y/g, "i").replace(/(.)\1+/g, "$1");
    // a shared patronymic ending is no resemblance: compare what comes before it
    const stem = s.replace(/(e|i)?son$/, "");
    if (stem !== s && stem.length >= 3) s = stem;
    if (s.length < 3) return [];
    const t = "^" + s + "$", out = new Set();
    for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
    return [...out];
};

// opts: {status: [names], from, to, limit, sizeCap}
Model.prototype.suggest = function (opts) {
    const members = this.members || new Set();
    if (!members.size) return {rows: [], note: "The cluster has no members yet: set some rules or add a name.", weights: []};
    const M = this.meta, N = this.N, C = this.C, L = this.L;
    const cap = opts.sizeCap || 50;
    const skip = this.ruleConcepts || new Set();
    const merchants = this.nodeCargos.merchant;

    // goods vectors (tf-idf over concepts, rule concepts left out)
    const df = new Float64Array(M.concepts.length), vec = new Map();
    for (const [node, cargos] of merchants) {
        const tf = new Map();
        for (const c of cargos) for (const i of N.concepts[c]) if (!skip.has(i)) tf.set(i, (tf.get(i) || 0) + 1);
        for (const i of tf.keys()) df[i]++;
        vec.set(node, tf);
    }
    const nNodes = merchants.size;
    for (const tf of vec.values()) {
        let norm = 0;
        for (const [i, n] of tf) {
            const w = (1 + Math.log(n)) * Math.log((nNodes + 1) / (df[i] + 1));
            tf.set(i, w); norm += w * w;
        }
        norm = Math.sqrt(norm) || 1;
        for (const [i, w] of tf) tf.set(i, w / norm);
    }
    const centroid = new Float64Array(M.concepts.length);
    for (const id of members) for (const [i, w] of vec.get(id) || []) centroid[i] += w;
    let cNorm = 0;
    for (const v of centroid) cNorm += v * v;

    // ladings, masters and ports: how many of their merchants are members
    const ladingSet = new Map(), masterSet = new Map(), portSet = new Map();
    const addTo = (map, key, v) => { let s = map.get(key); if (!s) map.set(key, s = new Set()); s.add(v); };
    for (let c = 0; c < C.n; c++) {
        for (const m of this.occ.merchant[c]) {
            addTo(ladingSet, C.lading[c], m);
            for (const s of this.occ.master[c]) addTo(masterSet, s, m);
            for (const p of N.ports[c]) addTo(portSet, p, m);
        }
    }
    const countMembers = map => {
        const out = new Map();
        for (const [k, set] of map) {
            let n = 0;
            for (const x of set) if (members.has(x)) n++;
            out.set(k, n);
        }
        return out;
    };
    const ladingMem = countMembers(ladingSet), masterMem = countMembers(masterSet), portMem = countMembers(portSet);

    // surnames
    const memberGrams = [], gramIndex = new Map();
    for (const id of members) {
        const g = this.trigrams(this.surnameOf(id));
        const k = memberGrams.length;
        memberGrams.push({id, n: g.length, name: this.surnameOf(id)});
        for (const t of g) push(gramIndex, t, k);
    }
    const nameCache = new Map();
    const nameLike = node => {
        const surname = this.surnameOf(node);
        let top = nameCache.get(surname);
        if (!top) {
            const g = this.trigrams(surname), overlap = new Map();
            for (const t of g) for (const k of gramIndex.get(t) || []) overlap.set(k, (overlap.get(k) || 0) + 1);
            top = [...overlap].map(([k, o]) => [o / (g.length + memberGrams[k].n - o), k])
                .sort((a, b) => b[0] - a[0]).slice(0, 2);
            nameCache.set(surname, top);
        }
        for (const [j, k] of top) if (memberGrams[k].id !== node) return [j, memberGrams[k].name];
        return [0, ""];
    };

    // every signal is measured without the person's own membership counting
    const features = node => {
        const cargos = merchants.get(node), self = members.has(node) ? 1 : 0;
        const v = vec.get(node);
        let dot = 0;
        for (const [i, w] of v) dot += w * centroid[i];
        let goods = 0;
        if (v.size) {
            if (self) {
                const rest = cNorm - 2 * dot + 1;
                goods = rest > 1e-9 ? (dot - 1) / Math.sqrt(rest) : 0;
            } else goods = cNorm > 0 ? dot / Math.sqrt(cNorm) : 0;
        }
        const lads = new Set(), masters = new Set(), ports = new Set();
        for (const c of cargos) {
            lads.add(C.lading[c]);
            for (const s of this.occ.master[c]) masters.add(s);
            for (const p of N.ports[c]) ports.add(p);
        }
        const share = (keys, sets, counts, limit) => {
            let sum = 0, n = 0, hit = 0;
            for (const k of keys) {
                const size = sets.get(k).size - 1;
                if (size < 1 || (limit && size >= limit)) continue;
                const mem = counts.get(k) - self;
                sum += mem / size; n++;
                if (mem > 0) hit++;
            }
            return {value: n ? sum / n : 0, hit, n};
        };
        const co = share(lads, ladingSet, ladingMem, cap);
        const ma = share(masters, masterSet, masterMem, 0);
        const po = share(ports, portSet, portMem, 0);
        const [nm, like] = nameLike(node);
        return {x: [Math.max(0, goods), co.value, ma.value, nm, po.value], co, ma, po, like, masters, lads};
    };

    // training: members against name groups of similar activity, plus the user's rejections
    const bin = node => Math.floor(Math.log2(merchants.get(node).length));
    const pool = new Map();
    for (const [node] of merchants) if (!members.has(node)) push(pool, bin(node), node);
    const rng = mulberry32(1380);
    const positives = [...members].filter(id => merchants.has(id)).sort();
    const usePos = positives.length > 1500 ? positives.filter(() => rng() < 1500 / positives.length) : positives;
    const perPos = Math.max(1, Math.min(20, Math.ceil(600 / Math.max(1, usePos.length)), 40));
    const negatives = [];
    for (const id of usePos) {
        let b = bin(id);
        while (b > 0 && !(pool.get(b) || []).length) b--;
        const from = pool.get(b) || [];
        for (let k = 0; k < Math.max(5, perPos) && from.length; k++) negatives.push(from[Math.floor(rng() * from.length)]);
    }
    const rejected = [...(this.rejected || [])].filter(id => merchants.has(id));
    const d = FEATURES.length;
    const raw = [];
    for (const id of usePos) raw.push({x: features(id).x, y: 1});
    for (const id of negatives) raw.push({x: features(id).x, y: 0});
    for (const id of rejected) raw.push({x: features(id).x, y: 0, rej: true});
    const mean = new Array(d).fill(0), sd = new Array(d).fill(0), negMean = new Array(d).fill(0);
    for (const r of raw) for (let j = 0; j < d; j++) mean[j] += r.x[j] / raw.length;
    for (const r of raw) for (let j = 0; j < d; j++) sd[j] += (r.x[j] - mean[j]) ** 2 / raw.length;
    for (let j = 0; j < d; j++) sd[j] = Math.sqrt(sd[j]) || 1;
    let nNeg = 0;
    for (const r of raw) if (!r.y) { nNeg++; for (let j = 0; j < d; j++) negMean[j] += r.x[j]; }
    for (let j = 0; j < d; j++) negMean[j] /= nNeg || 1;
    const scale = x => x.map((v, j) => (v - mean[j]) / sd[j]);

    let beta, learned = usePos.length >= 5 && nNeg > 0;
    if (learned) {
        const wPos = nNeg / usePos.length;
        beta = logistic(raw.map(r => ({x: scale(r.x), y: r.y, w: r.y ? wPos : r.rej ? 5 : 1})), d, 2);
    } else {
        beta = [1, 1, 1, 0.5, 0.25, 0];
    }

    const wantStatus = (opts.status || []).reduce((m, s) => m | (1 << STATUS_NAMES.indexOf(s)), 0);
    const from = +opts.from || 0, to = +opts.to || 9999;
    const scored = [];
    let eligible = 0;
    for (const [node, cargos] of merchants) {
        if (members.has(node) || (this.rejected && this.rejected.has(node))) continue;
        if (wantStatus && !cargos.some(c => C.status[c] & wantStatus)) continue;
        if ((from || to < 9999) && !cargos.some(c => { const y = L.year[C.lading[c]]; return y >= from && y <= to && y > 0; })) continue;
        eligible++;
        const f = features(node), z = scale(f.x);
        // At least one actual connection to the members.
        if (!(f.co.value > 0 || f.ma.value > 0 || f.x[3] >= 0.4 || f.x[0] >= 0.15)) continue;
        let score = beta[d];
        for (let j = 0; j < d; j++) score += beta[j] * z[j];
        scored.push({node, score, f});
    }
    scored.sort((a, b) => b.score - a.score || a.node.localeCompare(b.node));
    const top = scored.slice(0, opts.limit || 50);
    const hi = top.length ? top[0].score : 0, lo = top.length ? top[top.length - 1].score : 0;

    const rows = top.map(({node, score, f}) => {
        const s = this.summary(node), reasons = [];
        const add = (j, text) => {
            const pull = beta[j] * (f.x[j] - negMean[j]) / sd[j];
            if (pull > 0.05 && text) reasons.push({pull, text, key: FEATURES[j][0]});
        };
        const v = vec.get(node);
        const common = [...v].map(([i, w]) => [w * centroid[i], i]).filter(a => a[0] > 0)
            .sort((a, b) => b[0] - a[0]).slice(0, 3).map(a => M.concepts[a[1]].label);
        add(0, common.length ? "Other goods like the members': " + common.join(", ") : "");
        add(1, f.co.hit ? "Shares a lading with members in " + f.co.hit + " of " + f.lads.size + " ladings" : "");
        const used = [...f.masters].filter(m => masterMem.get(m) > 0)
            .sort((a, b) => masterMem.get(b) - masterMem.get(a)).slice(0, 2)
            .map(m => this.label(m) + " (" + masterMem.get(m) + " member" + (masterMem.get(m) > 1 ? "s" : "") + ")");
        add(2, used.length ? "Same master as members: " + used.join(", ") : "");
        add(3, f.x[3] > 0 ? "Surname resembles " + f.like : "");
        add(4, f.po.hit ? "Ships from home ports members also used" : "");
        reasons.sort((a, b) => b.pull - a.pull);
        s.reasons = reasons.map(r => r.text);
        s.strength = hi > lo ? (score - lo) / (hi - lo) : 1;
        s.signals = f.x;
        return s;
    });
    const weights = FEATURES.map(([key, label], j) => ({key, label, weight: beta[j]}));
    return {
        rows, weights, learned, eligible, positives: usePos.length, rejected: rejected.length,
        note: learned ? "" : "Fewer than five members: nothing to learn from yet, so the signals are weighted by hand.",
    };
};

// ---------------------------------------------------------------- same person?

Model.prototype.possibleSame = function (id, neighbours, window) {
    const me = this.summary(id), role = me.role;
    if (!this._loose) {
        this._loose = {merchant: new Map(), master: new Map()};
        for (const r of ["merchant", "master"]) for (const n of this.nodeCargos[r].keys()) {
            push(this._loose[r], looseKey(this.forenameOf(n), this.surnameOf(n)), n);
        }
    }
    const found = new Map();
    const key = looseKey(this.forenameOf(id), this.surnameOf(id));
    if (this.surnameOf(id)) for (const n of this._loose[role].get(key) || []) {
        if (n !== id) found.set(n, {why: "same name, allowing common spellings"});
    }
    if (role === "merchant") {
        for (const [pid, score] of neighbours || []) {
            const n = this.find("m" + pid);
            if (n === id || !this.nodeCargos.merchant.has(n)) continue;
            if (!found.has(n)) found.set(n, {why: "similar-sounding name", score});
        }
    }
    const out = [];
    for (const [n, info] of found) {
        const s = this.summary(n);
        let gap = null;
        if (me.yearMin && s.yearMin) gap = Math.max(0, s.yearMin - me.yearMax, me.yearMin - s.yearMax);
        if (gap !== null && gap > window) continue;
        out.push(Object.assign(s, info, {gap, member: !!(this.members && this.members.has(n))}));
    }
    out.sort((a, b) => (a.score === undefined ? 0 : 1) - (b.score === undefined ? 0 : 1)
        || (b.score || 0) - (a.score || 0) || (a.gap || 0) - (b.gap || 0) || b.cargos - a.cargos);
    return out.slice(0, 25);
};

// ---------------------------------------------------------------- networks

// view: {proj: "ms"|"mm"|"ss", scope: "co"|"members"|"all", links: "all"|"matching",
//        weight: "count"|"size", minWeight, maxNodes, from, to, types: [], dirs: [],
//        status: [], shipOnly, cap, isolates}
Model.prototype.network = function (view) {
    const L = this.L, C = this.C, M = this.meta;
    const proj = view.proj || "ms", scope = view.scope || "co";
    const members = this.members || new Set(), matched = this.matched || new Set();
    const cap = +view.cap || 0, from = +view.from || 0, to = +view.to || 0;
    const types = view.types && view.types.length ? new Set(view.types.map(t => M.types.indexOf(t))) : null;
    const dirs = view.dirs && view.dirs.length ? new Set(view.dirs.map(d => DIR_NAMES.indexOf(d))) : null;
    let statusMask = 0, statusNone = false;
    for (const s of view.status || []) {
        if (s === "none") statusNone = true; else statusMask |= 1 << STATUS_NAMES.indexOf(s);
    }
    const filterStatus = statusMask || statusNone;
    const shipUnit = M.lading_units.indexOf("ship");
    const info = {ladings: 0, cargos: 0, undated: 0, overCap: 0, overCapLargest: 0, overCapMember: 0,
                  noMerchant: 0, noMaster: 0, units: {}, types: {}, yearMin: 0, yearMax: 0};

    // ladings passing the filters, each as its merchants and their masters
    const rows = [];                       // {l, byMerchant: Map merchant -> Set masters}
    for (let l = 0; l < L.n; l++) {
        if (types && !types.has(L.type[l])) continue;
        if (dirs && !dirs.has(L.dir[l])) continue;
        const y = L.year[l];
        if ((from || to) && (!y || (from && y < from) || (to && y > to))) continue;
        if (view.shipOnly && L.lading_unit[l] !== shipUnit) continue;
        const all = new Set(), by = new Map();
        let used = 0, noMaster = 0, noMerchant = 0;
        const statusOf = new Map();
        for (let c = this.ladingStart[l]; c < this.ladingStart[l + 1]; c++) {
            const ms = this.occ.merchant[c];
            for (const m of ms) all.add(m);
            if (view.links === "matching" && !matched.has(c)) continue;
            if (filterStatus && !((C.status[c] & statusMask) || (statusNone && !C.status[c]))) continue;
            if (!ms.length) { noMerchant++; continue; }
            used++;
            const masters = this.occ.master[c];
            if (!masters.length) noMaster++;
            for (const m of ms) {
                let set = by.get(m);
                if (!set) by.set(m, set = new Set());
                for (const s of masters) set.add(s);
                statusOf.set(m, (statusOf.get(m) || 0) | C.status[c]);
            }
        }
        if (!by.size) continue;
        // the size limit is on the lading itself, before any other cargo filter
        if (cap && all.size > cap) {
            info.overCap++;
            info.overCapLargest = Math.max(info.overCapLargest, all.size);
            if ([...all].some(m => members.has(m))) info.overCapMember++;
            continue;
        }
        let hasMember = false;
        for (const m of by.keys()) if (members.has(m)) { hasMember = true; break; }
        if (scope !== "all" && !hasMember) continue;
        if (scope === "members") for (const m of [...by.keys()]) if (!members.has(m)) by.delete(m);
        rows.push({l, by, statusOf});
        info.ladings++; info.cargos += used; info.noMaster += noMaster; info.noMerchant += noMerchant;
        if (!y) info.undated++;
        else {
            if (!info.yearMin || y < info.yearMin) info.yearMin = y;
            if (y > info.yearMax) info.yearMax = y;
        }
        const u = M.lading_units[L.lading_unit[l]], t = M.types[L.type[l]];
        info.units[u] = (info.units[u] || 0) + 1;
        info.types[t] = (info.types[t] || 0) + 1;
    }

    const sizeW = view.weight === "size";
    const share = n => sizeW && n > 2 ? 1 / (n - 1) : 1;

    // for master-master: each merchant's masters, with the ladings of each
    let uses = null;
    if (proj === "ss") {
        uses = new Map();
        for (const {l, by} of rows) for (const [m, set] of by) {
            if (!set.size) continue;
            let mine = uses.get(m);
            if (!mine) uses.set(m, mine = new Map());
            for (const s of set) push(mine, s, l);
        }
    }

    // pass 1: every candidate node's total tie weight (to choose which to draw)
    const strength = new Map(), carried = new Set(), nodeLadings = new Map(), nodeStatus = new Map();
    const bump = (id, w) => strength.set(id, (strength.get(id) || 0) + w);
    const seen = (id, l) => {
        let s = nodeLadings.get(id);
        if (!s) nodeLadings.set(id, s = new Set());
        s.add(l);
    };
    for (const {l, by, statusOf} of rows) {
        const n = by.size, w = share(n);
        for (const [m, set] of by) {
            nodeStatus.set(m, (nodeStatus.get(m) || 0) | statusOf.get(m));
            if (proj !== "ss") seen(m, l);
            if (proj !== "mm") for (const s of set) {
                seen(s, l);
                if (members.has(m)) carried.add(s);
            }
            if (proj === "mm") bump(m, (n - 1) * w);
            if (proj === "ms") for (const s of set) { bump(m, w); bump(s, w); }
        }
    }
    if (proj === "ss") for (const mine of uses.values()) {
        const k = mine.size, w = share(k);
        for (const s of mine.keys()) bump(s, (k - 1) * w);
    }

    const maxNodes = Math.max(2, Math.min(2000, +view.maxNodes || 300));
    const order = (a, b) => (strength.get(b) - strength.get(a)) || (a < b ? -1 : a > b ? 1 : 0);
    const candidates = [...strength.keys()].filter(id => strength.get(id) > 0 || (view.isolates && members.has(id)));
    if (view.isolates) for (const id of members) {
        if (proj !== "ss" && nodeLadings.has(id) && !strength.has(id)) { strength.set(id, 0); candidates.push(id); }
    }
    const minW = +view.minWeight || 0;
    const chosen = new Set();
    // two-mode: fill alternately, so that merchants and masters both appear
    const alternate = list => {
        if (proj !== "ms") return list;
        const by = ["m", "s"].map(p => list.filter(id => id[0] === p)), out = [];
        for (let i = 0; i < Math.max(by[0].length, by[1].length); i++) {
            for (const l of by) if (i < l.length) out.push(l[i]);
        }
        return out;
    };

    if (scope !== "all" && members.size) {
        // Members come first, each with its strongest partner, so that a drawn member
        // has a line; then the members' other lines; then whoever is most tied to those.
        const ties = new Map();               // lines that involve a member
        const tie = (a, b, w) => {
            const key = a < b ? a + " " + b : b + " " + a;
            ties.set(key, (ties.get(key) || 0) + w);
        };
        if (proj === "ss") {
            for (const [m, mine] of uses) {
                if (!members.has(m) || mine.size < 2) continue;
                const list = [...mine.keys()], w = share(list.length);
                for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) tie(list[i], list[j], w);
            }
        } else {
            for (const {by} of rows) {
                const w = share(by.size);
                for (const [m, set] of by) {
                    if (!members.has(m)) continue;
                    if (proj === "ms") for (const s of set) tie(m, s, w);
                    else for (const o of by.keys()) if (o !== m && !(members.has(o) && o < m)) tie(m, o, w);
                }
            }
        }
        const lines = [...ties].filter(([, w]) => w >= minW - 1e-9).map(([k, w]) => {
            const [a, b] = k.split(" ");
            return {a, b, w, s: strength.get(a) + strength.get(b), k};
        }).sort((x, y) => y.w - x.w || y.s - x.s || (x.k < y.k ? -1 : 1));
        const room = proj === "ms" && scope === "co" ? Math.ceil(maxNodes * 0.75) : maxNodes;
        const take = (e, limit) => {
            const extra = (chosen.has(e.a) ? 0 : 1) + (chosen.has(e.b) ? 0 : 1);
            if (chosen.size + extra <= limit) { chosen.add(e.a); chosen.add(e.b); }
        };
        const best = new Map();               // each member's strongest line
        for (const e of lines) for (const id of [e.a, e.b]) if (members.has(id) && !best.has(id)) best.set(id, e);
        const ranked = [...best.keys()].sort((a, b) => best.get(b).w - best.get(a).w || order(a, b));
        for (const id of ranked) take(best.get(id), room);
        for (const e of lines) { if (chosen.size >= room) break; take(e, room); }
        if (view.isolates) for (const id of candidates) if (members.has(id) && chosen.size < maxNodes) chosen.add(id);
        // the rest: ranked by their ties to what is already chosen
        if (chosen.size < maxNodes) {
            const near = new Map(), add = (id, w) => { if (!chosen.has(id)) near.set(id, (near.get(id) || 0) + w); };
            if (proj === "ss") {
                for (const mine of uses.values()) {
                    const hit = [...mine.keys()].filter(s => chosen.has(s)).length;
                    if (hit) for (const s of mine.keys()) add(s, hit * share(mine.size));
                }
            } else {
                for (const {by} of rows) {
                    const w = share(by.size);
                    if (proj === "ms") {
                        for (const [m, set] of by) for (const s of set) {
                            if (chosen.has(m)) add(s, w);
                            if (chosen.has(s)) add(m, w);
                        }
                    } else {
                        let hit = 0;
                        for (const m of by.keys()) if (chosen.has(m)) hit++;
                        if (hit) for (const m of by.keys()) add(m, hit * w);
                    }
                }
            }
            const next = [...near.keys()].sort((a, b) => near.get(b) - near.get(a) || order(a, b));
            for (const id of alternate(next)) { if (chosen.size >= maxNodes) break; chosen.add(id); }
        }
    } else {
        // the whole network: the busiest names
        for (const id of alternate(candidates.slice().sort(order))) { if (chosen.size >= maxNodes) break; chosen.add(id); }
    }

    // pass 2: edges among the chosen nodes
    const edges = new Map();
    const edge = (a, b) => {
        const key = a + " " + b;
        let e = edges.get(key);
        if (!e) edges.set(key, e = {a, b, w: 0, n: 0, ev: []});
        return e;
    };
    if (proj === "ss") {
        for (const [m, mine] of uses) {
            const k = mine.size;
            if (k < 2) continue;
            const w = share(k);
            const list = [...mine.keys()].filter(s => chosen.has(s)).sort();
            for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
                const e = edge(list[i], list[j]);
                e.w += w; e.n++;
                e.ev.push({m, w, a: mine.get(list[i]), b: mine.get(list[j])});
            }
        }
    } else {
        for (const {l, by} of rows) {
            const w = share(by.size);
            if (proj === "ms") {
                for (const [m, set] of by) {
                    if (!chosen.has(m)) continue;
                    for (const s of set) if (chosen.has(s)) {
                        const e = edge(m, s);
                        e.w += w; e.n++; e.ev.push({l, w});
                    }
                }
            } else {
                const list = [...by.keys()].filter(m => chosen.has(m)).sort();
                for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
                    const e = edge(list[i], list[j]);
                    e.w += w; e.n++; e.ev.push({l, w});
                }
            }
        }
    }

    const kept = [...edges.values()].filter(e => e.w >= minW - 1e-9).sort((a, b) => b.w - a.w);
    const connected = new Set();
    for (const e of kept) { connected.add(e.a); connected.add(e.b); }
    const nodeIds = [...chosen].filter(id => connected.has(id) || (view.isolates && id[0] === "m" && members.has(id)));

    const nodes = nodeIds.map(id => {
        const lads = nodeLadings.get(id) || new Set();
        const years = new Set();
        for (const l of lads) if (L.year[l]) years.add(L.year[l]);
        const role = id[0] === "s" ? "master" : "merchant";
        return {
            id, label: this.label(id), role,
            member: role === "merchant" && members.has(id),
            carried: role === "master" && carried.has(id),
            status: nodeStatus.get(id) || 0,
            ladings: lads.size,
            years: [...years].sort((a, b) => a - b),
        };
    });

    this.lastEdges = new Map(kept.map(e => [e.a + " " + e.b, e]));
    const yearsOf = list => [...new Set(list.map(l => L.year[l]).filter(Boolean))].sort((a, b) => a - b);
    const out = kept.map(e => ({
        a: e.a, b: e.b, w: e.w, n: e.n,
        ev: proj === "ss"
            ? e.ev.map(x => ({w: x.w, a: yearsOf(x.a), b: yearsOf(x.b)}))
            : e.ev.map(x => [L.year[x.l], x.w]),
    }));
    info.candidateNodes = candidates.length;
    info.members = members.size;
    info.membersShown = nodes.filter(n => n.member).length;
    info.chosen = chosen.size;
    info.edgesBeforeMin = edges.size;
    return {proj, nodes, edges: out, info};
};

Model.prototype.ladingBrief = function (l) {
    const L = this.L, a = this.meta.accounts[L.account[l]];
    return {id: L.id[l], date: L.date[l], dateEnd: L.date_end[l], precision: this.meta.precisions[L.precision[l]],
            year: L.year[l], type: this.meta.types[L.type[l]], dir: DIR_NAMES[L.dir[l]],
            account: a.id, unit: this.meta.lading_units[L.lading_unit[l]], volume: a.volume};
};

Model.prototype.cargoBrief = function (c) {
    const C = this.C, M = this.meta, I = this.I, x = this.extra;
    const goods = [];
    for (let i = this.itemStart[c]; i < this.itemStart[c + 1]; i++) {
        const k = I.concept[i];
        goods.push({label: k >= 0 ? M.concepts[k].label : "(unidentified)", qty: I.qty[i], unit: M.units[I.unit[i]]});
    }
    return {
        id: this.cargoId(c), status: C.status[c], value: C.value[c], custom: C.custom[c],
        subsidy: C.subsidy[c], combined: C.combined[c], goods,
        merchants: this.occ.merchant[c].map(id => ({id, label: this.label(id), member: !!(this.members && this.members.has(id))})),
        masters: this.occ.master[c].map(id => ({id, label: this.label(id)})),
        matched: !!(this.matched && this.matched.has(c)),
        text: x ? x.text[c] : null,
    };
};

Model.prototype.lading = function (id) {
    const l = this.ladingIndex.get(id);
    const out = this.ladingBrief(l);
    out.cargos = [];
    for (let c = this.ladingStart[l]; c < this.ladingStart[l + 1]; c++) out.cargos.push(this.cargoBrief(c));
    return out;
};

// the ladings behind one edge of the last network built
Model.prototype.edgeDetail = function (a, b, proj, from, to) {
    const e = this.lastEdges && (this.lastEdges.get(a + " " + b) || this.lastEdges.get(b + " " + a));
    if (!e) return null;
    const L = this.L;
    const inWindow = l => !from || (L.year[l] >= from && L.year[l] <= to);
    const entry = (l, ids) => {
        const row = this.ladingBrief(l);
        row.cargos = [];
        for (let c = this.ladingStart[l]; c < this.ladingStart[l + 1]; c++) {
            if (this.occ.merchant[c].some(m => ids.has(m))) row.cargos.push(this.cargoId(c));
        }
        return row;
    };
    const out = {a: this.summary(e.a), b: this.summary(e.b), w: e.w, n: e.n, ladings: [], via: []};
    if (proj === "ss") {
        for (const x of e.ev) {
            if (from && !(x.a.some(inWindow) && x.b.some(inWindow))) continue;
            out.via.push({
                id: x.m, label: this.label(x.m), member: !!(this.members && this.members.has(x.m)),
                a: x.a.filter(inWindow).map(l => entry(l, new Set([x.m]))),
                b: x.b.filter(inWindow).map(l => entry(l, new Set([x.m]))),
            });
        }
        out.via.sort((p, q) => (q.a.length + q.b.length) - (p.a.length + p.b.length));
    } else {
        const ids = new Set([e.a, e.b].filter(x => x[0] === "m"));
        for (const x of e.ev) if (inWindow(x.l)) out.ladings.push(entry(x.l, ids));
        out.ladings.sort((p, q) => p.date - q.date || p.id.localeCompare(q.id));
    }
    return out;
};

Model.prototype.person = function (id) {
    const s = this.summary(id), M = this.meta, N = this.N, C = this.C, L = this.L;
    const goods = new Map(), partners = new Map(), places = new Map();
    const cargos = this.cargosOf(id).map(c => {
        for (const i of N.concepts[c]) goods.set(i, (goods.get(i) || 0) + 1);
        const others = s.role === "merchant" ? this.occ.master[c] : this.occ.merchant[c];
        for (const o of others) partners.set(o, (partners.get(o) || 0) + 1);
        if (this.extra && this.extra.merchant_place[c] && s.role === "merchant") {
            const p = this.extra.merchant_place[c];
            places.set(p, (places.get(p) || 0) + 1);
        }
        return {id: this.cargoId(c), lading: L.id[C.lading[c]], date: L.date[C.lading[c]],
                type: M.types[L.type[C.lading[c]]], dir: DIR_NAMES[L.dir[C.lading[c]]],
                matched: !!(this.matched && this.matched.has(c)),
                goods: N.concepts[c].map(i => M.concepts[i].label)};
    }).sort((a, b) => a.date - b.date || a.id.localeCompare(b.id));
    const top = (map, n, label) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [label(k), v, k]);
    return Object.assign(s, {
        member: !!(this.members && this.members.has(id)),
        accepted: !!(this.accepted && this.accepted.has(id)),
        rejected: !!(this.rejected && this.rejected.has(id)),
        parts: this.parts(id).map(p => ({id: p, label: this.baseName(p)})),
        goods: top(goods, 12, i => M.concepts[i].label),
        partners: top(partners, 10, o => this.label(o)),
        places: top(places, 5, p => p),
        ref: this.refOf(id),
        cargoList: cargos,
    });
};

Model.prototype.search = function (text, role, limit) {
    const q = fold(text);
    if (q.length < 2) return [];
    const words = q.split(" ");
    const hits = [];
    for (const [id, cargos] of this.nodeCargos[role || "merchant"]) {
        const v = fold(this.label(id));
        if (words.every(w => v.includes(w))) hits.push([id, cargos.length]);
    }
    hits.sort((a, b) => b[1] - a[1]);
    return hits.slice(0, limit || 30).map(h => this.summary(h[0]));
};

// ---------------------------------------------------------------- measures

function measures(n, edges) {
    // edges: [[i, j, w]]
    const adj = Array.from({length: n}, () => []);
    for (const [i, j, w] of edges) { adj[i].push([j, w]); adj[j].push([i, w]); }
    const degree = adj.map(a => a.length);
    const weighted = adj.map(a => a.reduce((s, x) => s + x[1], 0));

    const component = new Array(n).fill(-1);
    let nComp = 0;
    const sizes = [];
    for (let s = 0; s < n; s++) {
        if (component[s] >= 0) continue;
        const stack = [s];
        component[s] = nComp;
        let size = 0;
        while (stack.length) {
            const v = stack.pop();
            size++;
            for (const [w] of adj[v]) if (component[w] < 0) { component[w] = nComp; stack.push(w); }
        }
        sizes.push(size);
        nComp++;
    }
    // number components by size, largest first
    const rank = sizes.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    const renum = new Array(nComp);
    rank.forEach(([, i], r) => { renum[i] = r; });
    for (let v = 0; v < n; v++) component[v] = renum[component[v]];

    // betweenness (Brandes), ties counted as steps regardless of weight, normalised
    const between = new Float64Array(n);
    const dist = new Int32Array(n), sigma = new Float64Array(n), delta = new Float64Array(n);
    const queue = new Int32Array(n);
    for (let s = 0; s < n; s++) {
        dist.fill(-1); sigma.fill(0); delta.fill(0);
        dist[s] = 0; sigma[s] = 1;
        let head = 0, tail = 0;
        queue[tail++] = s;
        while (head < tail) {
            const v = queue[head++];
            for (const [w] of adj[v]) {
                if (dist[w] < 0) { dist[w] = dist[v] + 1; queue[tail++] = w; }
                if (dist[w] === dist[v] + 1) sigma[w] += sigma[v];
            }
        }
        for (let k = tail - 1; k >= 0; k--) {
            const w = queue[k];
            for (const [v] of adj[w]) {
                if (dist[v] === dist[w] - 1) delta[v] += sigma[v] / sigma[w] * (1 + delta[w]);
            }
            if (w !== s) between[w] += delta[w];
        }
    }
    const norm = n > 2 ? 1 / ((n - 1) * (n - 2)) : 0;
    const betweenness = Array.from(between, b => b * norm);

    return {degree, weighted, component, nComponents: nComp, betweenness,
            community: louvain(n, adj)};
}

function louvain(n, adj) {
    let membership = Array.from({length: n}, (_, i) => i);
    let graph = adj.map(a => new Map(a));
    let self = new Array(n).fill(0);
    let m2 = 0;
    for (const a of adj) for (const [, w] of a) m2 += w;
    if (!m2) return membership;
    for (let level = 0; level < 10; level++) {
        const size = graph.length;
        const k = graph.map((g, i) => { let s = 2 * self[i]; for (const w of g.values()) s += w; return s; });
        const com = Array.from({length: size}, (_, i) => i);
        const tot = k.slice();
        let moved = false, again = true, rounds = 0;
        while (again && rounds++ < 30) {
            again = false;
            for (let v = 0; v < size; v++) {
                const links = new Map();
                for (const [w, x] of graph[v]) links.set(com[w], (links.get(com[w]) || 0) + x);
                const old = com[v];
                tot[old] -= k[v];
                let best = old, gain = (links.get(old) || 0) - tot[old] * k[v] / m2;
                for (const [c, x] of links) {
                    const g = x - tot[c] * k[v] / m2;
                    if (g > gain + 1e-12) { gain = g; best = c; }
                }
                tot[best] += k[v];
                if (best !== old) { com[v] = best; moved = again = true; }
            }
        }
        if (!moved) break;
        const ids = new Map();
        for (const c of com) if (!ids.has(c)) ids.set(c, ids.size);
        membership = membership.map(c => ids.get(com[c]));
        const next = Array.from({length: ids.size}, () => new Map());
        const nextSelf = new Array(ids.size).fill(0);
        for (let v = 0; v < size; v++) {
            const a = ids.get(com[v]);
            nextSelf[a] += self[v];
            for (const [w, x] of graph[v]) {
                const b = ids.get(com[w]);
                if (a === b) nextSelf[a] += x / 2;
                else next[a].set(b, (next[a].get(b) || 0) + x);
            }
        }
        graph = next; self = nextSelf;
        if (graph.length === size) break;
    }
    // number by size, largest first
    const count = new Map();
    for (const c of membership) count.set(c, (count.get(c) || 0) + 1);
    const order = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const renum = new Map(order.map(([c], i) => [c, i]));
    return membership.map(c => renum.get(c));
}

global.NetCore = {Model, measures, fold, looseKey, STATUS_NAMES, DIR_NAMES};
if (typeof module !== "undefined") module.exports = global.NetCore;
})(typeof self !== "undefined" ? self : globalThis);
