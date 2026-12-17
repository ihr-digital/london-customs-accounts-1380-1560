// network-app.js: the controls of network.html. The data and the computing are in
// network-worker.js; this file holds the state, which is also what is saved and put in
// the address.

(function () {
"use strict";

const $ = id => document.getElementById(id);
const STATUS_NAMES = ["denizen", "alien", "hanse", "spanish"];
const STATUS_LABEL = {denizen: "denizen", alien: "alien", hanse: "Hanse", spanish: "Spanish"};
const PROJ_TEXT = {ms: "merchants and shipmasters", mm: "merchants who shared a lading", ss: "shipmasters who shared a merchant"};

const FIELDS = [
    ["concept", "Commodity"], ["group", "Commodity group"], ["status", "Stated status"],
    ["surname", "Merchant surname"], ["forename", "Merchant forename"], ["place", "Merchant’s stated place"],
    ["master", "Shipmaster’s name"], ["port", "Ship’s home port"], ["years", "Years"],
    ["type", "Customs type"], ["account", "Account book"], ["direction", "Direction"],
];

const blankState = () => ({
    name: "", notes: "",
    rules: {scope: "cargo", match: "all", minCargos: 1, groups: [{match: "all", conditions: [{field: "concept", values: []}]}], exclude: []},
    decisions: {accepted: [], rejected: [], merges: [], splits: []},
    view: {proj: "ms", scope: "co", links: "all", weight: "count", from: "", to: "", types: [], dirs: [], status: [],
           shipOnly: false, cap: 50, minWeight: 1, maxNodes: 300, isolates: false},
    look: {size: "weighted", colour: "role", charge: 90, distance: 50},
    time: {mode: "all", year: 1420},
});

const EXAMPLE = () => Object.assign(blankState(), {
    name: "Cordovan importers",
    notes: "Worked example. One rule: the cargo contains the commodity “cordwain” (cordovan leather). " +
        "The analysis it reproduces is by María Grove-Gordillo.",
    rules: {scope: "cargo", match: "all", minCargos: 1,
            groups: [{match: "all", conditions: [{field: "concept", values: ["cordwain"]}]}], exclude: []},
});

let state = blankState();
let info = null;                 // what the worker told us about the data
let cluster = null;              // the last cluster result
let net = null;                  // the last network
let graph = null;
let selection = null;            // {kind: "node", id} | {kind: "edge", a, b}
let concepts = new Map();        // key -> [label, cargos]
let conceptByText = new Map();
let playing = null;
let recording = false;

// ---------------------------------------------------------------- worker

// the deploy adds ?v=<hash> to these two references; carry both into the worker
const scriptRef = id => document.getElementById(id).getAttribute("href");
const worker = new Worker(scriptRef("workerSrc") + (scriptRef("workerSrc").includes("?") ? "&" : "?") +
    "core=" + encodeURIComponent(scriptRef("coreSrc").replace(/^js\//, "")));
const waiting = new Map();
let seq = 0, busy = 0;

worker.onmessage = ev => {
    if (ev.data.progress !== undefined) { setStatus(ev.data.progress, !!ev.data.progress); return; }
    const w = waiting.get(ev.data.id);
    waiting.delete(ev.data.id);
    if (!w) return;
    if (ev.data.error) w.reject(new Error(ev.data.error)); else w.resolve(ev.data.result);
};
worker.onerror = e => fail(new Error(e.message || "the background worker failed"));

function ask(cmd, args) {
    return new Promise((resolve, reject) => {
        waiting.set(++seq, {resolve, reject});
        worker.postMessage({id: seq, cmd, args});
    });
}

let fading = null;

function setStatus(text, working) {
    const el = $("status");
    clearTimeout(fading);
    if (text && !working) fading = setTimeout(() => { if (!el.classList.contains("error")) el.hidden = true; }, 7000);
    el.textContent = text || "";
    el.classList.toggle("working", !!working);
    el.classList.remove("error");
    el.hidden = !text;
}

function fail(err) {
    console.error(err);
    setStatus("Problem: " + err.message, false);
    $("status").classList.add("error");
}

function work(on) {
    busy += on ? 1 : -1;
    document.body.dataset.busy = busy > 0 ? "1" : "0";
}

async function task(fn) {
    work(true);
    try { return await fn(); }
    catch (e) { fail(e); }
    finally { work(false); }
}

// ---------------------------------------------------------------- DOM helpers

function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
        else if (k === "class") node.className = v;
        else if (v === true) node.setAttribute(k, "");
        else if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v);
    }
    for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) {
        node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
}

const fmtDate = d => d ? String(d).replace(/(\d{4})(\d\d)(\d\d)/, (_, y, m, day) =>
    `${+day} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`) : "undated";
const yearsText = s => !s.yearMin ? "undated" : s.yearMin === s.yearMax ? String(s.yearMin) : `${s.yearMin}–${s.yearMax}`;
const statusText = mask => STATUS_NAMES.filter((_, i) => mask & (1 << i)).map(s => STATUS_LABEL[s]).join(", ");
const plural = (n, word) => `${n.toLocaleString("en-GB")} ${word}${n === 1 ? "" : "s"}`;
const money = p => {
    if (p === null || p === undefined) return null;
    const L = Math.floor(p / 240), s = Math.floor((p % 240) / 12), d = p % 12;
    return [L ? "£" + L : "", s ? s + "s" : "", d ? d + "d" : ""].filter(Boolean).join(" ") || "0d";
};
const entityLink = (id, text) => el("a", {href: "entity.html#" + id, target: "_blank", rel: "noopener"}, text || id);
const nameButton = (id, label) => el("button", {type: "button", class: "nw-link", onclick: () => showNode(id)}, label);

// ---------------------------------------------------------------- state in the address

const b64 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)));

let urlComplete = true;
function writeUrl() {
    const {name, rules, decisions, view, look, time} = state;
    let body = {name, rules, decisions, view, look, time};
    let hash = b64(JSON.stringify(body));
    urlComplete = hash.length < 12000;
    if (!urlComplete) {
        hash = b64(JSON.stringify({name, rules, view, look, time}));
        // the decisions stay with this tab, so a reload or "back" does not lose them
        try { sessionStorage.setItem("nw-full", JSON.stringify({hash, body})); } catch (e) { /* full */ }
    }
    history.replaceState(null, "", location.pathname + location.search + "#v=" + hash);
}

function adopt(saved) {
    const base = blankState();
    state = {
        name: String(saved.name || ""),
        notes: String(saved.notes || ""),
        rules: Object.assign(base.rules, saved.rules || {}),
        decisions: Object.assign(base.decisions, saved.decisions || {}),
        view: Object.assign(base.view, saved.view || {}),
        look: Object.assign(base.look, saved.look || {}),
        time: Object.assign(base.time, saved.time || {}),
    };
    if (!state.rules.groups.length) state.rules.groups = [{match: "all", conditions: []}];
}

// ---------------------------------------------------------------- rule editor

function chips(values, label, onRemove) {
    return values.map((v, i) => el("span", {class: "nw-chip"}, label(v),
        el("button", {type: "button", title: "Remove", "aria-label": "Remove " + label(v), onclick: () => onRemove(i)}, "×")));
}

function checks(cond, options) {
    return options.map(([value, label]) => el("label", {},
        el("input", {type: "checkbox", value, checked: cond.values.includes(value), onchange: e => {
            cond.values = e.target.checked ? [...cond.values, value] : cond.values.filter(v => v !== value);
        }}), " " + label));
}

function adder(cond, list, placeholder, resolve, label) {
    const input = el("input", {type: "text", class: "form-control form-control-sm", list, placeholder, "aria-label": placeholder});
    const add = () => {
        const v = resolve(input.value.trim());
        if (v !== null && !cond.values.includes(v)) { cond.values.push(v); renderRules(); }
        else if (input.value.trim() && v === null) input.classList.add("is-invalid");
    };
    input.addEventListener("change", add);
    input.addEventListener("input", () => input.classList.remove("is-invalid"));
    input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    return [el("div", {class: "nw-chips"}, chips(cond.values, label, i => { cond.values.splice(i, 1); renderRules(); })), input];
}

