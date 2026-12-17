// chart_view.js
//
// The Chart tab: the overview. How many ladings in the Table's selection fall in each
// period, customs type by customs type, set against the periods for which an account of
// that type survives at all, and against the enrolled national totals. Its first job is
// to show WHERE THERE IS NO EVIDENCE, so three things must never look alike:
//
//   no surviving account        hatched, no baseline: nothing can be said
//   account, nothing selected   a dark rule along the baseline: a real zero
//   account covers only part    the coverage strip under the panel, in light blue
//
// Breakdowns by goods, value, merchants and so on are the Analysis tab's, not this one's.
//
// Inputs: the Table's filtered ladings (handed over by renderTable), the account periods
// and lading dates of docs/data/analysis/{meta,ladings}.json.gz (built by
// process/build_tables.py; the chart degrades to counts alone without them), and the
// enrolled figures as compiled, docs/data/enrolled/MGG_Enrolled_Customs_annual.json
// (process/enrolled_series.py), which keeps the spreadsheet's blanks as blanks.
//
// One self-contained SVG with presentation attributes only, so the SVG and PNG
// downloads look like the screen.

const ChartView = (() => {
    const NS = "http://www.w3.org/2000/svg";
    const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";
    const INK = "#191919", MUTED = "#5f5f5f", GRID = "#e6e6e6", AXIS = "#c4c4c4";
    // Reference palette (dataviz skill). Bars are slot 1; the enrolled lines take
    // orange, aqua and violet, which validate as a set on every pair (light surface).
    const BAR = "#257de0", GHOST = "#d3d9e1";
    const RUG = {full: "#767676", part: "#a9cbf3", outside: "#a9cbf3", none: "#ececec"};
    const LINE = {denizen: "#f47230", hanse: "#00b894", alien: "#6a4ce2"};
    const DAY = 86400000;
    const MICH = {month: 8, day: 29};       // the enrolled accounts' year, whatever is chosen

    const S = {rows: null, held: 0, zoom: null, cursor: null, token: 0, renders: 0, busy: false, dirty: true};
    let A = null, aError = null, E = null, eError = null, loading = null, M = null, uid = 0;

    // ── dates as day ordinals (proleptic, UTC; the same arithmetic as AnalysisData) ──
    const ord = (y, m0, d) => Math.round(Date.UTC(y, m0, d) / DAY);          // m0: 0-based month
    const fromInt = n => n ? ord(Math.floor(n / 10000), (Math.floor(n / 100) % 100 || 1) - 1, n % 100 || 1) : null;
    const fromIso = s => (!s || typeof s !== "string" || s.startsWith("0000") || !/^\d{4}-\d\d/.test(s)) ? null
        : ord(+s.slice(0, 4), (+s.slice(5, 7) || 1) - 1, +s.slice(8, 10) || 1);
    const iso = o => new Date(o * DAY).toISOString().slice(0, 10);
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const dm = o => { const d = new Date(o * DAY); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };
    const yearOf = o => new Date(o * DAY).getUTCFullYear();

    function boundary(y, k, step, s) {          // start of period k of the accounting year from y
        const m = s.month + k * step, yy = y + Math.floor(m / 12), mm = m % 12;
        const dim = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
        return ord(yy, mm, Math.min(s.day, dim));
    }

    const startInfo = () => accountingYears[$("#dateStart").val()] || accountingYears.mich;
    const period = () => $("#period").val() || "year";
    const isJan1 = s => s.month === 0 && s.day === 1;
    const yearLabel = (y, s) => isJan1(s) ? String(y) : `${y}–${String((y + 1) % 100).padStart(2, "0")}`;

    function makeBins(lo, hi) {
        const s = startInfo(), step = {year: 12, quarter: 3, month: 1}[period()], per = 12 / step;
        const out = [];
        for (let y = yearOf(lo) - 1; y <= yearOf(hi) + 1; y++) {
            for (let k = 0; k < per; k++) {
                const from = boundary(y, k, step, s), to = boundary(y, k + 1, step, s);
                if (to <= lo || from >= hi) continue;
                const name = per === 1 ? yearLabel(y, s) : per === 4 ? `${yearLabel(y, s)} Q${k + 1}`
                    : `${dm(from)} – ${dm(to - 1)} ${yearOf(to - 1)}`;
                out.push({from, to, y, k, label: name});
            }
        }
        return out;
    }

    function binAt(bins, o) {                   // last bin whose start is <= o
        let lo = 0, hi = bins.length - 1;
        if (!bins.length || o < bins[0].from) return -1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (bins[mid].from <= o) lo = mid; else hi = mid - 1;
        }
        return o < bins[lo].to ? lo : -1;
    }

    // ── loading ─────────────────────────────────────────────────────────────
    function load() {
        if (!loading) {
            loading = Promise.all([
                Promise.all(["meta", "ladings"].map(n =>
                    _fetchGzippedJson(`data/analysis/${n}.json.gz`, {revalidate: true})))
                    .then(([meta, lad]) => {
                        if (meta.stamp !== lad.stamp) throw new Error("the account files come from different builds");
                        A = {meta, lad, index: new Map(lad.id.map((id, i) => [id, i]))};
                    })
                    .catch(e => { A = null; aError = String(e && e.message || e); }),
                fetch("data/enrolled/MGG_Enrolled_Customs_annual.json", {cache: "no-cache"})
                    .then(r => { if (!r.ok) throw new Error(`enrolled figures: ${r.status}`); return r.json(); })
                    .then(j => { E = j; })
                    .catch(e => { E = null; eError = String(e && e.message || e); }),
            ]);
        }
        return loading;
    }

    // ── the model (independent of zoom and width) ───────────────────────────
    function compute(rows) {
        const fs = filterState;
        const typeList = customsTypes.filter(t => visibleTypes.has(t.short));
        const types = new Set(typeList.map(t => t.short));
        const showIn = fs.import !== false, showOut = fs.export !== false;
        const yr = (fs.yearRange && fs.yearRange.length === 2) ? fs.yearRange : globalRange;
        const lo = ord(yr[0], MICH.month, MICH.day), hi = ord(yr[1] + 1, MICH.month, MICH.day);
        const T = new Map(typeList.map(t => [t.short, {type: t, accounts: new Set(), all: [], sel: [],
            days: new Uint8Array(Math.max(0, hi - lo))}]));

        // the comparison set: every lading of the ticked types, directions and years
        if (A) {
            const {meta, lad} = A;
            for (let l = 0; l < lad.n; l++) {
                const tt = T.get(meta.types[lad.type[l]]);
                if (!tt) continue;
                const dir = meta.directions[lad.dir[l]];
                if (!(dir === "export" ? showOut : dir === "import" ? showIn : showIn && showOut)) continue;
                const y = lad.mich_year[l];
                if (y && (y < yr[0] || y > yr[1])) continue;
                tt.accounts.add(lad.account[l]);
                const d = fromInt(lad.date[l]);
                if (d !== null) tt.all.push(d);
            }
            for (const tt of T.values()) {
                for (const a of tt.accounts) {
                    const acc = meta.accounts[a];
                    if (!acc.from || !acc.to) continue;
                    const f = Math.max(fromIso(acc.from), lo), t = Math.min(fromIso(acc.to), hi - 1);
                    for (let d = f; d <= t; d++) tt.days[d - lo] = 1;
                }
            }
        }

        // the selection
        let undated = 0, total = 0, loose = 0;
        for (const v of rows) {
            const tt = T.get(v.customs_type);
            if (!tt) continue;
            total++;
            const l = A ? A.index.get(v.lading_id) : undefined;
            let d0 = null, d1 = null;
            if (l !== undefined) { d0 = fromInt(A.lad.date[l]); d1 = fromInt(A.lad.date_end[l]) ?? d0; }
            if (d0 === null) { d0 = fromIso(v.primary_date); d1 = d0; }
            if (d0 === null) { undated++; continue; }
            tt.sel.push([d0, d1 ?? d0, v.lading_id]);
        }

        // the extent: wherever there is an account or a lading, within the chosen years
        let x0 = Infinity, x1 = -Infinity;
        for (const tt of T.values()) {
            const first = tt.days.indexOf(1), last = tt.days.lastIndexOf(1);
            if (first >= 0) { x0 = Math.min(x0, lo + first); x1 = Math.max(x1, lo + last + 1); }
            for (const [d0, d1] of tt.sel) { x0 = Math.min(x0, d0); x1 = Math.max(x1, d1 + 1); }
        }
        if (!(x0 < x1)) { x0 = lo; x1 = hi; }
        const bins = makeBins(x0, x1);
        const n = bins.length;
        const panels = [];
        for (const tt of T.values()) {
            const P = {short: tt.type.short, label: tt.type.label, colour: tt.type.colour,
                sel: new Int32Array(n), loose: new Int32Array(n), all: new Int32Array(n), cov: new Float64Array(n),
                state: new Array(n), accounts: tt.accounts, ladings: 0};
            for (const [d0, d1] of tt.sel) {
                const i = binAt(bins, d0);
                if (i < 0) continue;
                P.sel[i]++;
                P.ladings++;
                if (d1 >= bins[i].to) { P.loose[i]++; loose++; }
            }
            for (const d of tt.all) { const i = binAt(bins, d); if (i >= 0) P.all[i]++; }
            bins.forEach((b, i) => {
                let c = 0;
                for (let d = Math.max(b.from, lo); d < Math.min(b.to, hi); d++) c += tt.days[d - lo];
                // An account "to 29 Sept." shares its last day with the next year, which is
                // not evidence about that year: a single covered day is not coverage.
                P.cov[i] = c > 1 ? c / (b.to - b.from) : 0;
                P.state[i] = !A ? "unknown"
                    : P.cov[i] > 0 ? (P.cov[i] >= 0.97 ? "full" : "part")
                        : (P.sel[i] || P.all[i]) ? "outside" : "none";
            });
            panels.push(P);
        }
        const narrowed = A ? panels.some(P => P.all.some((v, i) => v !== P.sel[i])) : false;
        return {bins, panels, x0, x1, total, undated, loose, narrowed, lo, hi};
    }

    // ── SVG helpers ─────────────────────────────────────────────────────────
    function el(tag, attrs = {}, parent = null) {
        const node = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) node.setAttribute(k, v);
        if (parent) parent.appendChild(node);
        return node;
    }

    function text(parent, x, y, s, attrs = {}) {
        const t = el("text", {x, y, "font-family": FONT, "font-size": 11, fill: MUTED, ...attrs}, parent);
        t.textContent = s;
        return t;
    }

    const esc = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const fmt = n => (n == null || Number.isNaN(n)) ? "" : n.toLocaleString("en-GB", {maximumFractionDigits: 1});
    const compact = n => n >= 1e4 ? fmt(Math.round(n / 100) / 10) + "k" : fmt(n);
    const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;

    function niceMax(v) {
        if (!(v > 0)) return 1;
        const p = Math.pow(10, Math.floor(Math.log10(v)));
        for (const m of [1, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (v <= m * p) return Math.max(1, m * p);
        return 10 * p;
    }

    function hatch(defs) {
        const id = "chHatch" + (++uid);
        const p = el("pattern", {id, patternUnits: "userSpaceOnUse", width: 6, height: 6,
            patternTransform: "rotate(45)"}, defs);
        el("rect", {width: 6, height: 6, fill: "#f6f6f6"}, p);
        el("line", {x1: 0, y1: 0, x2: 0, y2: 6, stroke: "#c8c8c8", "stroke-width": 1.6}, p);
        return `url(#${id})`;
    }

    // Consecutive indices for which test(i) holds, as [first, last] runs.
    function runs(n, test) {
        const out = [];
        for (let i = 0; i < n; i++) {
            if (!test(i)) continue;
            let j = i;
            while (j + 1 < n && test(j + 1)) j++;
            out.push([i, j]);
            i = j;
        }
        return out;
    }

    function legend(svg, items, width, y0) {
        let x = 0, row = 0;
        for (const it of items) {
            const w = 26 + it.label.length * 6.1;
            if (x + w > width && x > 0) { x = 0; row++; }
            const cy = y0 + row * 18 + 9;
            if (it.kind === "line") el("line", {x1: x, x2: x + 14, y1: cy, y2: cy, stroke: it.color, "stroke-width": 2,
                "stroke-linecap": "round"}, svg);
            else if (it.kind === "rule") el("rect", {x, y: cy - 1.5, width: 14, height: 3, fill: it.color}, svg);
            else if (it.kind === "rug") el("rect", {x, y: cy - 2, width: 14, height: 4, fill: it.color}, svg);
            else el("rect", {x, y: cy - 5, width: 14, height: 10, rx: 2, fill: it.color,
                stroke: it.stroke || "none"}, svg);
            text(svg, x + 19, cy + 4, it.label, {fill: INK});
            x += w;
        }
        return (row + 1) * 18 + 4;
    }

    function legendHeight(items, width) {
        let x = 0, row = 0;
        for (const it of items) {
            const w = 26 + it.label.length * 6.1;
            if (x + w > width && x > 0) { x = 0; row++; }
            x += w;
        }
        return (row + 1) * 18 + 4;
    }

    // ── drawing ─────────────────────────────────────────────────────────────
    function view() {
        const z = S.zoom;
        if (z && z[0] < M.x1 && z[1] > M.x0) return [Math.max(z[0], M.x0), Math.min(z[1], M.x1)];
        S.zoom = null;
        return [M.x0, M.x1];
    }

    function draw() {
        const host = document.getElementById("chChart");
        host.innerHTML = "";
        hideTip();
        const width = Math.max(300, Math.floor(host.clientWidth || 800));
        const narrow = width < 560;
        const left = narrow ? 38 : 48, right = 10, iw = width - left - right;
        const [v0, v1] = view();
        const bins = M.bins;
        const vis = [];
        bins.forEach((b, i) => { if (b.to > v0 && b.from < v1) vis.push(i); });
        const sx = o => left + (Math.min(Math.max(o, v0), v1) - v0) / (v1 - v0) * iw;
        const s = startInfo();

        const coverage = !!A;
        const items = [{label: "ladings in the selection", color: BAR}];
        if (M.loose) items.push({label: "of which dated only to a span", color: BAR + "73"});
        if (S.ghost && M.narrowed) items.push({label: "all surviving ladings of the type", color: GHOST});
        if (coverage) {
            items.push({label: "an account survives, nothing in the selection", color: INK, kind: "rule"},
                {label: "no surviving account", color: "url(#H)", stroke: "#b8b8b8", hatch: true},
                {label: "strip: period covered", color: RUG.full, kind: "rug"},
                {label: "covered in part", color: RUG.part, kind: "rug"});
        }
        const legendH = legendHeight(items, width);
        const ph = narrow ? 72 : 92, titleH = narrow ? 34 : 20, eTitleH = 20, rugH = 8, panelGap = 12, axisH = 22;
        const typeH = M.panels.length * (titleH + ph + rugH + panelGap);
        const series = E ? E.series : [];
        const commodities = [...new Set(series.map(se => se.commodity))];
        const enrolledHeadH = E ? 44 : 0;
        const legendE = series.length ? [...new Map(series.map(se => [se.label.toLowerCase(),
            {label: se.label, color: LINE[se.label.toLowerCase()], kind: "line"}])).values()]
            .concat([{label: "no enrolled figure", color: "url(#H)", stroke: "#b8b8b8", hatch: true}]) : [];
        const legendEH = E ? legendHeight(legendE, width) : 0;
        const enrolledH = E ? enrolledHeadH + legendEH + commodities.length * (eTitleH + ph + panelGap) : 0;
        const height = legendH + 6 + typeH + axisH + enrolledH + (E ? axisH : 0);

        const svg = el("svg", {width, height, viewBox: `0 0 ${width} ${height}`, xmlns: NS, role: "group",
            "aria-label": "Ladings in the selection by period and customs type, with surviving accounts "
                + "and the enrolled totals"});
        svg.style.maxWidth = "100%";
        svg.style.height = "auto";
        svg.style.touchAction = "pan-y";
        const defs = el("defs", {}, svg);
        const H = hatch(defs);
        el("rect", {width, height, fill: "#ffffff"}, svg);
        // legend, with the hatch swatch pointed at the real pattern
        for (const it of items.concat(legendE)) if (it.hatch) it.color = H;
        legend(svg, items, width, 0);

        // year ticks at the start of each accounting year (the chosen one)
        const yrs = (v1 - v0) / 365.25;
        const every = [1, 2, 5, 10, 20, 25, 50, 100].find(k => k / yrs * iw >= (narrow ? 34 : 40)) || 100;
        const ticks = [];
        for (let y = yearOf(v0) - 1; y <= yearOf(v1) + 1; y++) {
            if (y % every) continue;
            const o = ord(y, s.month, s.day);
            if (o >= v0 && o <= v1) ticks.push([o, y]);
        }
        const minor = vis.length > 1 && iw / vis.length >= 7 && every === 1;
        const axis = (g, y) => {
            el("line", {x1: left, x2: left + iw, y1: y, y2: y, stroke: AXIS}, g);
            let last = -99;
            for (const [o, yv] of ticks) {
                const x = sx(o);
                el("line", {x1: x, x2: x, y1: y, y2: y + 4, stroke: AXIS}, g);
                if (x - last < 30) continue;
                last = x;
                text(g, x, y + 15, yv, {"text-anchor": "middle", "font-size": 10});
            }
            if (minor) for (const i of vis) el("line", {x1: sx(bins[i].from), x2: sx(bins[i].from), y1: y,
                y2: y + 2, stroke: AXIS}, g);
        };
        const gridlines = (g, top, max, fmtY) => {
            for (const f of [0.5, 1]) {
                const y = top + ph - f * ph;
                el("line", {x1: left, x2: left + iw, y1: y, y2: y, stroke: GRID}, g);
                text(g, left - 4, y + 4, fmtY(max * f), {"text-anchor": "end", "font-size": 10});
            }
            text(g, left - 4, top + ph + 4, "0", {"text-anchor": "end", "font-size": 10});
        };

        // ── one panel per ticked customs type ──
        let y = legendH + 6;
        const hits = [];
        M.panels.forEach(P => {
            const g = el("g", {class: "ch-panel", "data-type": P.short}, svg);
            const top = y + titleH;
            el("rect", {x: 0, y: y + 4, width: 10, height: 10, rx: 2, fill: P.colour}, g);
            text(g, 15, y + 13, P.label, {"font-size": 12, "font-weight": 600, fill: INK});
            const inView = vis.reduce((a, i) => a + P.sel[i], 0);
            const covered = vis.filter(i => P.cov[i] > 0).length;
            const unit = {year: "years", quarter: "quarters", month: "months"}[period()];
            const summary = coverage ? `${plural(inView, "lading", "ladings")} · an account survives for `
                + `${fmt(covered)} of ${fmt(vis.length)} ${unit}` : plural(inView, "lading", "ladings");
            // beside the title where there is room, under it where there is not
            text(g, narrow ? 15 : width - right, narrow ? y + 28 : y + 13, summary,
                {"text-anchor": narrow ? "start" : "end", "font-size": 11, class: "ch-summary"});
            const showGhost = S.ghost && M.narrowed;
            const max = niceMax(Math.max(0, ...vis.map(i => showGhost ? Math.max(P.all[i], P.sel[i]) : P.sel[i])));
            const sy = v => top + ph - (v / max) * ph;
            gridlines(g, top, max, compact);
            el("line", {x1: left, x2: left + iw, y1: top + ph, y2: top + ph, stroke: AXIS}, g);
            // no surviving account: hatched over the whole height, covering the baseline
            const nv = vis.length;
            for (const [a, b] of runs(nv, k => P.state[vis[k]] === "none")) {
                const x = sx(bins[vis[a]].from), x2 = sx(bins[vis[b]].to);
                el("rect", {x, y: top, width: Math.max(0.6, x2 - x), height: ph + 1, fill: H, class: "ch-gap",
                    "data-from": iso(bins[vis[a]].from), "data-to": iso(bins[vis[b]].to - 1)}, g);
            }
            const bw = k => sx(bins[vis[k]].to) - sx(bins[vis[k]].from);
            for (let k = 0; k < nv; k++) {
                const i = vis[k], w = bw(k);
                const barW = Math.max(0.8, Math.min(24, w - (w > 4 ? 2 : 0)));
                const x = sx(bins[i].from) + (w - barW) / 2;
                if (showGhost && P.all[i]) {
                    const h = Math.max(1, top + ph - sy(P.all[i]));
                    el("rect", {x, y: top + ph - h, width: barW, height: h, fill: GHOST, class: "ch-ghost",
                        "data-i": i, "data-v": P.all[i]}, g);
                }
                if (!P.sel[i]) continue;
                const h = Math.max(1, top + ph - sy(P.sel[i]));
                const attrs = {fill: BAR, class: "ch-bar", "data-i": i, "data-from": iso(bins[i].from),
                    "data-v": P.sel[i]};
                if (barW >= 6 && h >= 4) {
                    el("path", {d: `M${x},${top + ph}v${-(h - 3)}q0,-3 3,-3h${barW - 6}q3,0 3,3v${h - 3}z`, ...attrs}, g);
                } else el("rect", {x, y: top + ph - h, width: barW, height: h, ...attrs}, g);
                if (P.loose[i]) {
                    const lh = Math.max(1, h * P.loose[i] / P.sel[i]);
                    el("rect", {x, y: top + ph - h, width: barW, height: Math.min(h, lh), fill: "#ffffff",
                        "fill-opacity": 0.55, class: "ch-loose", "data-i": i, "data-v": P.loose[i]}, g);
                }
            }
            // a real zero: an account covers (some of) the period and nothing in it is selected
            if (coverage) {
                for (const [a, b] of runs(nv, k => P.cov[vis[k]] > 0 && !P.sel[vis[k]])) {
                    const x = sx(bins[vis[a]].from), x2 = sx(bins[vis[b]].to);
                    el("rect", {x: x + (x2 - x > 3 ? 0.5 : 0), y: top + ph - 1.5,
                        width: Math.max(1, x2 - x - (x2 - x > 3 ? 1 : 0)), height: 3, fill: INK, class: "ch-zero",
                        "data-from": iso(bins[vis[a]].from), "data-to": iso(bins[vis[b]].to - 1)}, g);
                }
                // coverage strip
                for (const st of ["full", "part", "outside", "none"]) {
                    for (const [a, b] of runs(nv, k => P.state[vis[k]] === st)) {
                        const x = sx(bins[vis[a]].from), x2 = sx(bins[vis[b]].to);
                        el("rect", {x, y: top + ph + 3, width: Math.max(0.6, x2 - x - (b === a && x2 - x > 4 ? 1 : 0)),
                            height: 4, fill: RUG[st], class: "ch-rug", "data-state": st}, g);
                    }
                }
            }
            hits.push({g, kind: "type", P, top, bottom: top + ph + rugH, label: P.label});
            y = top + ph + rugH + panelGap;
        });
        axis(svg, y - panelGap + 2);
        y += axisH - panelGap + 6;

        // ── the enrolled figures ──
        if (E) {
            text(svg, 0, y + 14, narrow ? "Enrolled accounts: exports a year" : "Enrolled customs accounts: "
                + "exports a year, as compiled", {"font-size": 13,
                "font-weight": 600, fill: INK});
            const why = s.month === MICH.month && s.day === MICH.day ? "Years from Michaelmas"
                : "Years from Michaelmas, whatever start is chosen above";
            text(svg, 0, y + 32, narrow ? "A break in a line: no figure that year." : `${why}; a break in a line is `
                + "a year with no figure.", {"font-size": 11});
            y += enrolledHeadH;
            legend(svg, legendE, width, y);
            y += legendEH;
            const years = E.years.filter(r => {
                const f = ord(r.year, MICH.month, MICH.day), t = ord(r.year + 1, MICH.month, MICH.day);
                return t > v0 && f < v1;
            });
            for (const c of commodities) {
                const ser = series.filter(se => se.commodity === c);
                const g = el("g", {class: "ch-panel ch-enrolled", "data-commodity": c}, svg);
                const top = y + eTitleH;
                text(g, 0, y + 13, `${c[0].toUpperCase() + c.slice(1)} (${ser[0].unit})`, {"font-size": 12,
                    "font-weight": 600, fill: INK});
                const vals = years.flatMap(r => ser.map(se => r.values[se.key]).filter(v => v != null));
                const max = niceMax(Math.max(0, ...vals));
                const sy = v => top + ph - (v / max) * ph;
                gridlines(g, top, max, compact);
                el("line", {x1: left, x2: left + iw, y1: top + ph, y2: top + ph, stroke: AXIS}, g);
                const yf = r => ord(r.year, MICH.month, MICH.day), yt = r => ord(r.year + 1, MICH.month, MICH.day);
                for (const [a, b] of runs(years.length, k => ser.every(se => years[k].values[se.key] == null))) {
                    const x = sx(yf(years[a])), x2 = sx(yt(years[b]));
                    el("rect", {x, y: top, width: Math.max(0.6, x2 - x), height: ph + 1, fill: H, class: "ch-egap",
                        "data-from": years[a].year, "data-to": years[b].year}, g);
                }
                for (const se of ser) {
                    const color = LINE[se.label.toLowerCase()] || INK;
                    for (const [a, b] of runs(years.length, k => years[k].values[se.key] != null)) {
                        let d = "";
                        for (let k = a; k <= b; k++) {
                            const v = years[k].values[se.key], yy = sy(v);
                            d += (k === a ? `M${sx(yf(years[k]))},${yy}` : `V${yy}`) + `H${sx(yt(years[k]))}`;
                        }
                        el("path", {d, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round",
                            "stroke-linecap": "round", class: "ch-line", "data-series": se.key,
                            "data-from": years[a].year, "data-to": years[b].year}, g);
                        if (a === b || sx(yt(years[b])) - sx(yf(years[a])) < 5) {
                            el("circle", {cx: (sx(yf(years[a])) + sx(yt(years[b]))) / 2, cy: sy(years[a].values[se.key]),
                                r: 3.5, fill: color, stroke: "#ffffff", "stroke-width": 1.5, class: "ch-dot",
                                "data-series": se.key, "data-year": years[a].year}, g);
                        }
                    }
                }
                hits.push({g, kind: "enrolled", c, ser, years, top, bottom: top + ph, label: `Enrolled ${c}`});
                y = top + ph + panelGap;
            }
            axis(svg, y - panelGap + 2);
        }

        host.appendChild(svg);
        wire(svg, hits, {left, iw, v0, v1, vis, sx});
    }

    // ── tooltips, keyboard, drag-to-zoom ────────────────────────────────────
    let tip = null, live = null;
    function ensureTip() {
        if (tip) return;
        tip = document.createElement("div");
        tip.className = "ch-tip";
        tip.setAttribute("role", "tooltip");
        tip.hidden = true;
        document.body.appendChild(tip);
        live = document.createElement("div");
        live.className = "visually-hidden";
        live.setAttribute("aria-live", "polite");
        document.body.appendChild(live);
    }
    function showTip(html, x, y) {
        ensureTip();
        tip.innerHTML = html;
        tip.hidden = false;
        const w = tip.offsetWidth, h = tip.offsetHeight;
        tip.style.left = Math.min(Math.max(4, x + 14), window.innerWidth - w - 4) + "px";
        tip.style.top = Math.max(4, y + 16 + h > window.innerHeight ? y - h - 10 : y + 16) + "px";
    }
    function hideTip() { if (tip) tip.hidden = true; }

    function accountsIn(P, b) {
        if (!A) return [];
        const out = [];
        for (const a of P.accounts) {
            const acc = A.meta.accounts[a];
            if (acc.from && acc.to && fromIso(acc.from) < b.to && fromIso(acc.to) >= b.from) out.push(acc.id);
        }
        return out.sort();
    }

    function typeTip(P, i) {
        const b = M.bins[i];
        const lines = [`<strong>${esc(P.label)}</strong>, ${esc(b.label)}`,
            `<span class="ch-tip-dates">${iso(b.from)} to ${iso(b.to - 1)}</span>`];
        const st = P.state[i];
        if (st === "none") lines.push("<strong>No surviving account</strong> of this type: nothing can be said "
            + "about this period.");
        else {
            if (st === "full") lines.push("A surviving account covers the whole period.");
            else if (st === "part") lines.push(`Surviving accounts cover ${Math.max(1, Math.round(P.cov[i] * 100))}% `
                + "of the period.");
            else if (st === "outside") lines.push("Ladings dated outside the stated period of any surviving account.");
            else if (st === "unknown") lines.push("Account periods not loaded: a nought here may be a gap.");
            lines.push(P.sel[i] ? `<strong>${plural(P.sel[i], "lading", "ladings")}</strong> in the selection`
                + (P.loose[i] ? ` (${fmt(P.loose[i])} dated only to a span reaching beyond this period)` : "")
                : "<strong>No lading</strong> in the selection" + (st === "unknown" ? "" : " (a real nought)"));
            if (A && P.all[i] !== P.sel[i]) lines.push(`${plural(P.all[i], "lading", "ladings")} of this type survive `
                + "in all (the Table's types, directions and years only)");
            const acc = accountsIn(P, b);
            if (acc.length) lines.push(`Account${acc.length > 1 ? "s" : ""}: ${esc(acc.slice(0, 6).join(", "))}`
                + (acc.length > 6 ? ` and ${acc.length - 6} more` : ""));
        }
        return lines.join("<br>");
    }

    function enrolledTip(h, r) {
        const lines = [`<strong>Enrolled ${esc(h.c)}</strong>, Michaelmas ${r.year}–${String((r.year + 1) % 100)
            .padStart(2, "0")}`];
        for (const se of h.ser) {
            const v = r.values[se.key];
            lines.push(`<span class="ch-key" style="background:${LINE[se.label.toLowerCase()]}"></span>`
                + `${esc(se.label)}: ${v == null ? "<em>no figure</em>" : fmt(v) + " " + esc(se.unit)}`);
            if (r.notes[se.key]) lines.push(`<span class="ch-note">${esc(r.notes[se.key])}</span>`);
        }
        if (r.notes[h.c]) lines.push(`<span class="ch-note">Compiler's note: ${esc(r.notes[h.c])}</span>`);
        return lines.join("<br>");
    }

    function wire(svg, hits, geo) {
        const {left, iw, v0, v1, sx} = geo;
        const ordAt = clientX => {
            const r = svg.getBoundingClientRect(), scale = r.width / +svg.getAttribute("width");
            const x = (clientX - r.left) / scale;
            return {x, o: v0 + (Math.min(Math.max(x, left), left + iw) - left) / iw * (v1 - v0)};
        };
        const band = el("rect", {x: 0, y: 0, width: 0, height: 0, fill: INK, "fill-opacity": 0.07,
            "pointer-events": "none", class: "ch-cursor", visibility: "hidden"}, svg);
        const sel = el("rect", {x: 0, y: 0, width: 0, height: +svg.getAttribute("height"), fill: BAR,
            "fill-opacity": 0.12, stroke: BAR, "stroke-width": 1, "pointer-events": "none", visibility: "hidden",
            class: "ch-select"}, svg);

        const place = (h, o) => {
            if (h.kind === "type") {
                const i = binAt(M.bins, o);
                if (i < 0) return null;
                const b = M.bins[i];
                return {x0: sx(b.from), x1: sx(b.to), html: typeTip(h.P, i), key: i};
            }
            const r = h.years.find(r => ord(r.year, MICH.month, MICH.day) <= o && o < ord(r.year + 1, MICH.month, MICH.day));
            if (!r) return null;
            return {x0: sx(ord(r.year, MICH.month, MICH.day)), x1: sx(ord(r.year + 1, MICH.month, MICH.day)),
                html: enrolledTip(h, r), key: r.year};
        };
        const show = (h, p, cx, cy) => {
            band.setAttribute("x", p.x0);
            band.setAttribute("width", Math.max(1.5, p.x1 - p.x0));
            band.setAttribute("y", h.top);
            band.setAttribute("height", h.bottom - h.top);
            band.setAttribute("visibility", "visible");
            showTip(p.html, cx, cy);
        };
        const clear = () => { band.setAttribute("visibility", "hidden"); hideTip(); };

        let drag = null;
        for (const h of hits) {
            const hit = el("rect", {x: left, y: h.top, width: iw, height: h.bottom - h.top, fill: "transparent",
                class: "ch-hit", tabindex: 0, role: "application",
                "aria-label": `${h.label}: arrow keys step through the periods, + and - zoom, 0 resets the zoom`},
                h.g);
            hit.addEventListener("pointermove", e => {
                const {x, o} = ordAt(e.clientX);
                if (drag) {
                    const a = Math.min(drag.x, x), b = Math.max(drag.x, x);
                    sel.setAttribute("x", Math.max(left, a));
                    sel.setAttribute("width", Math.max(0, Math.min(left + iw, b) - Math.max(left, a)));
                    sel.setAttribute("visibility", "visible");
                    return;
                }
                const p = place(h, o);
                if (p) show(h, p, e.clientX, e.clientY); else clear();
            });
            hit.addEventListener("pointerleave", () => { if (!drag) clear(); });
            hit.addEventListener("pointerdown", e => {
                if (e.button !== 0) return;
                drag = {x: ordAt(e.clientX).x, o: ordAt(e.clientX).o, id: e.pointerId};
                hit.setPointerCapture(e.pointerId);
            });
            const end = e => {
                if (!drag) return;
                const d = drag;
                drag = null;
                sel.setAttribute("visibility", "hidden");
                if (e.type === "pointercancel") return;
                const {x, o} = ordAt(e.clientX);
                if (Math.abs(x - d.x) < 8) return;
                zoomTo(Math.min(d.o, o), Math.max(d.o, o));
            };
            hit.addEventListener("pointerup", end);
            hit.addEventListener("pointercancel", end);
            hit.addEventListener("dblclick", () => resetZoom());

            // keyboard: a cursor over the periods in view
            let at = null;
            const keyShow = () => {
                const p = place(h, at);
                if (!p) return;
                const r = hit.getBoundingClientRect(), scale = r.width / iw;
                show(h, p, r.left + (p.x0 - left) * scale, r.top + 10);
                live.textContent = tip.textContent;
            };
            const steps = () => h.kind === "type" ? geo.vis.map(i => M.bins[i].from)
                : h.years.map(r => Math.max(ord(r.year, MICH.month, MICH.day), v0));
            hit.addEventListener("focus", () => {
                const st = steps();
                if (at === null) at = S.cursor !== null && S.cursor >= v0 && S.cursor < v1 ? S.cursor : st[0];
                if (at !== undefined) keyShow();
            });
            hit.addEventListener("blur", clear);
            hit.addEventListener("keydown", e => {
                const st = steps();
                if (!st.length) return;
                let k = st.findIndex(o => o > at) - 1;
                if (k < -1) k = st.length - 1;
                if (k < 0) k = 0;
                const move = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, PageDown: 10, PageUp: -10}[e.key];
                if (move) at = st[Math.max(0, Math.min(st.length - 1, k + move))];
                else if (e.key === "Home") at = st[0];
                else if (e.key === "End") at = st[st.length - 1];
                else if (e.key === "+" || e.key === "=") { S.cursor = at; zoomBy(at, 0.5); refocus(h); }
                else if (e.key === "-") { S.cursor = at; zoomBy(at, 2); refocus(h); }
                else if (e.key === "0") { S.cursor = at; resetZoom(); refocus(h); }
                else if (e.key === "Escape") { clear(); return; }
                else return;
                e.preventDefault();
                if (move || e.key === "Home" || e.key === "End") { S.cursor = at; keyShow(); }
            });
        }
    }

    function refocus(h) {
        const sel = h.kind === "type" ? `.ch-panel[data-type="${h.P.short}"] .ch-hit`
            : `.ch-panel[data-commodity="${h.c}"] .ch-hit`;
        const n = document.querySelector("#chChart " + sel);
        if (n) n.focus();
    }

    // ── zoom ────────────────────────────────────────────────────────────────
    function snap(a, b) {
        const i = Math.max(0, binAt(M.bins, a)), j = binAt(M.bins, b);
        const last = j < 0 ? M.bins.length - 1 : j;
        return [M.bins[i].from, M.bins[Math.max(i, last)].to];
    }
    function zoomTo(a, b) {
        if (!M || !M.bins.length) return;
        const [f, t] = snap(Math.max(a, M.x0), Math.min(b, M.x1 - 1));
        S.zoom = (f <= M.x0 && t >= M.x1) ? null : [f, t];
        draw();
        afterDraw();
    }
    function zoomBy(centre, factor) {
        const [v0, v1] = view();
        const half = Math.max(20, (v1 - v0) * factor / 2);
        zoomTo(centre - half, centre + half);
    }
    function resetZoom() {
        S.zoom = null;
        if (M) { draw(); afterDraw(); }
    }

    // ── notes, downloads, table ─────────────────────────────────────────────
    function notes() {
        const out = [];
        const shown = M.panels.reduce((a, P) => a + P.ladings, 0);
        out.push(`${plural(M.total, "lading matches", "ladings match")} the Table's filters; `
            + `${fmt(shown)} ${shown === 1 ? "is" : "are"} drawn. Each panel has its own scale.`);
        const undated = M.undated + (filterState.showUndated ? 0 : S.held);
        if (filterState.showUndated) {
            out.push("The Table is showing its undated ladings only, and an undated lading cannot be placed in time: "
                + "go back to the dated ladings on the Table tab.");
        } else if (undated) {
            out.push(`${plural(undated, "lading", "ladings")} also match${undated === 1 ? "es" : ""} the filters but `
                + "carry no usable date, so cannot be placed on this axis (the Table lists them on request).");
        }
        if (M.loose) out.push(`${plural(M.loose, "lading is", "ladings are")} dated only to a span reaching beyond `
            + "a single period: each is counted in the period its span begins, in the paler part of the bar.");
        if (A) {
            out.push("Hatched: no account of that type survives (or none in the Table's directions), so the "
                + "period is a gap, not a nought. A dark rule on the baseline: an account survives and holds "
                + "nothing in the selection, a real nought. The strip under each panel shows how much of each "
                + "period surviving accounts cover. An account's period is taken from its title where stated, "
                + "else from its first and last dated lading.");
        } else {
            out.push("The account periods could not be loaded" + (aError ? ` (${aError})` : "") + ", so this chart "
                + "cannot tell a period with no surviving account from one with nothing in the selection: "
                + "read an empty period as unknown.");
        }
        if (E) out.push("The enrolled figures are annual national totals, drawn as compiled, not smoothed. Before "
            + "1400 the Hanse cloth figure often includes other aliens' imports; point at a year for the "
            + "compiler's notes.");
        else out.push("The enrolled figures could not be loaded" + (eError ? ` (${eError})` : "") + ".");
        return out;
    }

    function csvText(header, rows) {
        const cell = v => {
            const s = v === null || v === undefined ? "" : String(v);
            return '"' + (/^[=+@-]/.test(s) && !/^-?\d/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
        };
        return [header, ...rows].map(r => r.map(cell).join(",")).join("\r\n");
    }

    const FIG_HEADER = ["customs_type", "period", "period_from", "period_to", "evidence", "account_coverage",
        "accounts", "selected_ladings", "of_which_dated_to_a_longer_span", "all_ladings_of_type"];
    function figureRows() {
        const rows = [];
        for (const P of M.panels) {
            M.bins.forEach((b, i) => {
                const st = P.state[i];
                const evidence = {none: "no_surviving_account", full: "account_covers_period",
                    part: "account_covers_part", outside: "ladings_outside_account_periods",
                    unknown: "not_known"}[st];
                const gap = st === "none";
                rows.push([P.short, b.label, iso(b.from), iso(b.to - 1), evidence,
                    A ? P.cov[i].toFixed(3) : "", accountsIn(P, b).join(" "),
                    gap ? "" : P.sel[i], gap ? "" : P.loose[i], A && !gap ? P.all[i] : ""]);
            });
        }
        return rows;
    }

    function enrolledRows() {
        const header = ["michaelmas_year", ...E.series.map(se => `${se.key}_${se.unit}`), "notes"];
        const rows = E.years.map(r => [r.year, ...E.series.map(se => r.values[se.key] ?? ""),
            Object.entries(r.notes).map(([k, v]) => `${k}: ${v}`).join(" | ")]);
        return {header, rows};
    }

    function save(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    function wrap(s, chars) {
        const out = [];
        let line = "";
        for (const word of String(s).split(/\s+/)) {
            if (line && (line + " " + word).length > chars) { out.push(line); line = word; }
            else line = line ? line + " " + word : word;
        }
        if (line) out.push(line);
        return out;
    }

    function standalone() {
        const svg = document.querySelector("#chChart svg");
        if (!svg) return null;
        const width = Math.max(560, +svg.getAttribute("width"));
        const title = "Ladings in the selection by " + period() + ", with surviving accounts and enrolled totals";
        const head = wrap(title, Math.floor(width / 7.6));
        const foot = notes().concat("Enrolled figures compiled by Maria Grove-Gordillo from Carus-Wilson & "
            + "Coleman (1963), Fischer (1970), Gould (1970) and Jenks (List & Index Society 348, 370).",
        "London Customs Accounts, ed. Stuart Jenks; https://docuracy.github.io/London_Customs_Accounts/")
            .flatMap(n => wrap(n, Math.floor(width / 5.9)));
        const bodyH = +svg.getAttribute("height"), headH = head.length * 19 + 8;
        const height = headH + bodyH + foot.length * 15 + 20;
        const out = el("svg", {width: width + 20, height, viewBox: `0 0 ${width + 20} ${height}`, xmlns: NS});
        el("rect", {width: width + 20, height, fill: "#ffffff"}, out);
        head.forEach((s, i) => text(out, 10, 18 + i * 19, s, {"font-size": 14, "font-weight": 600, fill: INK}));
        const body = el("g", {transform: `translate(10,${headH})`}, out);
        for (const child of svg.childNodes) body.appendChild(child.cloneNode(true));
        body.querySelectorAll(".ch-cursor, .ch-select, .ch-hit").forEach(n => n.remove());
        foot.forEach((s, i) => text(out, 10, headH + bodyH + 18 + i * 15, s));
        return out;
    }

    const serialise = svg => new XMLSerializer().serializeToString(svg);
    function downloadPNG(svg, name) {
        const w = +svg.getAttribute("width"), h = +svg.getAttribute("height");
        const scale = Math.min(2, 16000 / h);
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement("canvas");
            canvas.width = w * scale;
            canvas.height = h * scale;
            const ctx = canvas.getContext("2d");
            ctx.scale(scale, scale);
            ctx.drawImage(img, 0, 0);
            canvas.toBlob(blob => save(blob, name), "image/png");
        };
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(serialise(svg));
    }

    function renderTableView() {
        const box = document.getElementById("chTable");
        if (box.hidden) return;
        const rows = figureRows();
        const shown = rows.slice(0, 400);
        box.innerHTML = `<table class="table table-sm table-striped"><thead><tr>`
            + FIG_HEADER.map(c => `<th scope="col">${esc(c)}</th>`).join("") + "</tr></thead><tbody>"
            + shown.map(r => `<tr data-evidence="${esc(r[4])}">` + r.map(c => `<td>${esc(c)}</td>`).join("") + "</tr>")
                .join("") + "</tbody></table>"
            + (shown.length < rows.length ? `<p class="ch-note">First ${fmt(shown.length)} of ${fmt(rows.length)} rows; `
                + "the CSV has all.</p>" : "");
    }

    function afterDraw() {
        const z = document.getElementById("chZoomState");
        if (z && M) {
            const [v0, v1] = view();
            z.textContent = S.zoom ? `Showing ${iso(v0)} to ${iso(v1 - 1)}.` : "";
        }
        $("#resetZoomButton").prop("disabled", !S.zoom);
        window.mlcaChart = {renders: S.renders, busy: S.busy, zoom: S.zoom ? S.zoom.map(iso) : null,
            period: period(), start: $("#dateStart").val(), coverage: !!A, enrolled: !!E};
    }

    // ── the cycle ───────────────────────────────────────────────────────────
    const shown = () => document.getElementById("chartPane")?.classList.contains("active");

    function currentRows() {
        if (S.rows) return S.rows;
        const payload = $('#exportButtons i.fa-file-code').parent('span').data('data-export');
        return Array.isArray(payload) ? payload : null;
    }

    async function render() {
        if (!shown()) { S.dirty = true; return; }
        const token = ++S.token;
        const status = document.getElementById("chStatus");
        const rows = currentRows();
        if (!rows) {
            status.textContent = "Waiting for the accounts to load…";
            status.hidden = false;
            return;
        }
        S.busy = true;
        afterDraw();
        if (!A && !E && !aError) { status.textContent = "Loading the account periods…"; status.hidden = false; }
        await load();
        if (token !== S.token) return;
        status.hidden = true;
        M = compute(rows);
        const box = document.getElementById("chNotes");
        box.innerHTML = notes().map(n => `<p>${esc(n)}</p>`).join("");
        $("#chGhostWrap").toggle(M.narrowed);
        draw();
        renderTableView();
        S.dirty = false;
        S.busy = false;
        S.renders++;
        afterDraw();
    }

    function tableChanged(rows, held) {
        S.rows = rows;
        S.held = held || 0;
        if (shown()) render().catch(e => console.error('[chart]', e)); else S.dirty = true;
    }

    function populateAccountingYearOptions() {
        const $s = $('#dateStart').empty();
        for (const [value, info] of Object.entries(accountingYears)) {
            $s.append($('<option></option>').val(value).text(`${info.name} (${info.tooltip})`)
                .prop('selected', value === 'mich'));
        }
    }

    function init() {
        populateAccountingYearOptions();
        $('#dateStart, #period').on('change', () => {
            // keep the zoom, re-snapped to the new periods
            const z = S.zoom;
            if (shown()) render().then(() => { if (z) zoomTo(z[0], z[1] - 1); });
            else S.dirty = true;
        });
        $('#chGhost').on('change', function () { S.ghost = this.checked; if (M) draw(); });
        $('#resetZoomButton').on('click', resetZoom);
        $('#chart-tab').on('shown.bs.tab', () => { if (S.dirty || !M) render().catch(e => console.error('[chart]', e)); else { draw(); afterDraw(); } });
        let t = 0;
        window.addEventListener('resize', () => {
            clearTimeout(t);
            t = setTimeout(() => { if (shown() && M) { draw(); afterDraw(); } }, 150);
        });
        const name = ext => `LCA_chart_${period()}_${$("#dateStart").val()}.${ext}`;
        $('#chActions').on('click', 'button', function () {
            if (!M) return;
            const action = this.dataset.action;
            if (action === "csv") save(new Blob(["﻿" + csvText(FIG_HEADER, figureRows())],
                {type: "text/csv;charset=utf-8"}), name("csv"));
            else if (action === "enrolled-csv" && E) {
                const {header, rows} = enrolledRows();
                save(new Blob(["﻿" + csvText(header, rows)], {type: "text/csv;charset=utf-8"}),
                    "LCA_enrolled_customs_annual.csv");
            } else if (action === "svg") {
                const svg = standalone();
                if (svg) save(new Blob([serialise(svg)], {type: "image/svg+xml"}), name("svg"));
            } else if (action === "png") {
                const svg = standalone();
                if (svg) downloadPNG(svg, name("png"));
            } else if (action === "table") {
                const box = document.getElementById("chTable");
                box.hidden = !box.hidden;
                this.textContent = box.hidden ? "Show table" : "Hide table";
                this.setAttribute("aria-expanded", String(!box.hidden));
                renderTableView();
            }
        });
    }

    return {init, render, tableChanged, resetZoom, zoomTo,
        get model() { return M; }, get bins() { return M ? M.bins : []; }};
})();
