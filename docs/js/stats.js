/* docs/stats.html: charts the counter's daily totals (counter/worker.js).
 *
 * THREE STATES, and only these:
 *   live      the counter answered within TIMEOUT_MS
 *   snapshot  it did not; data/stats-snapshot.json (process/counter_snapshot.py) is shown,
 *             marked "as at <date>, collection has ended or the counter cannot be reached"
 *   no data   neither exists: a notice, never an error or a blank chart
 * Whatever goes wrong (network, 4xx, CORS, a changed shape) lands in the next state down.
 */
(function () {
    "use strict";
    var TIMEOUT_MS = 6000;
    var $ = function (id) { return document.getElementById(id); };
    var DATA = null, DAYS = 0, charts = {};

    function valid(d) {
        return d && Array.isArray(d.hits) && Array.isArray(d.dims) &&
            d.hits.every(function (r) { return Array.isArray(r) && r.length === 5; });
    }
    function getJson(url) {
        var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, TIMEOUT_MS);
        return fetch(url, {signal: ctl.signal, cache: "no-cache"})
            .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
            .then(function (d) { if (!valid(d)) throw new Error("unexpected shape"); return d; })
            .finally(function () { clearTimeout(t); });
    }

    function load() {
        var C = window.LCA_COUNTER || {}, why = "";
        var live = C.endpoint ? getJson(C.endpoint.replace(/\/$/, "") + "/stats") : Promise.reject(new Error("no counter is configured"));
        return live.then(function (d) { return {d: d, state: "live"}; }, function (e) {
            why = String(e && e.message || e);
            return getJson("data/stats-snapshot.json").then(function (d) { return {d: d, state: "snapshot", why: why}; },
                function () { return {d: null, state: "none", why: why}; });
        });
    }

    function status(state, d, why) {
        var b = $("stStatus"), w = $("stWhen");
        if (state === "live") { b.className = "badge bg-success"; b.textContent = "Live"; w.textContent = "as of " + d.generated.slice(0, 10); }
        else if (state === "snapshot") {
            b.className = "badge bg-warning text-dark"; b.textContent = "Saved copy";
            w.textContent = "as at " + d.generated.slice(0, 10) + ". The counter did not answer (" + why + "), so this is the last saved copy.";
        } else { b.className = "badge bg-secondary"; b.textContent = "No data"; w.textContent = ""; }
    }

    function sum(rows, f) { return rows.reduce(function (a, r) { return a + (f(r) ? r[4] : 0); }, 0); }
    function group(rows, key) {
        var m = {}; rows.forEach(function (r) { var k = key(r); m[k] = (m[k] || 0) + r[4]; });
        return Object.keys(m).map(function (k) { return [k, m[k]]; }).sort(function (a, b) { return b[1] - a[1]; });
    }
    function fmt(n) { return n.toLocaleString("en-GB"); }

    function draw(id, cfg) {
        if (charts[id]) charts[id].destroy();
        if (typeof Chart === "undefined") return;
        charts[id] = new Chart($(id), cfg);
    }
    function bar(id, pairs, colour) {
        draw(id, {type: "bar", data: {labels: pairs.map(function (p) { return p[0]; }),
            datasets: [{data: pairs.map(function (p) { return p[1]; }), backgroundColor: colour}]},
            options: {indexAxis: "y", responsive: true, maintainAspectRatio: false, plugins: {legend: {display: false}}}});
    }
    function rows(tbody, pairs) {
        tbody.textContent = "";
        if (!pairs.length) { var tr0 = document.createElement("tr"), td0 = document.createElement("td");
            td0.className = "text-muted"; td0.textContent = "none recorded"; tr0.appendChild(td0); tbody.appendChild(tr0); return; }
        pairs.slice(0, 12).forEach(function (p) {
            var tr = document.createElement("tr"), a = document.createElement("td"), b = document.createElement("td");
            a.textContent = p[0]; b.textContent = fmt(p[1]); b.className = "num";
            tr.appendChild(a); tr.appendChild(b); tbody.appendChild(tr);
        });
    }

    function since() {
        if (!DAYS) return "";
        return new Date(Date.now() - DAYS * 864e5).toISOString().slice(0, 10);
    }
    function render() {
        var s = since();
        var hits = DATA.hits.filter(function (r) { return r[0] >= s; });
        var dims = DATA.dims.filter(function (r) { return r[0] >= s; });
        var views = hits.filter(function (r) { return r[2] === "view"; });
        var tabs = hits.filter(function (r) { return r[2] === "tab"; });
        var dls = hits.filter(function (r) { return r[2] === "download"; });
        $("stViews").textContent = fmt(sum(views, function () { return true; }));
        $("stTabs").textContent = fmt(sum(tabs, function () { return true; }));
        $("stDls").textContent = fmt(sum(dls, function () { return true; }));

        var days = {};
        hits.forEach(function (r) { if (r[2] !== "tab") (days[r[0]] = days[r[0]] || {v: 0, d: 0})[r[2] === "view" ? "v" : "d"] += r[4]; });
        var keys = Object.keys(days).sort();
        draw("chDaily", {type: "bar", data: {labels: keys, datasets: [
            {label: "Page views", data: keys.map(function (k) { return days[k].v; }), backgroundColor: "#0d6efd"},
            {label: "Downloads", data: keys.map(function (k) { return days[k].d; }), backgroundColor: "#198754"}]},
            options: {responsive: true, maintainAspectRatio: false, scales: {x: {stacked: true}, y: {stacked: true, beginAtZero: true}}}});
        bar("chPages", group(views, function (r) { return r[1]; }), "#0d6efd");
        bar("chTabs", group(tabs, function (r) { return r[3]; }), "#6f42c1");
        bar("chDls", group(dls, function (r) { return r[3]; }), "#198754");
        function dim(name) {   // dims rows are [day, dim, value, n]; group() wants n at [4]
            return dims.filter(function (r) { return r[1] === name; }).map(function (r) { return [r[0], r[1], r[2], r[2], r[3]]; });
        }
        rows($("stRefs"), group(dim("ref"), function (r) { return r[2]; }));
        rows($("stCountries"), group(dim("country"), function (r) { return r[2]; }));
    }

    function csv() {
        var out = ["day,page,kind,name,count"];
        DATA.hits.forEach(function (r) { out.push(r.join(",")); });
        var a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([out.join("\n") + "\n"], {type: "text/csv"}));
        a.download = "lca-site-use.csv";
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    }

    function show(res) {
        status(res.state, res.d || {}, res.why);
        if (!res.d || !res.d.hits.length) {
            $("stBody").style.display = "none"; $("stNoData").style.display = "block";
            $("stNoDataWhy").textContent = res.d ? " The counter is reachable but has recorded nothing yet." : (res.why ? " (" + res.why + ".)" : "");
            return;
        }
        DATA = res.d;
        $("stRange").addEventListener("click", function (e) {
            var b = e.target.closest("button"); if (!b) return;
            [].forEach.call($("stRange").children, function (x) { x.classList.toggle("active", x === b); });
            DAYS = parseInt(b.dataset.days, 10); render();
        });
        $("stCsv").addEventListener("click", csv);
        render();
    }

    window.addEventListener("load", function () { load().then(show); });
})();