function textField(cond, key, placeholder, list) {
    return el("input", {type: "text", class: "form-control form-control-sm", value: cond[key] || "", placeholder, list,
        "aria-label": placeholder, oninput: e => { cond[key] = e.target.value; },
        onkeydown: e => { if (e.key === "Enter") apply(); }});
}

function valueEditor(cond) {
    cond.values = cond.values || [];
    const coverage = (share, what) => el("div", {class: "nw-note"}, `${what} is known for ${Math.round(share * 100)}% of cargos; the rest can never match.`);
    switch (cond.field) {
        case "concept":
            return [adder(cond, "dlConcepts", "Type a commodity, e.g. cordwain",
                    v => concepts.has(v) ? v : conceptByText.get(v.toLowerCase()) ?? null,
                    k => concepts.has(k) ? concepts.get(k)[0] : k),
                textField(cond, "qualifier", "Qualifier (optional), e.g. white"),
                cond.values.length > 1 ? el("div", {class: "nw-note"}, "Any one of these.") : null];
        case "group":
            return [adder(cond, "dlGroups", "Choose a commodity group",
                    v => info.groups.find(g => g.toLowerCase() === v.toLowerCase()) ?? null, g => g),
                textField(cond, "qualifier", "Qualifier (optional)")];
        case "status":
            return [el("div", {class: "nw-row"}, checks(cond, [["alien", "alien"], ["hanse", "Hanse (Hans’)"], ["spanish", "Spanish (Hisp’)"], ["denizen", "denizen"], ["none", "not stated"]])),
                coverage(info.coverage.status, "A status")];
        case "type":
            return el("div", {class: "nw-row"}, checks(cond, info.types.map(t => [t, t])));
        case "direction":
            return el("div", {class: "nw-row"}, checks(cond, [["import", "import"], ["export", "export"], ["unknown", "not known"]]));
        case "years":
            return el("div", {class: "nw-row"},
                el("input", {type: "number", class: "nw-num", value: cond.from || "", placeholder: "from", "aria-label": "from year", oninput: e => { cond.from = e.target.value; }}),
                "to",
                el("input", {type: "number", class: "nw-num", value: cond.to || "", placeholder: "to", "aria-label": "to year", oninput: e => { cond.to = e.target.value; }}));
        case "port":
            return [adder(cond, "dlPorts", "Type a port",
                    v => (info.ports.find(p => p[0].toLowerCase() === v.toLowerCase()) || [null])[0], p => p),
                coverage(info.coverage.port, "A home port")];
        case "account":
            return textField(cond, "text", "e.g. III-5, IV-7 or III-5-A", "dlAccounts");
        default: {
            cond.op = cond.op || "contains";
            const op = el("select", {class: "form-select form-select-sm", "aria-label": "how to match",
                onchange: e => { cond.op = e.target.value; }},
                [["contains", "contains"], ["is", "is exactly"], ["starts", "starts with"], ["ends", "ends with"]]
                    .map(([v, t]) => el("option", {value: v, selected: cond.op === v}, t)));
            return [op, textField(cond, "text", cond.field === "place" ? "e.g. Colonia, Colonie" : "e.g. cordwayn (commas = either)"),
                cond.field === "place" ? el("div", {class: "nw-note"}, "A place is stated for under 1% of cargos, as written (Latin forms).") : null,
                cond.field === "master" ? el("div", {class: "nw-note"}, "As written in the account, often in a Latin case (Johannis …).") : null];
        }
    }
}

function conditionRow(cond, remove, allowNot) {
    return el("div", {class: "nw-cond"},
        el("div", {class: "nw-cond-head"},
            el("select", {class: "form-select form-select-sm", "aria-label": "condition type", onchange: e => {
                for (const k of Object.keys(cond)) if (k !== "not") delete cond[k];
                cond.field = e.target.value; cond.values = [];
                renderRules();
            }}, FIELDS.map(([v, t]) => el("option", {value: v, selected: cond.field === v}, t))),
            allowNot ? el("select", {class: "form-select form-select-sm nw-not", "aria-label": "is or is not",
                onchange: e => { cond.not = e.target.value === "not"; }},
                el("option", {value: "is", selected: !cond.not}, "is"),
                el("option", {value: "not", selected: !!cond.not}, "is not")) : null,
            el("button", {type: "button", class: "btn-close", "aria-label": "Remove condition", onclick: remove})),
        valueEditor(cond));
}

const allAny = (value, onchange, what) => el("select", {class: "form-select form-select-sm nw-inline", "aria-label": what,
    onchange: e => onchange(e.target.value)},
    el("option", {value: "all", selected: value === "all"}, "all"),
    el("option", {value: "any", selected: value === "any"}, "any"));

function renderRules() {
    const r = state.rules, box = $("rules");
    box.replaceChildren();
    r.exclude = r.exclude || [];
    box.append(el("label", {class: "nw-label"}, "The conditions must be met by",
        el("select", {class: "form-select form-select-sm", id: "rScope", onchange: e => { r.scope = e.target.value; }},
            el("option", {value: "cargo", selected: r.scope !== "merchant"}, "one and the same cargo"),
            el("option", {value: "merchant", selected: r.scope === "merchant"}, "the same merchant, across their cargos"))));
    if (r.groups.length > 1) box.append(el("div", {class: "nw-row"}, "Match", allAny(r.match, v => { r.match = v; }, "all or any group"), "of these groups"));
    r.groups.forEach((g, gi) => {
        box.append(el("fieldset", {class: "nw-group"},
            el("div", {class: "nw-row"}, "Match", allAny(g.match, v => { g.match = v; }, "all or any condition"), "of:",
                r.groups.length > 1 ? el("button", {type: "button", class: "nw-link ms-auto", onclick: () => { r.groups.splice(gi, 1); renderRules(); }}, "remove group") : null),
            g.conditions.map((c, ci) => conditionRow(c, () => { g.conditions.splice(ci, 1); renderRules(); }, true)),
            el("button", {type: "button", class: "nw-link", onclick: () => { g.conditions.push({field: "concept", values: []}); renderRules(); }}, "+ condition")));
    });
    box.append(el("button", {type: "button", class: "nw-link", onclick: () => {
        r.groups.push({match: "all", conditions: [{field: "concept", values: []}]}); renderRules();
    }}, "+ another group of conditions"));
    box.append(el("fieldset", {class: "nw-group"},
        el("div", {class: "nw-row"}, "Leave out any merchant with a cargo where:"),
        r.exclude.map((c, i) => conditionRow(c, () => { r.exclude.splice(i, 1); renderRules(); }, false)),
        el("button", {type: "button", class: "nw-link", onclick: () => { r.exclude.push({field: "status", values: []}); renderRules(); }}, "+ exclusion")));
    box.append(el("label", {class: "nw-row"}, "At least",
        el("input", {type: "number", class: "nw-num", min: 1, value: r.minCargos || 1, id: "rMin", oninput: e => { r.minCargos = +e.target.value || 1; }}),
        "matching cargo(s) per merchant"));
}

// ---------------------------------------------------------------- cluster

async function runCluster() {
    cluster = await ask("cluster", {rules: state.rules, decisions: state.decisions});
    $("nMembers").textContent = cluster.members.length;
    const bits = [];
    bits.push(`${plural(cluster.members.length, "member")} (name groups); ${plural(cluster.matchedCargos, "cargo")} matching.`);
    if (cluster.anonymousMatches) bits.push(`${plural(cluster.anonymousMatches, "further matching cargo")} had no readable merchant name.`);
    if (cluster.unresolved.length) bits.push(`${plural(cluster.unresolved.length, "saved decision")} could not be matched to the current data.`);
    $("ruleResult").textContent = cluster.members.length || cluster.matchedCargos || cluster.anonymousMatches
        ? bits.join(" ") : "No members. Add a condition with a value, or add names by hand under Members.";
    $("ruleResult").dataset.members = cluster.members.length;
    renderMembers();
    renderDecisions();
}

// merges and separations are replayed in the order they were made
const nextStep = () => 1 + Math.max(0, ...[...state.decisions.merges, ...state.decisions.splits].map(d => d.at || 0));

