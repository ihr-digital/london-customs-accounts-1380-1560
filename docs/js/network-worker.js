// network-worker.js: holds the data and does the computing for network.html, off the
// page's own thread. Messages in: {id, cmd, args}. Out: {id, result} | {id, error}, and
// {progress} while loading.

"use strict";
importScripts(new URLSearchParams(self.location.search).get("core") || "network-core.js");

const DATA = "../data/";
const SHARDS = 256;             // must match process/build_person_files.py
let model = null;
let extraLoading = null, qualLoading = null;
const shards = new Map();

const say = text => self.postMessage({progress: text});

async function gunzipResponse(url) {
    const resp = await fetch(url, {cache: "no-cache"});
    if (!resp.ok) throw new Error(`${url.replace(DATA, "data/")}: ${resp.status}`);
    const buf = await resp.arrayBuffer();
    const head = new Uint8Array(buf, 0, 2);
    // Pages serves .gz as it is; a server that also sets Content-Encoding has already unpacked it
    if (head[0] !== 0x1f || head[1] !== 0x8b) return new Response(buf);
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip")));
}

const getJson = async url => (await gunzipResponse(url)).json();

// A streaming CSV reader: calls row(fields) for each record, header included.
async function readCsv(url, row) {
    const resp = await gunzipResponse(url);
    const reader = resp.body.pipeThrough(new TextDecoderStream()).getReader();
    let field = "", fields = [], quoted = false, pendingQuote = false;
    for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        let start = 0;
        for (let i = 0; i < value.length; i++) {
            const ch = value[i];
            if (pendingQuote) {
                pendingQuote = false;
                if (ch === '"') { field += '"'; start = i + 1; continue; }
                quoted = false;
                start = i;
            }
            if (quoted) {
                if (ch === '"') { field += value.slice(start, i); pendingQuote = true; start = i + 1; }
                continue;
            }
            if (ch === '"') { field += value.slice(start, i); quoted = true; start = i + 1; }
            else if (ch === ",") { fields.push(field + value.slice(start, i)); field = ""; start = i + 1; }
            else if (ch === "\n") {
                let last = field + value.slice(start, i);
                if (last.endsWith("\r")) last = last.slice(0, -1);
                fields.push(last);
                row(fields);
                fields = []; field = ""; start = i + 1;
            }
        }
        if (!pendingQuote) field += value.slice(start);
    }
    if (field || fields.length) { fields.push(field); row(fields); }
}

function loadExtra() {
    if (model.extra) return Promise.resolve(true);
    if (!extraLoading) extraLoading = (async () => {
        say("Loading the cargo texts (about 9 MB, once)");
        const n = model.C.n;
        const cols = ["merchant_place", "merchant_names", "master_names", "ship_names", "text"];
        const extra = Object.fromEntries(cols.map(c => [c, new Array(n)]));
        let header = null, at = {}, c = 0;
        const index = new Map();
        for (let i = 0; i < n; i++) index.set(model.cargoId(i), i);
        await readCsv(DATA + "tables/cargos.csv.gz", f => {
            if (!header) { header = f; header.forEach((h, i) => { at[h] = i; }); return; }
            const i = index.get(f[at.cargo_id]);
            if (i === undefined) return;
            for (const k of cols) extra[k][i] = f[at[k]];
            c++;
        });
        if (c < n * 0.99) throw new Error("The cargo table does not match the analysis files (different builds).");
        model.extra = extra;
        say("");
        return true;
    })().catch(err => { extraLoading = null; say(""); throw err; });
    return extraLoading;
}

function loadQuals() {
    if (model.qualRows) return Promise.resolve(true);
    if (!qualLoading) qualLoading = (async () => {
        say("Loading the qualifiers (about 6 MB, once)");
        const rows = [];
        let header = null, at = {};
        const index = new Map();
        for (let i = 0; i < model.C.n; i++) index.set(model.cargoId(i), i);
        await readCsv(DATA + "tables/items.csv.gz", f => {
            if (!header) { header = f; header.forEach((h, i) => { at[h] = i; }); return; }
            const q = f[at.qualifiers];
            if (!q) return;
            const cargo = index.get(f[at.cargo_id]);
            if (cargo === undefined) return;
            rows.push({cargo, concept: f[at.concept_key], groups: f[at.groups].split(";"),
                       quals: q.split(";").map(NetCore.fold)});
        });
        model.qualRows = rows;
        say("");
        return true;
    })().catch(err => { qualLoading = null; say(""); throw err; });
    return qualLoading;
}

async function neighbours(id) {
    const out = [];
    for (const part of model.parts(id)) {
        if (part[0] !== "m" || part[1] === "x") continue;
        const pid = +part.slice(1);
        const name = String(pid % SHARDS).padStart(3, "0");
        if (!shards.has(name)) {
            shards.set(name, getJson(`${DATA}person_neighbours/${name}.json.gz`).catch(() => {
                shards.delete(name);
                return null;
            }));
        }
        const shard = await shards.get(name);
        if (shard === null) return null;
        for (const [other, score] of shard[String(pid)] || []) out.push([+other, score]);
    }
    return out;
}

function conceptList() {
    return model.meta.concepts.map((c, i) => [c.key, c.label, model.conceptCargos[i]])
        .sort((a, b) => b[2] - a[2]);
}

const CSV_COLS = ["cargo_id", "cargo_uri", "lading_id", "date", "date_precision", "account", "customs_type",
    "direction", "lading_unit", "member_name_groups", "all_merchants", "masters", "matches_rules",
    "stated_status", "goods", "quantities", "value_pence", "custom_pence", "subsidy_pence",
    "custom_subsidy_pence", "merchant_place", "ship_names", "text"];

