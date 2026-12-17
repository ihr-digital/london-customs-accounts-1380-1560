// network-export.js: file formats for network.html (GEXF with year spells, CSV).

(function () {
"use strict";

const STATUS_NAMES = ["denizen", "alien", "hanse", "spanish"];
const statuses = mask => STATUS_NAMES.filter((_, i) => mask & (1 << i)).join("; ");

const xml = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function csv(columns, rows) {
    const cell = v => {
        let s = v === null || v === undefined ? "" : String(v);
        // a leading = + @ would be run as a formula by a spreadsheet
        if (typeof v === "string" && /^[=+@\t]/.test(s)) s = "'" + s;
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return [columns, ...rows].map(r => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

// consecutive years -> [[first, last], ...]
function runs(years) {
    const out = [];
    for (const y of years) {
        const last = out[out.length - 1];
        if (last && y === last[1] + 1) last[1] = y;
        else if (!last || y > last[1]) out.push([y, y]);
    }
    return out;
}

// The years in which a link exists. For two shipmasters: years in which one merchant used
// both; if that never happened, the first year by which some merchant had used both.
function edgeYears(e, proj) {
    const years = new Set();
    if (proj !== "ss") {
        for (const [y] of e.ev) if (y) years.add(y);
        return {years: [...years].sort((a, b) => a - b), neverSameYear: false};
    }
    let first = 0;
    for (const x of e.ev) {
        for (const y of x.a) if (x.b.includes(y)) years.add(y);
        if (x.a.length && x.b.length) {
            const y = Math.max(x.a[0], x.b[0]);
            if (!first || y < first) first = y;
        }
    }
    if (!years.size && first) return {years: [first], neverSameYear: true};
    return {years: [...years].sort((a, b) => a - b), neverSameYear: false};
}

const spells = years => years.length
    ? "<spells>" + runs(years).map(([a, b]) => `<spell start="${a}-01-01" end="${b}-12-31"/>`).join("") + "</spells>"
    : "";

const NODE_ATTRS = [
    ["role", "string"], ["cluster_member", "boolean"], ["stated_status", "string"], ["ladings", "integer"],
    ["degree", "integer"], ["weighted_degree", "double"], ["betweenness", "double"],
    ["component", "integer"], ["detected_group", "integer"],
];
const nodeValues = n => [n.role, n.member, statuses(n.status), n.ladings, n.degree,
    +n.weighted.toFixed(4), +n.betweenness.toFixed(6), n.component + 1, n.community + 1];

// graph: a NetGraph (for positions, colours and measures)
function gexf(graph, about) {
    const proj = graph.proj;
    const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
    const out = ['<?xml version="1.0" encoding="UTF-8"?>',
        '<gexf xmlns="http://gexf.net/1.3" xmlns:viz="http://gexf.net/1.3/viz" version="1.3">',
        `<meta lastmodifieddate="${new Date().toISOString().slice(0, 10)}"><creator>London Customs Accounts, Networks page</creator><description>${xml(about)}</description></meta>`,
        '<graph mode="dynamic" defaultedgetype="undirected" timeformat="date" timerepresentation="interval">',
        '<attributes class="node">',
        ...NODE_ATTRS.map(([name, type], i) => `<attribute id="${i}" title="${name}" type="${type}"/>`),
        "</attributes>",
        '<attributes class="edge"><attribute id="0" title="shared" type="integer"/><attribute id="1" title="never_in_the_same_year" type="boolean"/></attributes>',
        "<nodes>"];
    for (const n of graph.nodes) {
        const [r, g, b] = hex(graph.colour(n));
        out.push(`<node id="${xml(n.id)}" label="${xml(n.label)}"><attvalues>` +
            nodeValues(n).map((v, i) => `<attvalue for="${i}" value="${xml(v)}"/>`).join("") +
            `</attvalues>${spells(n.years)}<viz:color r="${r}" g="${g}" b="${b}"/>` +
            `<viz:position x="${n.x.toFixed(2)}" y="${(-n.y).toFixed(2)}" z="0"/><viz:size value="${graph.radius(n).toFixed(2)}"/></node>`);
    }
    out.push("</nodes>", "<edges>");
    graph.edges.forEach((e, i) => {
        const t = edgeYears(e, proj);
        out.push(`<edge id="${i}" source="${xml(e.a)}" target="${xml(e.b)}" weight="${+e.w.toFixed(4)}">` +
            `<attvalues><attvalue for="0" value="${e.n}"/><attvalue for="1" value="${t.neverSameYear}"/></attvalues>${spells(t.years)}</edge>`);
    });
    out.push("</edges>", "</graph>", "</gexf>", "");
    return out.join("\n");
}

function nodesCsv(graph, about) {
    const cols = ["Id", "Label", ...NODE_ATTRS.map(a => a[0]), "first_year", "last_year", "about_this_export"];
    return csv(cols, graph.nodes.map((n, i) => [n.id, n.label, ...nodeValues(n),
        n.years[0] || "", n.years[n.years.length - 1] || "", i ? "" : about]));
}

function edgesCsv(graph, about) {
    const cols = ["Source", "Target", "Type", "Weight", "shared", "source_label", "target_label", "years", "about_this_export"];
    return csv(cols, graph.edges.map((e, i) => [e.a, e.b, "Undirected", +e.w.toFixed(4), e.n,
        graph.byId.get(e.a).label, graph.byId.get(e.b).label, edgeYears(e, graph.proj).years.join(";"), i ? "" : about]));
}

function download(name, content, type) {
    const blob = content instanceof Blob ? content : new Blob([content], {type: type + ";charset=utf-8"});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

window.NetExport = {csv, gexf, nodesCsv, edgesCsv, edgeYears, download};
})();