const decide = (kind, id) => task(async () => {
    const [ref] = await ask("refs", {ids: [id]});
    const d = state.decisions, other = kind === "accepted" ? "rejected" : "accepted";
    // drop any earlier decision about the same name
    const ids = cluster ? cluster.decisionIds : {accepted: [], rejected: []};
    for (const k of [kind, other]) d[k] = d[k].filter((_, i) => ids[k][i] !== id);
    d[kind].push(ref);
    await refresh();
});

function renderMembers() {
    const box = $("memberList");
    box.replaceChildren();
    if (!cluster) return;
    if (!cluster.members.length) { box.append(el("p", {class: "nw-note"}, "No members yet.")); return; }
    box.append(el("p", {class: "nw-note"}, "Name groups, not reconciled people. Matching cargos / all cargos."));
    const shown = cluster.members.slice(0, 400);
    for (const m of shown) {
        box.append(el("div", {class: "nw-item", "data-id": m.id},
            el("div", {}, nameButton(m.id, m.label),
                el("div", {class: "nw-meta"}, `${yearsText(m)} · ${m.matching ? m.matching + "/" + plural(m.cargos, "cargo") : plural(m.cargos, "cargo")}${m.status ? " · " + statusText(m.status) : ""}${m.how === "rules" ? "" : " · " + m.how}`)),
            el("button", {type: "button", class: "btn btn-outline-danger btn-sm", title: "Remove from the cluster", "aria-label": "Remove " + m.label,
                onclick: () => decide("rejected", m.id)}, "✗")));
    }
    if (cluster.members.length > shown.length) box.append(el("p", {class: "nw-note"}, `${cluster.members.length - shown.length} more not listed. All are used in the network and exports.`));
}

function renderDecisions() {
    const box = $("decisions"), d = state.decisions;
    box.replaceChildren();
    const section = (title, kind, describe) => {
        if (!d[kind].length) return;
        box.append(el("h3", {class: "nw-h"}, title),
            el("div", {class: "nw-list"}, d[kind].map((x, i) => el("div", {class: "nw-item"},
                el("div", {}, describe(x)),
                el("button", {type: "button", class: "nw-link", onclick: () => task(async () => { d[kind].splice(i, 1); await refresh(); })}, "undo")))));
    };
    section("Added or confirmed", "accepted", r => r.name);
    section("Rejected", "rejected", r => r.name);
    section("Merged as one person", "merges", g => g.refs.map(r => `${r.name} (as in ${r.cargos[0]})`).join(" = "));
    section("Separated", "splits", s => `${plural(s.cargos.length, "cargo")} taken out of ${s.ref.name}`);
    if (!box.children.length) box.append(el("p", {class: "nw-note"}, "No decisions yet. Accepting, rejecting, merging and separating are recorded here and can be undone."));
}

async function runSearch() {
    const text = $("addName").value.trim(), box = $("addResults");
    box.replaceChildren();
    if (text.length < 2) return;
    const rows = await ask("search", {text, role: "merchant"});
    if ($("addName").value.trim() !== text) return;
    box.replaceChildren(el("div", {class: "nw-list nw-results"}, rows.length ? rows.map(s => el("div", {class: "nw-item"},
        el("div", {}, nameButton(s.id, s.label), el("div", {class: "nw-meta"}, `${yearsText(s)} · ${plural(s.cargos, "cargo")}`)),
        el("button", {type: "button", class: "btn btn-outline-success btn-sm", onclick: () => decide("accepted", s.id)}, "Add")))
        : el("p", {class: "nw-note"}, "No such name.")));
}

// ---------------------------------------------------------------- groups shared with the Table

function listSources() {
    const table = PeopleSets.tableSelection();
    const options = [];
    if (table.length) options.push(el("option", {value: "table"}, `People chosen on the Table tab (${table.length})`));
    options.push(...PeopleSets.list().map(s => el("option", {value: s.id}, `Saved: ${s.name} (${s.people.length})`)));
    $("peopleSource").replaceChildren(...options);
    $("peopleSource").hidden = $("btnAddPeople").hidden = !options.length;
    $("noPeople").hidden = !!options.length;
}

// Adds a group to the cluster by hand: each becomes an "added" decision, so it is saved,
// listed under Decisions and can be undone like any other.
async function addPeople(people) {
    const res = await ask("peopleRefs", {people, name: people.map(p => ({pid: p.pid, name: PeopleSets.plainName(p.label)}))});
    const have = new Set(state.decisions.accepted.map(r => r.name + "|" + r.cargos.join()));
    state.decisions.accepted.push(...res.refs.filter(r => !have.has(r.name + "|" + r.cargos.join())));
    await refresh();
    const bits = [res.refs.length === 1 ? "1 person added." : `${res.refs.length.toLocaleString("en-GB")} people added.`];
    if (res.notMerchants.length) bits.push(`${res.notMerchants.length} left out, never recorded as a merchant (a cluster is of merchants): ${res.notMerchants.slice(0, 5).join(", ")}${res.notMerchants.length > 5 ? "…" : ""}.`);
    if (res.renumbered.length) bits.push(`${res.renumbered.length} left out: the data have been rebuilt since the group was saved. Choose them again on the Table.`);
    setStatus(bits.join(" "));
}

const startFromSet = set => task(async () => {
    adopt({name: set.name});
    controlsFromState();
    await addPeople(set.people);
});

const membersToTable = () => task(async () => {
    const {people, separated} = await ask("memberPeople");
    if (!people.length) throw new Error("there are no members to send");
    const set = PeopleSets.save({name: state.name, source: "network", people});
    if (!set) throw new Error("this browser would not store the group (private window, or storage full)");
    // the Table cannot split a name, so say so before leaving
    if (separated && !confirm(`The Table cannot separate cargos within a name: ${separated} separated name(s) will be shown whole.`)) return;
    writeUrl();
    location.href = "index.html?set=" + set.id;
});

// ---------------------------------------------------------------- suggestions

let suggestionsShown = false;

async function runSuggest() {
    const status = [...$("suggestStatus").querySelectorAll("input:checked")].map(i => i.value);
    if (!$("sugFrom").value && !$("sugTo").value && cluster && cluster.members.length) {
        const years = cluster.members.filter(m => m.yearMin);
        if (years.length) {
            $("sugFrom").value = Math.min(...years.map(m => m.yearMin));
            $("sugTo").value = Math.max(...years.map(m => m.yearMax));
        }
    }
    $("suggestList").replaceChildren(el("p", {class: "nw-note"}, "Ranking…"));
    const res = await ask("suggest", {opts: {status, from: $("sugFrom").value, to: $("sugTo").value, limit: 50, sizeCap: +state.view.cap || 50}});
    suggestionsShown = true;
    const weights = $("weights");
    weights.replaceChildren();
    if (res.weights.length) {
        const max = Math.max(...res.weights.map(w => Math.abs(w.weight))) || 1;
        weights.append(el("details", {class: "nw-weights"}, el("summary", {}, "What the ranking is weighing"),
            res.weights.map(w => el("div", {class: "nw-weight"}, el("span", {}, w.label),
                el("span", {class: "nw-bar" + (w.weight < 0 ? " neg" : ""), style: `width:${Math.round(80 * Math.abs(w.weight) / max)}px`}),
                el("span", {class: "nw-meta"}, w.weight < 0 ? "against" : ""))),
            el("p", {class: "nw-note"}, res.learned
                ? `A small logistic regression: ${res.positives} members against other names with as many cargos${res.rejected ? `, and your ${plural(res.rejected, "rejection")}` : ""}. It refits after every decision. The rules’ own commodities are left out of “similar other goods”.`
                : res.note)));
    }
    const box = $("suggestList");
    box.replaceChildren();
    if (!res.rows.length) { box.append(el("p", {class: "nw-note"}, res.note || "Nothing to suggest.")); return; }
    for (const s of res.rows) {
        box.append(el("div", {class: "nw-item nw-suggestion", "data-id": s.id},
            el("div", {},
                nameButton(s.id, s.label),
                el("div", {class: "nw-meta"}, `${yearsText(s)} · ${plural(s.cargos, "cargo")}${s.status ? " · " + statusText(s.status) : ""}`),
                el("div", {class: "nw-strength", title: "Position within this list; not a probability"},
                    el("span", {style: `width:${Math.round(10 + 90 * s.strength)}%`})),
                el("ul", {}, s.reasons.map(r => el("li", {}, r)))),
            el("div", {class: "nw-decide"},
                el("button", {type: "button", class: "btn btn-outline-success btn-sm", title: "Add to the cluster", "aria-label": "Accept " + s.label, onclick: () => decide("accepted", s.id)}, "✓"),
                el("button", {type: "button", class: "btn btn-outline-danger btn-sm", title: "Not one of them", "aria-label": "Reject " + s.label, onclick: () => decide("rejected", s.id)}, "✗"))));
    }
}