function cargoRows(which) {
    const want = new Set();
    for (const id of model.members || []) for (const c of model.cargosOf(id)) {
        if (which !== "matching" || model.matched.has(c)) want.add(c);
    }
    const rows = [];
    for (const c of [...want].sort((a, b) => a - b)) {
        const b = model.cargoBrief(c), l = model.ladingBrief(model.C.lading[c]);
        const d = l.date ? String(l.date).replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3") : "";
        const x = model.extra;
        rows.push([
            b.id, "https://w3id.org/mlca/" + b.id, l.id, d, l.precision, l.account, l.type, l.dir, l.unit,
            b.merchants.filter(m => m.member).map(m => m.label).join("; "),
            b.merchants.map(m => m.label).join("; "),
            b.masters.map(m => m.label).join("; "),
            b.matched ? "yes" : "no",
            NetCore.STATUS_NAMES.filter((_, i) => b.status & (1 << i)).join("; "),
            b.goods.map(g => g.label).join("; "),
            // one entry per goods row, in the same order; units are never added together
            b.goods.map(g => g.qty == null ? "?" : (g.qty + (g.unit ? " " + g.unit.replace(/^~/, "") : " [no unit]"))).join("; "),
            b.value ?? "", b.custom ?? "", b.subsidy ?? "", b.combined ?? "",
            x ? x.merchant_place[c] : "", x ? x.ship_names[c] : "", x ? x.text[c] : "",
        ]);
    }
    return {columns: CSV_COLS, rows, haveText: !!model.extra};
}

const handlers = {
    async init() {
        say("Loading the analysis files");
        const names = ["meta", "ladings", "cargos", "items", "network", "persons"];
        let done = 0;
        const files = {};
        await Promise.all(names.map(async n => {
            files[n] = await getJson(`${DATA}analysis/${n}.json.gz`);
            say(`Loading the analysis files (${++done} of ${names.length})`);
        }));
        say("Preparing");
        model = new NetCore.Model(files);
        const M = model.meta;
        let ports = 0, status = 0;
        for (let c = 0; c < model.C.n; c++) {
            if (model.N.ports[c].length) ports++;
            if (model.C.status[c]) status++;
        }
        const portCount = new Array(M.ports.length).fill(0);
        for (const list of model.N.ports) for (const p of list) portCount[p]++;
        say("");
        return {
            stamp: M.stamp, dataVersion: M.data_version, types: M.types, units: M.lading_units,
            groups: M.groups, accounts: M.accounts, concepts: conceptList(),
            ports: M.ports.map((p, i) => [p.name, portCount[i]]).sort((a, b) => b[1] - a[1]),
            nCargos: model.C.n, nLadings: model.L.n,
            coverage: {port: ports / model.C.n, status: status / model.C.n},
        };
    },
    async cluster({rules, decisions}) {
        const need = model.needs(rules);
        if (need.extra) await loadExtra();
        if (need.quals) await loadQuals();
        return model.setCluster(rules, decisions);
    },
    memberRecord: () => model.memberRecord(),
    suggest: ({opts}) => model.suggest(opts),
    network: ({view}) => model.network(view),
    measures: ({n, edges}) => NetCore.measures(n, edges),
    edge: ({a, b, proj, from, to}) => model.edgeDetail(a, b, proj, from, to),
    async person({id}) {
        const p = model.person(model.find(id));
        return p;
    },
    async same({id, window}) {
        const nb = id[0] === "m" ? await neighbours(id) : [];
        return {rows: model.possibleSame(id, nb || [], window), neighbourData: nb !== null};
    },
    refs: ({ids}) => ids.map(id => model.refOf(id)),
    // people carried over from the Table: [{pid, label}] -> saved references to merchants
    peopleRefs({people, name}) {
        const out = {refs: [], notMerchants: [], renumbered: []};
        for (const p of people) {
            const id = model.find("m" + p.pid);
            const known = model.names.get(+p.pid);
            const was = NetCore.fold(name.find(x => x.pid === p.pid).name);
            if (known && was && NetCore.fold((known[0] + " " + known[1]).trim()) !== was) out.renumbered.push(p.label);
            else if (model.cargosOf(id).length) out.refs.push(model.refOf(id));
            else out.notMerchants.push(p.label);
        }
        return out;
    },
    // the members as name-group ids, for the Table
    memberPeople() {
        const out = [];
        let separated = 0;
        for (const id of model.members || []) {
            if (id[1] === "x") separated++;
            for (const part of model.parts(id)) {
                const from = part[1] === "x" ? model.splitInfo.get(part).from : part;
                out.push({pid: from.slice(1), label: model.baseName(from)});
            }
        }
        return {people: out, separated};
    },
    async lading({id}) {
        let note = "";
        try { await loadExtra(); } catch (e) { note = e.message; }
        return Object.assign(model.lading(id), {note});
    },
    search: ({text, role}) => model.search(text, role),
    async cargoRows({which}) {
        let note = "";
        try { await loadExtra(); } catch (e) { note = e.message; }
        return Object.assign(cargoRows(which), {note});
    },
};

// one request at a time, in order: a later "network" must see the earlier "cluster"
let queue = Promise.resolve();
self.onmessage = ev => {
    const {id, cmd, args} = ev.data;
    queue = queue.then(async () => {
        try {
            self.postMessage({id, result: await handlers[cmd](args || {})});
        } catch (e) {
            say("");
            self.postMessage({id, error: e && e.message || String(e)});
        }
    });
};