// ---------------------------------------------------------------- the network

function viewFromControls() {
    const v = state.view;
    const ticked = id => [...$(id).querySelectorAll("input:checked")].map(i => i.value);
    Object.assign(v, {
        proj: $("vProj").value, scope: $("vScope").value, links: $("vLinks").value, weight: $("vWeight").value,
        from: $("vFrom").value, to: $("vTo").value, types: ticked("vTypes"), dirs: ticked("vDirs"), status: ticked("vStatus"),
        shipOnly: $("vShip").checked, cap: +$("vCap").value || 0, minWeight: +$("vMin").value || 0,
        maxNodes: Math.max(10, Math.min(1500, +$("vMax").value || 300)), isolates: $("vIsolates").checked,
    });
}

function controlsFromState() {
    const v = state.view, l = state.look;
    $("clusterName").value = state.name;
    $("notes").value = state.notes;
    for (const [id, key] of [["vProj", "proj"], ["vScope", "scope"], ["vLinks", "links"], ["vWeight", "weight"],
        ["vFrom", "from"], ["vTo", "to"], ["vCap", "cap"], ["vMin", "minWeight"], ["vMax", "maxNodes"]]) $(id).value = v[key];
    for (const [id, key] of [["vTypes", "types"], ["vDirs", "dirs"], ["vStatus", "status"]]) {
        for (const i of $(id).querySelectorAll("input")) i.checked = v[key].includes(i.value);
    }
    $("vShip").checked = v.shipOnly;
    $("vIsolates").checked = v.isolates;
    $("lSize").value = l.size; $("lColour").value = l.colour;
    $("lCharge").value = l.charge; $("lDistance").value = l.distance;
    graph.sizeBy = l.size; graph.colourBy = l.colour; graph.charge = +l.charge; graph.distance = +l.distance;
    $("tMode").value = state.time.mode;
    renderRules();
}

const hasRules = () => state.rules.groups.some(g => g.conditions.some(c =>
    (c.values && c.values.length) || (c.text || "").trim() || (c.qualifier || "").trim() || c.from || c.to));

async function runNetwork() {
    const v = state.view;
    const needMembers = v.scope !== "all" && !(cluster && cluster.members.length);
    if (needMembers) {
        net = null;
        graph.setData({proj: v.proj, nodes: [], edges: []}, null);
        graph.draw();
        $("empty").hidden = false;
    } else {
        setStatus("Building the network…", true);
        const built = await ask("network", {view: v});
        const index = new Map(built.nodes.map((n, i) => [n.id, i]));
        const m = await ask("measures", {n: built.nodes.length, edges: built.edges.map(e => [index.get(e.a), index.get(e.b), e.w])});
        net = built;
        net.measures = m;
        graph.setData(net, m);
        $("empty").hidden = net.nodes.length > 0;
        if (!net.nodes.length) $("empty").querySelector("p").textContent = "Nothing to draw with these filters (try a weakest line of 0, or more years).";
        setStatus("");
    }
    if (!net) $("empty").querySelector("p").textContent = "No network yet.";
    document.body.dataset.nodes = net ? net.nodes.length : 0;
    document.body.dataset.edges = net ? net.edges.length : 0;
    for (const b of document.querySelectorAll("[data-export]")) {
        b.disabled = b.dataset.export === "cargos" ? !(cluster && cluster.members.length) : !(net && net.nodes.length);
    }
    setTimeRange();
    renderBasis();
    renderTables();
    graph.selected = selection ? (selection.kind === "node" ? selection.id : null) : null;
    graph.draw();
}

// everything that follows a change of rules, decisions or filters
async function refresh() {
    writeUrl();
    await runCluster();
    await runNetwork();
    if (suggestionsShown) await runSuggest();
    if (selection && selection.kind === "node") await showNode(selection.id, true);
    if (!urlComplete) setStatus("Your decisions are too long for the address bar: use Save to file to keep them.");
}

const apply = () => task(async () => {
    selection = null;
    $("detail").replaceChildren(el("p", {class: "nw-note"}, "Click a name or a line in the network to see the ladings behind it."));
    suggestionsShown = false;
    $("suggestList").replaceChildren();
    $("weights").replaceChildren();
    $("sugFrom").value = $("sugTo").value = "";
    await refresh();
});

const viewChanged = () => task(async () => {
    viewFromControls();
    writeUrl();
    await runNetwork();
});

// ---------------------------------------------------------------- the statement of basis

function basisLines() {
    const v = state.view, d = state.decisions, lines = [];
    const identity = "Names are name groups (one spelling within a period of years), not reconciled people." +
        (d.merges.length || d.splits.length ? ` Your changes applied: ${plural(d.merges.length, "merge")}, ${plural(d.splits.length, "separation")}.` : "");
    lines.push(identity);
    if (!net) return lines;
    const i = net.info;
    const weight = {
        ms: "ladings in which the merchant had goods under that master",
        mm: "ladings the two merchants share",
        ss: "merchants who used both masters",
    }[net.proj];
    lines.push(`${state.name ? state.name + ": " : ""}${PROJ_TEXT[net.proj]}; ${v.scope === "all" ? "everyone" : v.scope === "members" ? "cluster members only" : "members and their co-shippers"}; ` +
        `line = ${weight}${v.weight === "size" ? ", size-corrected (1/(n−1))" : ""}; weakest line ${v.minWeight}; ` +
        `links counted on ${v.links === "matching" ? "cargos matching the rules only" : "every shipment"}.`);
    const filters = [];
    if (v.from || v.to) filters.push(`years ${v.from || "start"}–${v.to || "end"}`);
    filters.push(v.types.length ? "customs: " + v.types.join(", ") : "all customs types together (" +
        Object.entries(i.types).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(", ") + " ladings)");
    if (v.dirs.length) filters.push("direction: " + v.dirs.join(", "));
    if (v.status.length) filters.push("stated status: " + v.status.join(", "));
    if (v.shipOnly) filters.push("only ladings that are ships");
    lines.push("Filters: " + filters.join("; ") + ".");
    const notShips = Object.entries(i.units).filter(([u]) => u !== "ship").reduce((s, [, n]) => s + n, 0);
    let cover = `Based on ${plural(i.ladings, "lading")}` + (i.yearMin ? `, ${i.yearMin}–${i.yearMax}` : "") +
        " (only years with a surviving account).";
    if (notShips) cover += ` ${notShips.toLocaleString("en-GB")} of them are not known to be single ships (${Object.entries(i.units).filter(([u]) => u !== "ship").map(([u, n]) => `${u} ${n}`).join(", ")}).`;
    if (i.undated) cover += ` ${i.undated} undated.`;
    if (i.overCap) cover += ` Left out: ${plural(i.overCap, "lading")} with more than ${v.cap} merchants (largest ${i.overCapLargest}), ${i.overCapMember} of them with a member.`;
    if (i.noMerchant) cover += ` ${plural(i.noMerchant, "cargo")} with no readable merchant.`;
    if (i.noMaster && net.proj !== "mm") cover += ` ${plural(i.noMaster, "cargo")} with no master named.`;
    lines.push(cover);
    lines.push(`Drawn: ${net.nodes.length} of ${i.candidateNodes.toLocaleString("en-GB")} names with a link (limit ${v.maxNodes}), ${plural(net.edges.length, "line")}; ` +
        (net.proj === "ss" ? "all drawn are shipmasters" + (v.scope === "all" ? "." : ` of ladings with ${v.scope === "members" ? "a member’s goods" : "a member"}.`) : `members drawn: ${i.membersShown} of ${i.members}.`) + (net.edges.length > 6000 ? " Only the 6,000 strongest lines are painted." : ""));
    if (cluster && hasRules()) lines.push("Rules: " + rulesText() + ".");
    return lines;
}

function condText(c) {
    const name = FIELDS.find(f => f[0] === c.field)[1].toLowerCase();
    let value = c.field === "years" ? `${c.from || ""}–${c.to || ""}`
        : c.values && c.values.length ? c.values.map(v => c.field === "concept" && concepts.has(v) ? concepts.get(v)[0] : v).join(" or ")
        : (c.op && c.op !== "contains" ? c.op + " " : "") + (c.text || "");
    if ((c.qualifier || "").trim()) value += ` with qualifier “${c.qualifier}”`;
    return value.trim() && value !== "–" ? `${name} ${c.not ? "is not" : "is"} ${value}` : "";
}

function rulesText() {
    const r = state.rules;
    const groups = r.groups.map(g => g.conditions.map(condText).filter(Boolean).join(g.match === "any" ? " OR " : " AND ")).filter(Boolean);
    let t = groups.length > 1 ? groups.map(g => `(${g})`).join(r.match === "any" ? " OR " : " AND ") : groups[0] || "no conditions";
    const ex = (r.exclude || []).map(condText).filter(Boolean);
    if (ex.length) t += "; leaving out merchants with a cargo where " + ex.join(" or ");
    if (r.scope === "merchant") t += " (met across a merchant’s cargos)";
    if (r.minCargos > 1) t += `; at least ${r.minCargos} matching cargos`;
    return t;
}

const aboutText = () => basisLines().join(" ") +
    (info ? ` Data version ${info.dataVersion}, build ${info.stamp}.` : "") +
    " London Customs Accounts; analysis design: María Grove-Gordillo.";

function renderBasis() {
    $("basis").replaceChildren(...basisLines().map(t => el("div", {}, t)));
    const v = state.view, n = (v.from || v.to ? 1 : 0) + (v.types.length ? 1 : 0) + (v.dirs.length ? 1 : 0) + (v.status.length ? 1 : 0) + (v.shipOnly ? 1 : 0);
    $("filterSummary").textContent = n ? `(${n} filter${n > 1 ? "s" : ""} on)` : "";
}

// ---------------------------------------------------------------- tables

function renderTables() {
    const nodes = $("nodeTable"), edges = $("edgeTable");
    nodes.replaceChildren(); edges.replaceChildren(); $("measureSummary").textContent = "";
    if (!net || !$("tables").open) return;
    const m = net.measures, groups = new Set(m.community).size;
    $("measureSummary").textContent = `${plural(m.nComponents, "connected component")}; ${plural(groups, "detected group")} ` +
        "(Louvain; exploratory: they depend on the filters and on how names are merged). Measures are for the names drawn, over the whole period; betweenness counts steps, ignoring line weight.";
    const head = (...t) => el("thead", {}, el("tr", {}, t.map(x => el("th", {}, x))));
    const rows = graph.nodes.slice().sort((a, b) => b.weighted - a.weighted).slice(0, 200);
    nodes.append(head("Name", "Role", "Links", "Weighted", "Betweenness", "Component", "Group"),
        el("tbody", {}, rows.map(n => el("tr", {"data-id": n.id},
            el("td", {}, nameButton(n.id, n.label), n.member ? el("span", {class: "badge nw-member"}, "member") : null),
            el("td", {}, n.role), el("td", {}, n.degree), el("td", {}, +n.weighted.toFixed(2)),
            el("td", {}, n.betweenness.toFixed(3)), el("td", {}, n.component + 1), el("td", {}, n.community + 1)))));
    edges.append(head("Link", "", "Weight", "Shared"),
        el("tbody", {}, net.edges.slice(0, 200).map(e => el("tr", {},
            el("td", {}, graph.byId.get(e.a).label), el("td", {}, graph.byId.get(e.b).label),
            el("td", {}, +e.w.toFixed(2)),
            el("td", {}, el("button", {type: "button", class: "nw-link nw-edge", "data-a": e.a, "data-b": e.b, onclick: () => showEdge(e.a, e.b)}, `${e.n} — show`))))));
}

// ---------------------------------------------------------------- detail panel

function cargoView(c, highlight) {
    const parts = [el("div", {class: "nw-cargo-head"}, entityLink(c.id), c.matched ? el("span", {class: "badge nw-match"}, "matches rules") : null)];
    const who = c.merchants.length ? c.merchants.map(m => [nameButton(m.id, m.label), " "]) : "(no readable merchant)";
    parts.push(el("div", {}, "Merchant: ", who, c.status ? el("span", {class: "nw-meta"}, ` stated ${statusText(c.status)}`) : null));
    if (c.masters.length) parts.push(el("div", {}, "Master: ", c.masters.map(m => [nameButton(m.id, m.label), " "])));
    if (c.text) parts.push(el("div", {class: "nw-text"}, c.text));
    else parts.push(el("div", {class: "nw-meta"}, c.goods.map(g => g.label).join(", ")));
    const sums = [["value", c.value], ["custom", c.custom], ["subsidy", c.subsidy], ["custom and subsidy", c.combined]]
        .filter(x => x[1] !== null).map(x => `${x[0]} ${money(x[1])}`);
    if (sums.length) parts.push(el("div", {class: "nw-meta"}, sums.join(" · ")));
    return el("div", {class: "nw-cargo" + (highlight ? " hot" : "")}, parts);
}

// a lading that opens to show its cargos; `mine` are the cargo ids behind the link
function ladingView(l, mine) {
    const body = el("div", {class: "nw-lading-body"});
    const box = el("details", {class: "nw-lading", "data-lading": l.id},
        el("summary", {}, `${fmtDate(l.date)} · ${l.type} · ${l.dir === "unknown" ? "direction not known" : l.dir}`,
            el("span", {class: "nw-meta"}, ` ${l.id}${l.unit === "ship" ? "" : " · lading is: " + l.unit}`)), body);
    let loaded = false;
    box.addEventListener("toggle", () => {
        if (!box.open || loaded) return;
        loaded = true;
        body.replaceChildren(el("p", {class: "nw-note"}, "Loading…"));
        task(async () => {
            const full = await ask("lading", {id: l.id});
            const set = new Set(mine);
            const own = full.cargos.filter(c => set.has(c.id)), rest = full.cargos.filter(c => !set.has(c.id));
            body.replaceChildren(el("p", {}, entityLink(l.id, "Open the whole lading"), full.note ? el("span", {class: "nw-meta"}, " " + full.note) : null),
                ...own.map(c => cargoView(c, true)));
            if (rest.length) {
                const more = el("details", {}, el("summary", {}, `${plural(rest.length, "other cargo")} in this lading`));
                more.addEventListener("toggle", () => {
                    if (more.open && more.children.length === 1) more.append(...rest.map(c => cargoView(c)));
                });
                body.append(more);
            }
        });
    });
    return box;
}

const currentWindow = () => graph.window || [0, 0];

const showEdge = (a, b) => task(async () => {
    const [from, to] = currentWindow();
    const d = await ask("edge", {a, b, proj: net.proj, from, to});
    if (!d) return;
    selection = {kind: "edge", a, b};
    graph.selected = d.a.id + " " + d.b.id;
    graph.draw();
    const box = $("detail");
    box.replaceChildren(el("h2", {}, "Link"),
        el("p", {}, nameButton(d.a.id, d.a.label), " — ", nameButton(d.b.id, d.b.label)),
        el("p", {class: "nw-meta"}, `weight ${+d.w.toFixed(2)} over the whole period` + (from ? `; showing ${from === to ? from : from + "–" + to}` : "")));
    if (net.proj === "ss") {
        box.append(el("p", {}, `${plural(d.via.length, "merchant")} used both masters:`));
        for (const v of d.via.slice(0, 100)) {
            box.append(el("div", {class: "nw-via"}, el("h3", {class: "nw-h"}, nameButton(v.id, v.label)),
                el("div", {class: "nw-meta"}, "with " + d.a.label), v.a.slice(0, 40).map(l => ladingView(l, l.cargos)),
                el("div", {class: "nw-meta"}, "with " + d.b.label), v.b.slice(0, 40).map(l => ladingView(l, l.cargos))));
        }
    } else {
        box.append(el("p", {id: "edgeCount"}, `${plural(d.ladings.length, "lading")} behind this link:`),
            ...d.ladings.slice(0, 300).map(l => ladingView(l, l.cargos)));
        if (d.ladings.length > 300) box.append(el("p", {class: "nw-note"}, "First 300 listed; the Links export has the years of all."));
    }
});

const showNode = (id, keepScroll) => task(async () => {
    const p = await ask("person", {id});
    selection = {kind: "node", id: p.id};
    graph.selected = p.id;
    graph.draw();
    const box = $("detail"), scroll = box.parentElement.scrollTop;
    box.replaceChildren();
    box.append(el("h2", {}, p.label),
        el("p", {class: "nw-meta"}, `${p.role === "master" ? "Shipmaster" : "Merchant"} name group · ${yearsText(p)} · ${plural(p.cargos, "cargo")} in ${plural(p.ladings, "lading")}` +
            (p.status ? ` · stated ${statusText(p.status)}` : p.role === "merchant" ? " · no status stated" : "")));
    if (p.role === "merchant") {
        box.append(el("p", {}, p.member ? el("span", {class: "badge nw-member"}, "in the cluster") : p.rejected ? el("span", {class: "badge bg-secondary"}, "rejected") : el("span", {class: "nw-meta"}, "not in the cluster"),
            " ",
            !p.member || !p.accepted ? el("button", {type: "button", class: "btn btn-outline-success btn-sm", id: "btnAccept", onclick: () => decide("accepted", p.id)}, p.member ? "Confirm" : "Add to cluster") : null,
            " ",
            !p.rejected ? el("button", {type: "button", class: "btn btn-outline-danger btn-sm", id: "btnReject", onclick: () => decide("rejected", p.id)}, p.member ? "Remove" : "Reject") : null));
    }
    if (p.parts.length > 1) box.append(el("p", {class: "nw-note"}, "Merged by you: " + p.parts.map(x => x.label).join(" = ")));

    const same = el("div", {id: "sameList"});
    const windowInput = el("input", {type: "number", class: "nw-num", value: 20, min: 0, "aria-label": "years apart"});
    box.append(el("details", {id: "sameBox"}, el("summary", {}, "Possibly the same person?"),
        el("div", {class: "nw-row"}, "within", windowInput, "years",
            el("button", {type: "button", class: "btn btn-outline-primary btn-sm", id: "btnSame", onclick: () => task(async () => {
                const res = await ask("same", {id: p.id, window: +windowInput.value});
                const chosen = new Set();
                const merge = el("button", {type: "button", class: "btn btn-primary btn-sm", id: "btnMerge", disabled: true,
                    onclick: () => task(async () => {
                        state.decisions.merges.push({at: nextStep(), refs: await ask("refs", {ids: [p.id, ...chosen]})});
                        await refresh();
                    })}, "Merge ticked with this name");
                const boxes = res.rows.map(s => el("input", {type: "checkbox", class: "nw-merge", "aria-label": `Tick ${s.label} ${yearsText(s)}`,
                    onchange: e => {
                        if (e.target.checked) chosen.add(s.id); else chosen.delete(s.id);
                        merge.disabled = !chosen.size;
                    }}));
                same.replaceChildren(el("p", {class: "nw-note"}, "Suggestions from spelling and sound only. Check the evidence (open a name to see its cargos), tick those you accept as the same person, then merge." +
                    (res.neighbourData ? "" : " (The similar-sounding names are not available.)")),
                    ...(res.rows.length ? [...res.rows.map((s, i) => el("div", {class: "nw-split-row"}, boxes[i],
                        el("div", {}, nameButton(s.id, s.label), el("div", {class: "nw-meta"},
                            `${yearsText(s)} · ${plural(s.cargos, "cargo")} · ${s.why}${s.member ? " · member" : ""}`)))),
                        el("p", {}, merge)] : [el("p", {class: "nw-note"}, "None found.")]));
            })}, "Look")), same));

    const list = (title, rows, fmt) => rows.length ? [el("h3", {class: "nw-h"}, title), el("ul", {class: "nw-compact"}, rows.map(fmt))] : null;
    box.append(...[
        list("Goods (cargos)", p.goods, g => el("li", {}, `${g[0]} (${g[1]})`)),
        list(p.role === "merchant" ? "Shipmasters (cargos)" : "Merchants (cargos)", p.partners, x => el("li", {}, nameButton(x[2], x[0]), ` (${x[1]})`)),
        list("Stated place (cargos)", p.places, x => el("li", {}, `${x[0]} (${x[1]})`)),
    ].filter(Boolean).flat());

    const ticked = new Set();
    const splitButton = el("button", {type: "button", class: "btn btn-outline-warning btn-sm", id: "btnSplit", disabled: true, onclick: () => task(async () => {
        const [ref] = await ask("refs", {ids: [p.id]});
        state.decisions.splits.push({at: nextStep(), ref, cargos: [...ticked]});
        await refresh();
    })}, "Separate ticked cargos into another person");
    const rows = p.cargoList.slice(0, 300).map(c => {
        const body = el("div", {class: "nw-lading-body"});
        const d = el("details", {class: "nw-lading"}, el("summary", {},
            `${fmtDate(c.date)} · ${c.type} · `, el("span", {class: "nw-meta"}, c.goods.slice(0, 4).join(", ")),
            c.matched ? el("span", {class: "badge nw-match"}, "match") : null), body);
        d.addEventListener("toggle", () => {
            if (!d.open || body.children.length) return;
            task(async () => {
                const full = await ask("lading", {id: c.lading});
                const mine = full.cargos.find(x => x.id === c.id);
                body.replaceChildren(el("p", {}, entityLink(c.lading, "Open the whole lading")), cargoView(mine, true));
            });
        });
        return el("div", {class: "nw-split-row"},
            el("input", {type: "checkbox", "aria-label": "Tick cargo " + c.id, onchange: e => {
                if (e.target.checked) ticked.add(c.id); else ticked.delete(c.id);
                splitButton.disabled = !ticked.size || ticked.size >= p.cargos;
            }}), d);
    });
    box.append(el("h3", {class: "nw-h"}, "Cargos"), ...rows,
        p.cargoList.length > 300 ? el("p", {class: "nw-note"}, `First 300 of ${p.cargoList.length} listed.`) : null,
        p.cargos > 1 ? el("p", {}, splitButton) : null);
    if (keepScroll) box.parentElement.scrollTop = scroll;
});

// ---------------------------------------------------------------- time

let yearCover = new Map();       // year -> share of the year covered by an account

function computeCoverage() {
    const v = state.view;
    const spans = [];
    for (const a of info.accounts) {
        if (v.types.length && !a.types.some(t => v.types.includes(t))) continue;
        if (v.shipOnly && !["ship", "mixed"].includes(a.lading_unit)) continue;
        if (a.from && a.to) spans.push([Date.parse(a.from), Date.parse(a.to) + 864e5]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    const union = [];
    for (const s of spans) {
        const last = union[union.length - 1];
        if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
        else union.push([...s]);
    }
    yearCover = new Map();
    for (let y = 1370; y <= 1570; y++) {
        const a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1);
        let got = 0;
        for (const [s, e] of union) got += Math.max(0, Math.min(b, e) - Math.max(a, s));
        if (got) yearCover.set(y, Math.min(1, got / (b - a)));
    }
}

let timeRange = [1380, 1560];

function setTimeRange() {
    computeCoverage();
    let lo = 0, hi = 0;
    if (net) for (const n of net.nodes) for (const y of n.years) {
        if (!lo || y < lo) lo = y;
        if (y > hi) hi = y;
    }
    timeRange = lo ? [lo, hi] : [1380, 1560];
    const slider = $("tYear");
    slider.min = timeRange[0];
    slider.max = timeRange[1];
    state.time.year = Math.max(timeRange[0], Math.min(timeRange[1], state.time.year));
    slider.value = state.time.year;
    applyTime();
}

function windowFor(year) {
    switch (state.time.mode) {
        case "year": return [year, year];
        case "five": return [year, year + 4];
        case "cum": return [timeRange[0], year];
        default: return null;
    }
}

function applyTime() {
    const w = net && net.nodes.length ? windowFor(state.time.year) : null;
    $("tYear").disabled = $("btnPlay").disabled = !w;
    graph.setWindow(w);
    let text = "whole period", note = "";
    if (w) {
        text = w[0] === w[1] ? String(w[0]) : `${w[0]}–${w[1]}`;
        let none = 0, part = 0;
        for (let y = w[0]; y <= w[1]; y++) {
            const c = yearCover.get(y) || 0;
            if (!c) none++; else if (c < 0.97) part++;
        }
        const n = w[1] - w[0] + 1;
        if (none === n) note = "No surviving account for this window: a gap in the evidence, not an absence of trade.";
        else if (none || part) note = `Coverage of this window is partial: ${none} of ${n} year(s) without an account, ${part} only partly covered.`;
        text += ` · ${plural(graph.live.length, "line")}`;
    }
    $("tLabel").textContent = text;
    $("coverageNote").textContent = note || "Strip: dark = a surviving account covers the year, pale = part of it, hatched = none. Bars = lines of this network active that year.";
    drawCoverage(w);
}

function drawCoverage(w) {
    const c = $("coverage"), width = c.parentElement.clientWidth - 2, r = window.devicePixelRatio || 1;
    if (width < 50) return;
    c.width = width * r; c.height = 54 * r; c.style.width = width + "px";
    const ctx = c.getContext("2d");
    ctx.scale(r, r);
    const first = 1378, last = 1560, cell = width / (last - first + 1);
    const counts = new Map();
    if (net) for (const e of net.edges) for (const y of NetExport.edgeYears(e, net.proj).years) counts.set(y, (counts.get(y) || 0) + 1);
    const max = Math.max(1, ...counts.values());
    for (let y = first; y <= last; y++) {
        const x = (y - first) * cell, cover = yearCover.get(y) || 0;
        if (counts.has(y)) {
            const h = Math.max(2, 22 * counts.get(y) / max);
            ctx.fillStyle = "#d9480f";
            ctx.fillRect(x + 0.5, 24 - h, Math.max(1, cell - 1), h);
        }
        if (cover) {
            ctx.fillStyle = cover >= 0.97 ? "#495057" : "#adb5bd";
            ctx.fillRect(x, 26, cell - 0.5, 12);
        } else {
            ctx.strokeStyle = "#ced4da";
            ctx.beginPath(); ctx.moveTo(x, 38); ctx.lineTo(x + cell, 26); ctx.stroke();
        }
    }
    ctx.strokeStyle = "#ced4da";
    ctx.strokeRect(0.5, 26.5, width - 1, 12);
    ctx.fillStyle = "#495057";
    ctx.font = "10px system-ui, sans-serif";
    for (let y = 1380; y <= 1560; y += 20) ctx.fillText(String(y), Math.min(width - 24, (y - first) * cell), 50);
    if (w) {
        ctx.strokeStyle = "#0d6efd";
        ctx.lineWidth = 2;
        ctx.strokeRect((w[0] - first) * cell, 1, (w[1] - w[0] + 1) * cell, 40);
    }
}

function stepYear(year) {
    state.time.year = year;
    $("tYear").value = year;
    applyTime();
}

// years worth showing: those with something drawn, and the first of each gap
function frames() {
    const out = [];
    let gap = false;
    const step = state.time.mode === "five" ? 5 : 1;
    for (let y = timeRange[0]; y <= timeRange[1]; y += step) {
        let covered = false;
        for (let k = y; k < y + step; k++) if (yearCover.get(k)) covered = true;
        if (covered || !gap) out.push(y);       // a run of empty years is shown once
        gap = !covered;
    }
    return out;
}

function stopPlaying() {
    clearTimeout(playing);
    playing = null;
    $("btnPlay").textContent = "▶ Play";
}

function play(done, pace) {
    stopPlaying();
    const list = frames();
    let i = Math.max(0, list.findIndex(y => y >= state.time.year));
    if (i >= list.length - 1 || done) i = 0;
    $("btnPlay").textContent = "❚❚ Stop";
    const next = () => {
        stepYear(list[i]);
        i++;
        playing = setTimeout(i < list.length ? next : () => { stopPlaying(); if (done) done(); }, pace || 700);
    };
    next();
}

// ---------------------------------------------------------------- saving and exports

const fileStem = () => (state.name || "mlca-network").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "mlca-network";

const saveFile = () => task(async () => {
    const members = await ask("memberRecord");
    const doc = Object.assign({
        format: "mlca-cluster", version: 1, saved: new Date().toISOString(),
        data: {stamp: info.stamp, data_version: info.dataVersion},
        identity: "Members and decisions are keyed by cargo identifier (https://w3id.org/mlca/<id>), not by name-group number.",
    }, state, {members});
    NetExport.download(fileStem() + ".cluster.json", JSON.stringify(doc, null, 1), "application/json");
});

const openFile = file => task(async () => {
    let doc;
    try { doc = JSON.parse(await file.text()); }
    catch (e) { throw new Error("that file is not JSON"); }
    if (doc.format !== "mlca-cluster") throw new Error("that file is not a saved cluster");
    adopt(doc);
    controlsFromState();
    selection = null;
    suggestionsShown = false;
    await refresh();
    if (doc.members && cluster && doc.members.length !== cluster.members.length) {
        setStatus(`Opened. The file recorded ${doc.members.length} members; the current data gives ${cluster.members.length}.`);
    } else setStatus("Opened " + file.name);
});

async function exportAs(kind) {
    const stem = fileStem() + "-" + state.view.proj;
    const about = aboutText();
    const when = graph.window ? ` Time window shown: ${graph.window[0]}–${graph.window[1]}.` : "";
    if (kind === "png") NetExport.download(stem + ".png", await graph.png(about + when));
    else if (kind === "svg") NetExport.download(stem + ".svg", graph.svg(about + when), "image/svg+xml");
    else if (kind === "gexf") NetExport.download(stem + ".gexf", NetExport.gexf(graph, about), "application/gexf+xml");
    else if (kind === "nodes") NetExport.download(stem + "-names.csv", NetExport.nodesCsv(graph, about), "text/csv");
    else if (kind === "edges") NetExport.download(stem + "-links.csv", NetExport.edgesCsv(graph, about), "text/csv");
    else if (kind === "cargos") {
        const res = await ask("cargoRows", {which: "all"});
        const rows = res.rows.map((r, i) => [...r, i ? "" : about + " All cargos of the members, not only those drawn; the network filters do not apply to this file."]);
        NetExport.download(fileStem() + "-cargos.csv", "﻿" + NetExport.csv([...res.columns, "about_this_export"], rows), "text/csv");
        if (res.note) setStatus("Exported without the entry texts: " + res.note);
    } else if (kind === "video") await recordVideo(stem);
}

function recordVideo(stem) {
    if (recording) return Promise.resolve();
    if (!window.MediaRecorder || !$("graph").captureStream) return Promise.reject(new Error("this browser cannot record video"));
    if (state.time.mode === "all") { state.time.mode = "cum"; $("tMode").value = "cum"; applyTime(); }
    recording = true;
    const canvas = $("graph");
    const stream = canvas.captureStream(25);
    const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find(t => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, {mimeType: type, videoBitsPerSecond: 4e6});
    const chunks = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    graph.caption = basisLines().slice(0, 3).join("\n") + "\nA year with no surviving account is a gap in the evidence, not an absence of trade.";
    graph.fit();
    const repaint = setInterval(() => graph.draw(), 80);
    setStatus("Recording the timeline…", true);
    return new Promise(resolve => {
        recorder.onstop = () => {
            clearInterval(repaint);
            graph.caption = null;
            graph.fit();
            recording = false;
            NetExport.download(stem + (type.includes("mp4") ? ".mp4" : ".webm"), new Blob(chunks, {type}));
            setStatus("Video saved.");
            resolve();
        };
        recorder.start();
        // about half a second a step, but never a film of more than a minute or so
        state.time.year = timeRange[0];
        play(() => recorder.stop(), Math.max(200, Math.min(600, 60000 / frames().length)));
    });
}

// ---------------------------------------------------------------- wiring

function fillLists() {
    concepts = new Map(info.concepts.map(([k, label, n]) => [k, [label, n]]));
    conceptByText = new Map();
    const seen = new Map();
    for (const [k, label] of info.concepts) seen.set(label, (seen.get(label) || 0) + 1);
    $("dlConcepts").replaceChildren(...info.concepts.filter(c => c[2]).map(([k, label, n]) => {
        const text = seen.get(label) > 1 ? `${label} [${k}]` : label;
        conceptByText.set(text.toLowerCase(), k);
        if (!conceptByText.has(label.toLowerCase())) conceptByText.set(label.toLowerCase(), k);
        return el("option", {value: text}, plural(n, "cargo"));
    }));
    $("dlGroups").replaceChildren(...info.groups.map(g => el("option", {value: g})));
    $("dlPorts").replaceChildren(...info.ports.filter(p => p[1]).map(p => el("option", {value: p[0]}, plural(p[1], "cargo"))));
    $("dlAccounts").replaceChildren(...[...new Set(info.accounts.map(a => a.volume))].map(v => el("option", {value: v})));
    $("vTypes").append(...info.types.map(t => el("label", {}, el("input", {type: "checkbox", value: t}), " " + t)));
}

const loadState = s => task(async () => {
    adopt(s);
    controlsFromState();
    selection = null;
    suggestionsShown = false;
    $("suggestList").replaceChildren();
    $("weights").replaceChildren();
    $("sugFrom").value = $("sugTo").value = "";
    $("detail").replaceChildren(el("p", {class: "nw-note"}, "Click a name or a line in the network to see the ladings behind it."));
    graph.positions.clear();
    await refresh();
});

function wire() {
    for (const b of document.querySelectorAll(".nw-tabs button")) {
        b.addEventListener("click", () => {
            for (const x of document.querySelectorAll(".nw-tabs button")) x.classList.toggle("active", x === b);
            for (const p of document.querySelectorAll("[data-pane]")) p.hidden = p.dataset.pane !== b.dataset.tab;
        });
    }
    $("btnHelp").addEventListener("click", () => {
        $("help").hidden = !$("help").hidden;
        $("btnHelp").setAttribute("aria-expanded", String(!$("help").hidden));
    });
    $("btnApply").addEventListener("click", apply);
    for (const id of ["btnExample", "btnExample2"]) $(id).addEventListener("click", () => loadState(EXAMPLE()));
    $("btnNew").addEventListener("click", () => loadState(blankState()));
    $("btnSave").addEventListener("click", saveFile);
    $("btnOpen").addEventListener("click", () => $("fileOpen").click());
    $("fileOpen").addEventListener("change", e => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ""; });
    $("btnLink").addEventListener("click", () => {
        writeUrl();
        const done = () => setStatus(urlComplete ? "Link copied." : "Link copied, but without your decisions (too long): use Save to file.");
        (navigator.clipboard ? navigator.clipboard.writeText(location.href) : Promise.reject())
            .then(done, () => setStatus("Copy the address from the address bar."));
    });
    $("clusterName").addEventListener("change", e => { state.name = e.target.value; writeUrl(); renderBasis(); });
    $("notes").addEventListener("change", e => { state.notes = e.target.value; });
    let typing = null;
    $("addName").addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => task(runSearch), 250); });
    $("btnSuggest").addEventListener("click", () => task(runSuggest));
    listSources();
    document.querySelector('[data-tab="members"]').addEventListener("click", listSources);
    $("btnAddPeople").addEventListener("click", () => task(async () => {
        const v = $("peopleSource").value;
        const people = v === "table" ? PeopleSets.tableSelection() : (PeopleSets.get(v) || {}).people;
        if (people && people.length) await addPeople(people);
    }));
    $("btnToTable").addEventListener("click", membersToTable);

    for (const id of ["vProj", "vScope", "vLinks", "vWeight", "vFrom", "vTo", "vTypes", "vDirs", "vStatus", "vShip", "vCap", "vMin", "vMax", "vIsolates"]) {
        $(id).addEventListener("change", () => {
            // size-corrected weights are mostly below 1: do not let the old floor hide them
            if (id === "vWeight") $("vMin").value = $("vWeight").value === "size" ? 0 : 1;
            viewChanged();
        });
    }
    $("lSize").addEventListener("change", e => { state.look.size = graph.sizeBy = e.target.value; graph.applyWindow(); graph.draw(); writeUrl(); });
    $("lColour").addEventListener("change", e => { state.look.colour = graph.colourBy = e.target.value; graph.draw(); writeUrl(); });
    for (const id of ["lCharge", "lDistance"]) $(id).addEventListener("change", () => {
        state.look.charge = +$("lCharge").value;
        state.look.distance = +$("lDistance").value;
        graph.setForces(state.look.charge, state.look.distance);
        writeUrl();
    });
    $("btnPause").addEventListener("click", () => {
        graph.setPaused(!graph.paused);
        $("btnPause").textContent = graph.paused ? "Resume layout" : "Pause layout";
    });
    $("btnRelayout").addEventListener("click", () => graph.relayout(true));
    $("btnUnpin").addEventListener("click", () => graph.unpin());
    $("btnFit").addEventListener("click", () => { graph.userMoved = false; graph.fit(); });

    $("tMode").addEventListener("change", e => {
        stopPlaying();
        state.time.mode = e.target.value;
        state.time.year = timeRange[0];
        $("tYear").value = state.time.year;
        applyTime();
        writeUrl();
    });
    $("tYear").addEventListener("input", e => { stopPlaying(); stepYear(+e.target.value); });
    $("tYear").addEventListener("change", writeUrl);
    $("btnPlay").addEventListener("click", () => playing ? stopPlaying() : play());
    $("coverage").addEventListener("click", e => {
        if (state.time.mode === "all") { state.time.mode = "year"; $("tMode").value = "year"; }
        const y = 1378 + Math.floor(e.offsetX / ($("coverage").clientWidth / (1560 - 1378 + 1)));
        stopPlaying();
        stepYear(Math.max(timeRange[0], Math.min(timeRange[1], y)));
        writeUrl();
    });
    for (const b of document.querySelectorAll("[data-export]")) {
        b.addEventListener("click", () => task(() => exportAs(b.dataset.export)));
    }
    $("tables").addEventListener("toggle", renderTables);
    let resize = null;
    window.addEventListener("resize", () => { clearTimeout(resize); resize = setTimeout(() => { if (info) drawCoverage(graph.window); }, 150); });
}

task(async () => {
    graph = new NetGraph($("graph"), {node: id => showNode(id), edge: (a, b) => showEdge(a, b)});
    window.__network = {graph, state: () => state, net: () => net, cluster: () => cluster};   // for the headless checks
    wire();
    const hash = location.hash;
    info = await ask("init");
    fillLists();
    for (const id of ["btnExample", "btnExample2", "btnNew", "btnOpen", "btnSave", "btnLink", "btnApply", "btnSuggest",
        "btnAddPeople", "btnToTable"]) $(id).disabled = false;
    setStatus("");
    let saved = null;
    if (hash.startsWith("#v=")) {
        try {
            saved = JSON.parse(unb64(hash.slice(3)));
            const full = JSON.parse(sessionStorage.getItem("nw-full") || "null");
            if (full && full.hash === hash.slice(3)) saved = full.body;
        } catch (e) { setStatus("The address could not be read; starting afresh."); }
    }
    const sent = hash.startsWith("#set=") ? PeopleSets.get(hash.slice(5)) : null;
    if (hash.startsWith("#set=") && !sent) setStatus("That group of people is saved in another browser.");
    if (hash === "#example=cordovan") saved = EXAMPLE();
    if (sent) {
        await startFromSet(sent);
    } else if (saved) {
        adopt(saved);
        controlsFromState();
        await refresh();
    } else {
        controlsFromState();
        computeCoverage();
        drawCoverage(null);
        renderBasis();
    }
    document.body.dataset.ready = "1";
});
})();
