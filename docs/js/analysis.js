// analysis.js
//
// The Analysis tab. It follows whatever the table is showing (mlcaOnTableFiltered,
// filter_and_sort.js), narrows to the matching CARGOS where a filter can tell cargos
// apart, and draws views of them. Three rules run through every view:
//   - customs types are never pooled (one type at a time in every series);
//   - a year with no surviving account is a gap, not a zero (coverage is drawn);
//   - quantities in different units, and values and duties, are never added together.
// window.mlcaAnalysis exposes the render counter that tools/pages/check_analysis.py waits on.

(() => {
    const {fmt, esc, colours: C} = AnalysisCharts;
    const A = AnalysisData;
    const STATE = {
        type: null,             // customs type of the series (null: the largest in the selection)
        goods: null,            // concept indices of the small multiples (null: the commonest)
        focus: null,            // concept index in focus (null: filtered good, else commonest)
        per100: false,
        noUnit: null,           // null: shown when most numbered rows state no unit
        valueScope: "all",      // "all" | "focus"
    };
    let ladings = null;         // the table's current ladings
    let seq = 0, drawnSeq = -1;
    let S = null;               // the current selection (AnalysisData.select) and context
    window.mlcaAnalysis = {renders: 0, busy: false};

    const $id = id => document.getElementById(id);
    const visible = () => $id("analysisPane")?.classList.contains("active");

    const TYPE_NAMES = {petty: "Petty custom", tunnage: "Tunnage & poundage", wool: "Wool custom",
        miscellaneous: "Miscellaneous", wine: "Wine custom"};
    const typeName = t => TYPE_NAMES[t] || t;
    const DIRS = [["import", "import", C.blue], ["export", "export", C.orange], ["unknown", "direction not known", "#a8a8a8"]];

    window.mlcaOnTableFiltered(list => {
        ladings = list;
        seq++;
        if (visible()) schedule();
    });

    let timer = null;
    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(update, 30);     // after applyFilters has recorded filterState
    }

    function status(msg, error) {
        const el = $id("anStatus");
        el.textContent = msg || "";
        el.hidden = !msg;
        el.classList.toggle("an-error", !!error);
    }

    async function update() {
        if (!ladings || drawnSeq === seq) return;
        const mine = seq;
        window.mlcaAnalysis.busy = true;
        $id("anBody").classList.add("an-stale");
        try {
            status("Loading the analysis files…");
            await A.load();
            status("Counting the matching cargos…");
            const selection = await A.select(ladings, filterState,
                f => status(`Finding the matching cargos… ${Math.round(f * 100)}%`), () => mine !== seq);
            if (!selection || mine !== seq) return;
            const ctx = A.context(filterState);
            S = {sel: selection, ctx, cover: A.coveredDays(ctx)};
            status("");
            $id("anBody").hidden = false;
            render();
            drawnSeq = mine;
            $id("anNotebook").disabled = !selection.nCargos;
            window.mlcaAnalysis.renders++;
            window.mlcaAnalysis.busy = false;
        } catch (err) {
            console.error("[analysis]", err);
            status("The analysis could not be built: " + err.message, true);
            window.mlcaAnalysis.busy = false;
        } finally {
            if (mine === seq) $id("anBody").classList.remove("an-stale");
        }
    }

    // ── shared derivations ──────────────────────────────────────────────────

    // Selected cargos of one type: [cargo, lading, year].
    function cargosOfType(mask, type) {
        const D = A.data, t = D.meta.types.indexOf(type), out = [];
        for (let c = 0; c < D.cargos.n; c++) {
            if (!mask[c]) continue;
            const l = D.cargos.lading[c];
            if (D.ladings.type[l] === t) out.push(c);
        }
        return out;
    }

    const yearOf = c => A.data.ladings.mich_year[A.data.cargos.lading[c]];
    const label = k => A.data.meta.concepts[k].label || A.data.meta.concepts[k].key;
    const yearLabel = y => `${y}–${String((y + 1) % 100).padStart(2, "0")}`;

    // The accounting years of the type's series, and how much of each is covered.
    function timeline(type, cargos) {
        const days = S.cover.get(type)?.days || new Set();
        const present = new Set(cargos.map(yearOf).filter(Boolean));
        const covered = new Map();
        let lo = Infinity, hi = -Infinity;
        for (let y = 1370; y <= 1570; y++) {
            const f = A.yearCoverage(days, y);
            covered.set(y, f);
            if (f >= 0.03 || present.has(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
        }
        const years = [];
        for (let y = lo; y <= hi; y++) years.push(y);
        const coverage = years.map(y => covered.get(y));
        return {years, coverage, at: new Map(years.map((y, i) => [y, i])),
            nCovered: coverage.filter((f, i) => f >= 0.03 || present.has(years[i])).length,
            nPart: coverage.filter(f => f >= 0.03 && f < 0.9).length,
            gap: years.map((y, i) => coverage[i] < 0.03 && !present.has(y)),
            isGap: i => coverage[i] < 0.03 && !present.has(years[i])};
    }

    const coverText = (tl, i) => tl.isGap(i) ? "no surviving account"
        : tl.coverage[i] >= 0.9 ? "accounts cover the year"
            : `accounts cover ${Math.max(1, Math.round(tl.coverage[i] * 100))}% of the year`;

    const coverNote = (tl, type) => tl.years.length
        ? `${typeName(type)} only: ${tl.nCovered} accounting years between ${yearLabel(tl.years[0])} and `
        + `${yearLabel(tl.years[tl.years.length - 1])} have a surviving account (${tl.nPart} of them only in part); `
        + "the rest are gaps, not zeros. Years run from 29 September."
        : `No dated ${typeName(type)} cargos or accounts in the selection.`;

    // for the views that are not drawn against time: what stretch of record they sum over
    const spanNote = tl => tl.years.length
        ? `All years of the selection together: ${tl.nCovered} accounting years with a surviving account, `
        + `${yearLabel(tl.years[0])} to ${yearLabel(tl.years[tl.years.length - 1])}.` : "";

    function undatedNote(cargos) {
        const n = cargos.filter(c => !yearOf(c)).length;
        return n ? `${fmt(n)} undated cargos are not on the time axis.` : "";
    }

    function goodsCounts(cargos) {
        const D = A.data, counts = new Map();
        for (const c of cargos) for (const k of D.cargoConcepts[c]) counts.set(k, (counts.get(k) || 0) + 1);
        return [...counts].sort((a, b) => b[1] - a[1] || label(a[0]).localeCompare(label(b[0])));
    }

    const notes = (...list) => list.filter(Boolean);

    // ── page controls ───────────────────────────────────────────────────────

    function render() {
        AnalysisCharts.hideTip();
        const D = A.data, sel = S.sel;
        const perType = new Map(D.meta.types.map(t => [t, {import: 0, export: 0, unknown: 0, n: 0}]));
        for (let c = 0; c < D.cargos.n; c++) {
            if (!sel.mask[c]) continue;
            const l = D.cargos.lading[c];
            const row = perType.get(D.meta.types[D.ladings.type[l]]);
            row[D.meta.directions[D.ladings.dir[l]]]++;
            row.n++;
        }
        S.perType = [...perType].filter(([, r]) => r.n).sort((a, b) => b[1].n - a[1].n);
        summary();
        const types = S.perType.map(([t]) => t);
        S.type = types.includes(STATE.type) ? STATE.type : types[0] || null;
        const empty = !sel.nCargos;
        $id("anViews").hidden = empty;
        $id("anControls").hidden = empty;
        if (empty) return;

        S.cargos = cargosOfType(sel.mask, S.type);
        S.tl = timeline(S.type, S.cargos);
        S.goodsCounts = goodsCounts(S.cargos);
        const have = new Set(S.goodsCounts.map(g => g[0]));
        // a goods filter says which good the reader is after
        const chosen = (filterState.termFilter || []).filter(t => t.id.startsWith("c:"))
            .map(t => D.conceptByKey.get(t.id.slice(2))).filter(k => have.has(k));
        S.focus = have.has(STATE.focus) ? STATE.focus : chosen[0] ?? S.goodsCounts[0]?.[0] ?? null;
        const picked = (STATE.goods || []).filter(k => have.has(k));
        S.goods = picked.length ? picked
            : [...new Set([...chosen, ...S.goodsCounts.map(g => g[0])])].slice(0, 6);
        controls();
        viewCoverage();
        viewGoods();
        viewDirection();
        viewQuantity();
        viewValue();
        viewStatus();
        viewEvents();
        viewSeason();
        viewTogether();
        viewMerchants();
    }

    function summary() {
        const D = A.data, sel = S.sel;
        const undated = sel.ladingHit.filter(([l]) => !D.ladings.mich_year[l]).length;
        const how = sel.kinds.length
            ? `Narrowed to the cargos that themselves meet the ${sel.kinds.join(" and ")} filter `
            + `(the same rule as the CSV export's matches_filter): ${fmt(sel.nCargos)} of the `
            + `${fmt(sel.ladingCargos)} cargos in the ${fmt(sel.tableLadings)} ladings the table lists.`
            : "All cargos of the ladings the table lists.";
        const missing = sel.unknownLadings || sel.unknownCargos
            ? ` ${fmt(sel.unknownLadings)} ladings and ${fmt(sel.unknownCargos)} cargos on the page are not in `
            + "the analysis files (they are from an older build; reload)." : "";
        $id("anSummary").innerHTML =
            `<div class="an-tiles">
                <div class="an-tile"><span class="an-figure" data-n="cargos">${fmt(sel.nCargos)}</span> cargos</div>
                <div class="an-tile"><span class="an-figure" data-n="ladings">${fmt(sel.ladingHit.length)}</span> ladings with them</div>
            </div>
            <p class="an-how">${esc(how + missing)}${undated ? ` ${fmt(undated)} of these ladings are undated.` : ""}
            A lading is a numbered entry of the edition: not always a ship, and never counted here as a voyage.</p>`
            + (S.perType.length ? `<div class="table-responsive"><table class="table table-sm an-types">
                <thead><tr><th scope="col">Cargos by customs type</th><th scope="col">import</th>
                <th scope="col">export</th><th scope="col">not known</th><th scope="col">all</th></tr></thead><tbody>`
                + S.perType.map(([t, r]) => `<tr data-type="${t}"><th scope="row">${esc(typeName(t))}</th>
                    <td>${fmt(r.import)}</td><td>${fmt(r.export)}</td><td>${fmt(r.unknown)}</td><td>${fmt(r.n)}</td></tr>`).join("")
                + "</tbody></table></div>"
                : `<p class="an-empty">No cargos match the current filters.</p>`);
    }

    function controls() {
        const host = $id("anControls");
        host.innerHTML = "";
        const group = (title, node) => {
            const wrap = document.createElement("label");
            wrap.className = "an-control";
            const span = document.createElement("span");
            span.textContent = title;
            wrap.append(span, node);
            host.appendChild(wrap);
        };
        const type = document.createElement("select");
        type.className = "form-select form-select-sm";
        type.id = "anType";
        for (const [t, r] of S.perType) {
            type.add(new Option(`${typeName(t)} (${fmt(r.n)})`, t, false, t === S.type));
        }
        type.addEventListener("change", () => { STATE.type = type.value; render(); });
        group("Customs type shown", type);

        const focus = document.createElement("select");
        focus.className = "form-select form-select-sm";
        focus.id = "anFocus";
        for (const [k, n] of [...S.goodsCounts].sort((a, b) => label(a[0]).localeCompare(label(b[0])))) {
            focus.add(new Option(`${label(k)} (${fmt(n)})`, k, false, k === S.focus));
        }
        focus.addEventListener("change", () => { STATE.focus = +focus.value; render(); });
        group("Good in focus", focus);

        const nav = document.createElement("nav");
        nav.className = "an-nav";
        nav.setAttribute("aria-label", "Analysis sections");
        for (const [id, name] of [["anCoverage", "Coverage"], ["anGoods", "Goods"], ["anDirection", "Direction"],
            ["anQuantity", "Quantity"], ["anValue", "Value"], ["anStatus2", "Merchant status"], ["anEvents", "Ladings"],
            ["anSeason", "Season"], ["anTogether", "Goods together"], ["anMerchants", "Merchants"]]) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "btn btn-link btn-sm";
            b.textContent = name;
            b.addEventListener("click", () => $id(id).scrollIntoView({behavior: "smooth", block: "start"}));
            nav.appendChild(b);
        }
        host.appendChild(nav);
    }

    // ── 1. coverage ─────────────────────────────────────────────────────────

    const decimal = iso => +iso.slice(0, 4) + (A.isoOrdinal(iso) - A.ordinal(+iso.slice(0, 4), 1, 1)) / 365.25;

    function viewCoverage() {
        const D = A.data;
        const inSel = new Array(D.meta.accounts.length).fill(0);
        for (const [l, n] of S.sel.ladingHit) inSel[D.ladings.account[l]] += n;
        const lanes = [], rows = [];
        let from = Infinity, to = -Infinity;
        for (const t of D.meta.types) {
            const accounts = S.cover.get(t)?.accounts;
            if (!accounts) continue;
            const marks = [];
            for (const a of [...accounts].sort((x, y) => D.meta.accounts[x].from.localeCompare(D.meta.accounts[y].from))) {
                const acc = D.meta.accounts[a];
                if (!acc.from || !acc.to) continue;
                const x0 = decimal(acc.from), x1 = Math.max(decimal(acc.to), x0 + 0.01);
                from = Math.min(from, x0);
                to = Math.max(to, x1);
                const n = inSel[a];
                marks.push({x0, x1, fill: n ? C.blue : "#dcdcdc", stroke: n ? null : "#bdbdbd",
                    data: {"data-account": acc.id, "data-v": n},
                    tip: `<strong>${esc(acc.id)}</strong> ${esc(typeName(t))}<br>${esc(acc.from)} to ${esc(acc.to)}`
                        + `<br>${n ? fmt(n) + " selected cargos" : "no selected cargo"} of ${fmt(acc.n_cargos)}`
                        + `<br>one lading = ${esc(acc.lading_unit)}; date = ${esc(acc.date_basis)}`});
                rows.push([acc.id, t, acc.from, acc.to, n, acc.n_cargos, acc.lading_unit, acc.date_basis]);
            }
            lanes.push({label: t === "miscellaneous" ? "misc." : t, marks});
        }
        AnalysisCharts.card($id("anCoverage"), {
            id: "coverage",
            title: "Which accounts survive, and which hold the selection",
            notes: notes(`${rows.length} accounts of the ticked types, directions and years; `
                + `${rows.filter(r => r[4]).length} hold selected cargos. White space is time with no surviving, transcribed `
                + "account of that type.",
                "A bar is the period an account covers (from its title where stated, else its first and last dated "
                + "lading), which does not promise that every entry of that period survives."),
            csv: {header: ["account", "customs_type", "period_from", "period_to", "selected_cargos", "all_cargos",
                "lading_unit", "date_basis"], rows},
            draw: lanes.length ? width => AnalysisCharts.lanes({width, from: Math.floor(from) - 1,
                to: Math.ceil(to) + 1, lanes, label: "Surviving accounts through time",
                legend: [{label: "holds selected cargos", color: C.blue},
                    {label: "survives, none selected", color: "#dcdcdc", stroke: "#bdbdbd"}]}) : null
        });
    }

    // ── 2. goods over time ──────────────────────────────────────────────────

    function viewGoods() {
        const D = A.data, tl = S.tl, n = tl.years.length;
        const want = new Map(S.goods.map(k => [k, new Array(n).fill(0)]));
        for (const c of S.cargos) {
            const i = tl.at.get(yearOf(c));
            if (i === undefined) continue;
            for (const k of D.cargoConcepts[c]) if (want.has(k)) want.get(k)[i]++;
        }
        // denominator: every cargo of the type (and ticked directions) that year, unfiltered
        const denom = new Array(n).fill(0);
        for (const c of cargosOfType(S.ctx.mask, S.type)) {
            const i = tl.at.get(yearOf(c));
            if (i !== undefined) denom[i]++;
        }
        const value = (k, i) => STATE.per100 ? (denom[i] ? 100 * want.get(k)[i] / denom[i] : 0) : want.get(k)[i];
        const rows = [];
        for (const k of S.goods) {
            tl.years.forEach((y, i) => rows.push([label(k), D.meta.concepts[k].key, S.type, y,
                tl.isGap(i) ? "" : want.get(k)[i], tl.isGap(i) ? "" : denom[i],
                tl.isGap(i) || !denom[i] ? "" : +(100 * want.get(k)[i] / denom[i]).toFixed(3),
                tl.coverage[i].toFixed(3)]));
        }

        const bar = document.createElement("div");
        bar.className = "an-controls an-inline";
        const per = document.createElement("label");
        per.className = "form-check form-check-inline";
        per.innerHTML = `<input class="form-check-input" type="checkbox" id="anPer100" ${STATE.per100 ? "checked" : ""}>
            <span class="form-check-label">per 100 ${esc(S.type)} cargos of that year</span>`;
        per.querySelector("input").addEventListener("change", e => { STATE.per100 = e.target.checked; viewGoods(); });
        const add = document.createElement("select");
        add.className = "form-select form-select-sm w-auto";
        add.setAttribute("aria-label", "Add a good to the panels");
        add.add(new Option("Add a good…", ""));
        for (const [k, c] of S.goodsCounts) if (!S.goods.includes(k)) add.add(new Option(`${label(k)} (${fmt(c)})`, k));
        add.addEventListener("change", () => { STATE.goods = [...S.goods, +add.value]; S.goods = STATE.goods; viewGoods(); });
        bar.append(per, add);
        for (const k of S.goods) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "btn btn-sm btn-light an-chip";
            b.textContent = label(k) + " ×";
            b.setAttribute("aria-label", "Remove " + label(k));
            b.addEventListener("click", () => {
                if (S.goods.length < 2) return;
                STATE.goods = S.goods = S.goods.filter(x => x !== k);
                viewGoods();
            });
            bar.appendChild(b);
        }

        const totals = new Map(S.goodsCounts);
        AnalysisCharts.card($id("anGoods"), {
            id: "goods",
            title: `Goods through time: cargos naming each good (${typeName(S.type)})`,
            controls: bar,
            notes: notes(`n = ${fmt(S.cargos.length)} selected ${S.type} cargos. ` + coverNote(tl, S.type),
                "A cargo naming several goods is counted in each of their panels, once per good, so panels must not be "
                + "added together. Counts of entries say nothing about how much was shipped. Each panel has its own scale.",
                STATE.per100 ? `Rate: against all ${S.type} cargos of the ticked directions and years, ignoring the other filters.`
                    : "Raw counts rise and fall with the number of surviving entries as well as with trade; tick the box to compare rates.",
                undatedNote(S.cargos)),
            csv: {header: ["good", "concept_key", "customs_type", "accounting_year_from", "cargos",
                "all_cargos_of_type", "per_100", "year_coverage"], rows},
            draw: n && S.goods.length ? width => AnalysisCharts.timePanels({
                width, years: tl.years, coverage: tl.coverage, gap: tl.gap, label: "Goods through time", columns: 3,
                panels: S.goods.map(k => ({
                    title: `${label(k)} (${fmt(totals.get(k) || 0)})`,
                    series: [{label: label(k), color: C.blue, values: tl.years.map((_, i) => value(k, i))}],
                    tip: i => `<strong>${esc(label(k))}</strong>, ${yearLabel(tl.years[i])}<br>`
                        + (tl.isGap(i) ? "no surviving account"
                            : `${fmt(want.get(k)[i])} of ${fmt(denom[i])} ${esc(S.type)} cargos`
                            + (denom[i] ? ` (${fmt(100 * want.get(k)[i] / denom[i])} per 100)` : "")
                            + `<br>${coverText(tl, i)}`)
                }))
            }) : null
        });
    }

    // ── 3. direction ────────────────────────────────────────────────────────

    function viewDirection() {
        const D = A.data, tl = S.tl, n = tl.years.length;
        const series = DIRS.map(() => new Array(n).fill(0));
        for (const c of S.cargos) {
            const i = tl.at.get(yearOf(c));
            if (i === undefined) continue;
            const d = D.meta.directions[D.ladings.dir[D.cargos.lading[c]]];
            series[DIRS.findIndex(x => x[0] === d)][i]++;
        }
        const rows = tl.years.map((y, i) => [S.type, y, ...series.map(s => tl.isGap(i) ? "" : s[i]),
            tl.coverage[i].toFixed(3)]);
        const used = DIRS.map((d, j) => ({label: d[1], color: d[2], values: series[j]}))
            .filter(s => s.values.some(v => v));
        AnalysisCharts.card($id("anDirection"), {
            id: "direction",
            title: `Imports and exports: selected cargos by year (${typeName(S.type)})`,
            notes: notes(`n = ${fmt(S.cargos.length)} cargos. ` + coverNote(tl, S.type),
                "Direction has three values; \"not known\" is where the account does not settle it. A year's balance "
                + "also reflects which accounts of that year survive.", undatedNote(S.cargos)),
            csv: {header: ["customs_type", "accounting_year_from", "import_cargos", "export_cargos",
                "direction_not_known_cargos", "year_coverage"], rows},
            draw: n ? width => AnalysisCharts.timePanels({
                width, years: tl.years, coverage: tl.coverage, gap: tl.gap, label: "Imports and exports by year",
                panelHeight: 180, legend: used.map(s => ({label: s.label, color: s.color})),
                panels: [{title: "cargos", series: used,
                    tip: i => `<strong>${yearLabel(tl.years[i])}</strong><br>`
                        + (tl.isGap(i) ? "no surviving account"
                            : DIRS.map((d, j) => `${d[1]}: ${fmt(series[j][i])}`).join("<br>") + `<br>${coverText(tl, i)}`)}]
            }) : null
        });
    }

    // ── 4. quantity ─────────────────────────────────────────────────────────

    function viewQuantity() {
        const D = A.data, tl = S.tl, n = tl.years.length, k = S.focus;
        const host = $id("anQuantity"), cov = $id("anUnits");
        // Quantities come from the amounts (one per row and unit, what the entry states in that
        // unit), never from items.qty, which is only the measure nearest the noun.
        const am = D.amounts;
        const units = new Map();            // unit -> {rows (with a number), boxes, sum[], count[], box[]}
        const combos = new Map();           // "u,u" -> rows: each row has one combination of units
        const any = new Array(n).fill(0);   // rows of the good per year
        let total = 0, noNumber = 0, shared = 0, partly = 0, flagged = 0;
        for (const c of S.cargos) {
            const i = tl.at.get(yearOf(c));
            for (let r = D.itemFirst[c]; r < D.itemFirst[c + 1]; r++) {
                if (D.items.concept[r] !== k) continue;
                total++;
                if (i !== undefined) any[i]++;
                const goods = [], boxes = [];
                let unread = 0, doubt = false;
                for (let a = D.amountFirst[r]; a < D.amountFirst[r + 1]; a++) {
                    const u = am.unit[a], q = am.qty[a], f = am.flags[a];
                    if (f & 8) doubt = true;
                    if (q === null) { unread++; continue; }
                    const box = f & 1;
                    (box ? boxes : goods).push(u);
                    if (!units.has(u)) {
                        units.set(u, {rows: 0, boxes: 0, sum: new Array(n).fill(0), count: new Array(n).fill(0),
                            box: new Array(n).fill(0)});
                    }
                    const e = units.get(u);
                    e.rows++;
                    e.boxes += box;
                    if (i !== undefined) {
                        e.sum[i] += q;
                        e.count[i]++;
                        if (box) e.box[i] += q;
                    }
                }
                if (doubt) flagged++;
                // the units of the goods themselves; of the containers only if there is nothing else
                const own = goods.length ? goods : boxes;
                if (own.length) {
                    if (unread) partly++;
                    const key = own.slice().sort((a, b) => a - b).join(",");
                    combos.set(key, (combos.get(key) || 0) + 1);
                } else if (!unread && (D.items.flags[r] & 2)) shared++;
                else noNumber++;
            }
        }
        const unitName = u => u === 0 ? "no unit stated" : D.meta.units[u].replace(/^~/, "").replace(/_\d+$/, "");
        const ranked = [...units].filter(([u]) => u !== 0).sort((a, b) => b[1].rows - a[1].rows);
        const shown = ranked.slice(0, 5);
        const mostlyBare = units.has(0) && units.get(0).rows > ranked.reduce((s, [, e]) => s + e.rows, 0);
        const noUnit = STATE.noUnit ?? mostlyBare;
        if (noUnit && units.has(0)) shown.unshift([0, units.get(0)]);

        // how the rows of this good divide: each row falls in exactly one part
        const comboName = key => key.split(",").map(Number)
            .sort((a, b) => (a === 0) - (b === 0) || units.get(b).rows - units.get(a).rows)
            .map(u => u === 0 ? "number, no unit" : unitName(u)).join(" + ");
        const byRows = [...combos].filter(([key]) => key !== "0").sort((a, b) => b[1] - a[1]);
        const parts = byRows.slice(0, 4).map(([key, v], j) => ({label: comboName(key), value: v,
            color: [C.blue, C.orange, C.aqua, C.yellow][j]}));
        const rest = byRows.slice(4).reduce((s, [, v]) => s + v, 0);
        if (rest) parts.push({label: "other units", value: rest, color: C.magenta});
        if (combos.has("0")) parts.push({label: "number, no unit", value: combos.get("0"), color: "#9a9a9a"});
        if (noNumber) parts.push({label: "no readable number", value: noNumber, color: "#d9d9d9"});
        if (shared) parts.push({label: "counted with other goods", value: shared, color: "#eeeeee"});
        const pct = v => total ? `${fmt(100 * v / total)}%` : "0%";

        AnalysisCharts.card(cov, {
            id: "units",
            title: k === null ? "Units" : `Units used for ${label(k)} (${typeName(S.type)})`,
            notes: notes(`n = ${fmt(total)} commodity rows. Each row is in one part only; "a + b" is a row stated in `
                + `both units. ` + parts.map(p => `${p.label} ${pct(p.value)}`).join("; ") + ".", spanNote(tl)),
            csv: {header: ["good", "customs_type", "rows_recorded_as", "commodity_rows"],
                rows: parts.map(p => [label(k), S.type, p.label, p.value])},
            draw: total ? width => AnalysisCharts.hbars({width, percent: true, label: "Units used",
                legend: parts.map(p => ({label: p.label, color: p.color})), rightWidth: 84,
                rows: [{label: "all years", right: `n = ${fmt(total)}`,
                    segments: parts,
                    tip: parts.map(p => `${esc(p.label)}: ${fmt(p.value)} (${pct(p.value)})`).join("<br>")}]}) : null
        });

        const rows = [];
        for (const [u, e] of shown) {
            // the glossary key, not the shortened name: two keys may share a name
            tl.years.forEach((y, i) => rows.push([label(k), S.type, D.meta.units[u].replace(/^~/, ""), y,
                tl.isGap(i) || !e.count[i] ? "" : +e.sum[i].toFixed(2), tl.isGap(i) ? "" : e.count[i],
                tl.isGap(i) ? "" : any[i], tl.coverage[i].toFixed(3),
                tl.isGap(i) || !e.count[i] ? "" : +e.box[i].toFixed(2)]));
        }
        const toggle = document.createElement("label");
        toggle.className = "form-check an-inline";
        toggle.innerHTML = `<input class="form-check-input" type="checkbox" id="anNoUnit" ${noUnit ? "checked" : ""}>
            <span class="form-check-label">include a panel for numbers that state no unit (often a count of items or pieces, but not always)</span>`;
        toggle.querySelector("input").addEventListener("change", e => { STATE.noUnit = e.target.checked; viewQuantity(); });
        const left = ranked.slice(5);
        AnalysisCharts.card(host, {
            id: "quantity",
            title: k === null ? "Quantity" : `Quantity of ${label(k)}, one panel per unit (${typeName(S.type)})`,
            controls: units.has(0) ? toggle : null,
            notes: notes("Nothing is converted and units are never added to each other, so each panel is only the part "
                + "of the trade written in that unit. A diamond marks a year in which the good is recorded but with no "
                + "quantity in that unit: that is not a zero. " + coverNote(tl, S.type),
                "Each total is what the entries state in that unit: parts are added, or the editor's Summa is used. "
                + "Contents and equivalent weights (\"containing ...\", \"weighing ...\") are left out. A lot "
                + "stated in two units (sacks and cloves, cloths and yards) is in both panels. Where bales, barrels "
                + "and the like only held the goods, their panel counts containers.",
                flagged || partly ? `${fmt(flagged)} rows carry a doubt (a part illegible, parts that differ from the `
                + `stated total, or a figure for each package)`
                + (partly ? `. ${fmt(partly)} rows lack one of their amounts` : "")
                + ". Amounts that cannot be read are left out, not guessed. Check large or odd years against the text." : "",
                left.length ? `Not shown: ${left.length} rarer units (${fmt(left.reduce((s, [, e]) => s + e.rows, 0))} rows).` : "",
                undatedNote(S.cargos)),
            csv: {header: ["good", "customs_type", "unit", "accounting_year_from", "quantity_sum",
                "rows_with_number_in_unit", "all_rows_of_good", "year_coverage", "of_which_containers"], rows},
            empty: "No quantity with a unit is recorded for this good in the selection.",
            draw: n && shown.length ? width => AnalysisCharts.timePanels({
                width, years: tl.years, coverage: tl.coverage, gap: tl.gap, label: "Quantity by unit", columns: 3,
                legend: [{label: "amount stated in the unit", color: C.blue}],
                panels: shown.map(([u, e]) => ({
                    title: `${unitName(u)} (${fmt(e.rows)} rows, ${pct(e.rows)}`
                        + (e.boxes ? `; ${fmt(e.boxes)} as containers` : "") + ")",
                    series: [{label: unitName(u), color: C.blue, values: e.sum}],
                    note: any.map((a, i) => a > 0 && !e.count[i]),
                    tip: i => `<strong>${yearLabel(tl.years[i])}</strong><br>`
                        + (tl.isGap(i) ? "no surviving account"
                            : e.count[i] ? `${fmt(e.sum[i])} ${esc(unitName(u))} from ${fmt(e.count[i])} rows`
                            + (e.box[i] ? `<br>of which ${fmt(e.box[i])} are containers of the goods` : "")
                            + `<br>${fmt(any[i])} rows of this good in all`
                                : any[i] ? `recorded in ${fmt(any[i])} rows, none with a number in this unit`
                                    : "good not recorded in the selection")
                        + (tl.isGap(i) ? "" : `<br>${coverText(tl, i)}`)
                }))
            }) : null
        });
    }

    // ── 5. value ────────────────────────────────────────────────────────────

    const pounds = p => "£" + fmt(p / 240);

    function viewValue() {
        const D = A.data, tl = S.tl, n = tl.years.length;
        const k = STATE.valueScope === "focus" ? S.focus : null;
        const single = new Array(n).fill(0), mixed = new Array(n).fill(0);
        const nSingle = new Array(n).fill(0), nMixed = new Array(n).fill(0), nAll = new Array(n).fill(0);
        let cS = 0, cM = 0, cNone = 0, cIncomplete = 0, total = 0, sumS = 0, sumM = 0;
        for (const c of S.cargos) {
            if (k !== null && !D.cargoConcepts[c].includes(k)) continue;
            total++;
            const v = D.cargos.value[c], one = D.single[c] === 1, i = tl.at.get(yearOf(c));
            if (i !== undefined) nAll[i]++;
            if (v === null) {
                cNone++;
                if (D.cargos.flags[c] & 1) cIncomplete++;
                continue;
            }
            if (one) { cS++; sumS += v; } else { cM++; sumM += v; }
            if (i === undefined) continue;
            if (one) { single[i] += v; nSingle[i]++; } else { mixed[i] += v; nMixed[i]++; }
        }
        const pct = v => total ? `${fmt(100 * v / total)}%` : "0%";
        const what = k === null ? "all selected goods" : `cargos naming ${label(k)}`;
        const lab = k === null ? ["one good only", "several goods"] : [`${label(k)} only`, "with other goods"];

        const bar = document.createElement("div");
        bar.className = "an-controls an-inline";
        for (const [v, name] of [["all", "All selected cargos"], ["focus", `Cargos naming ${S.focus === null ? "the good" : label(S.focus)}`]]) {
            const l = document.createElement("label");
            l.className = "form-check form-check-inline";
            l.innerHTML = `<input class="form-check-input" type="radio" name="anValueScope" value="${v}"
                ${STATE.valueScope === v ? "checked" : ""}><span class="form-check-label">${esc(name)}</span>`;
            l.querySelector("input").addEventListener("change", () => { STATE.valueScope = v; viewValue(); });
            bar.appendChild(l);
        }

        const covParts = [{label: "valued, " + lab[0], value: cS, color: C.blue},
            {label: "valued, " + lab[1], value: cM, color: C.orange},
            {label: "no value read", value: cNone, color: "#d9d9d9"}];
        AnalysisCharts.card($id("anValueCover"), {
            id: "value-coverage",
            title: `How much of the selection has a stated value (${typeName(S.type)})`,
            controls: bar,
            notes: notes(`n = ${fmt(total)} cargos (${what}): ${fmt(cS)} valued with ${lab[0]} (${pct(cS)}), ${fmt(cM)} valued `
                + `with ${lab[1]} (${pct(cM)}), ${fmt(cNone)} with no value read (${pct(cNone)}), of which ${fmt(cIncomplete)} `
                + "have an illegible or incomplete money figure.", spanNote(S.tl)),
            csv: {header: ["customs_type", "scope", "part", "cargos"],
                rows: covParts.map(p => [S.type, what, p.label, p.value])},
            draw: total ? width => AnalysisCharts.hbars({width, percent: true, label: "Coverage of values",
                legend: covParts.map(p => ({label: p.label, color: p.color})), rightWidth: 84,
                rows: [{label: "cargos", right: `n = ${fmt(total)}`, segments: covParts,
                    tip: covParts.map(p => `${esc(p.label)}: ${fmt(p.value)} (${pct(p.value)})`).join("<br>")}]}) : null
        });

        const rows = tl.years.map((y, i) => [S.type, what, y, tl.isGap(i) ? "" : single[i], tl.isGap(i) ? "" : nSingle[i],
            tl.isGap(i) ? "" : mixed[i], tl.isGap(i) ? "" : nMixed[i], tl.isGap(i) ? "" : nAll[i], tl.coverage[i].toFixed(3)]);
        const any = cS + cM;
        AnalysisCharts.card($id("anValue"), {
            id: "value",
            title: `Stated value (Precii) by year: ${what} (${typeName(S.type)})`,
            notes: notes(`Sum of the stated values of ${fmt(any)} cargos: ${pounds(sumS)} (${lab[0]}) and ${pounds(sumM)} `
                + `(${lab[1]}). A value belongs to the whole cargo, so where there are several goods it cannot be divided `
                + "among them.",
                "These are only the entries that state a value, not the value of the trade. Duties (custom, subsidy) are a "
                + "different thing and are not included. A diamond marks a year with cargos but no stated value. "
                + coverNote(tl, S.type), undatedNote(S.cargos)),
            csv: {header: ["customs_type", "scope", "accounting_year_from", "value_pence_one_good", "cargos_one_good",
                "value_pence_several_goods", "cargos_several_goods", "all_cargos", "year_coverage"], rows},
            empty: "No cargo in this selection states a value.",
            draw: n && any ? width => AnalysisCharts.timePanels({
                width, years: tl.years, coverage: tl.coverage, gap: tl.gap, label: "Stated value by year", panelHeight: 190,
                legend: [{label: lab[0], color: C.blue}, {label: lab[1], color: C.orange}],
                yfmt: v => "£" + (v >= 10000 ? fmt(v / 1000) + "k" : fmt(v)),
                panels: [{title: "pounds sterling",
                    series: [{label: lab[0], color: C.blue, values: single.map(p => p / 240)},
                        {label: lab[1], color: C.orange, values: mixed.map(p => p / 240)}],
                    note: nAll.map((a, i) => a > 0 && !nSingle[i] && !nMixed[i]),
                    tip: i => `<strong>${yearLabel(tl.years[i])}</strong><br>`
                        + (tl.isGap(i) ? "no surviving account"
                            : `${esc(lab[0])}: ${pounds(single[i])} (${fmt(nSingle[i])} cargos)<br>`
                            + `${esc(lab[1])}: ${pounds(mixed[i])} (${fmt(nMixed[i])} cargos)<br>`
                            + `${fmt(nAll[i] - nSingle[i] - nMixed[i])} of ${fmt(nAll[i])} cargos unvalued<br>${coverText(tl, i)}`)}]
            }) : null
        });
    }

    // ── 6. merchant status by good ──────────────────────────────────────────

    function viewStatus() {
        const D = A.data;
        const names = ["denizen", "alien", "Hanse", "Spanish", "more than one", "not stated"];
        const colors = [C.blue, C.orange, C.aqua, C.yellow, C.magenta, "#d9d9d9"];
        const goods = [...new Set([S.focus, ...S.goodsCounts.map(g => g[0])])].filter(k => k !== null).slice(0, 10);
        const bucket = mask => mask === 0 ? 5 : (mask & (mask - 1)) ? 4 : Math.log2(mask);
        const counts = new Map(goods.map(k => [k, new Array(6).fill(0)]));
        const all = new Array(6).fill(0);
        for (const c of S.cargos) {
            const b = bucket(D.cargos.status[c]);
            all[b]++;
            for (const k of D.cargoConcepts[c]) if (counts.has(k)) counts.get(k)[b]++;
        }
        const entries = [["all cargos", all], ...goods.map(k => [label(k), counts.get(k)])];
        const rows = entries.map(([name, v]) => [name, S.type, ...v, v.reduce((a, b) => a + b, 0)]);
        const used = names.map((nm, j) => ({label: nm, color: colors[j], j})).filter(s => entries.some(e => e[1][s.j]));
        AnalysisCharts.card($id("anStatus2"), {
            id: "status",
            title: `Stated status of the merchants, by good (${typeName(S.type)})`,
            notes: notes(`Share of the cargos naming each good, n at the end of each bar; ${fmt(S.cargos.length)} cargos in all.`,
                "\"Not stated\" is not the same as denizen: accounts differ in whether they mark status at all, so compare "
                + "goods within the same accounts rather than reading the shares as the make-up of the trade. Status is read "
                + "automatically from words and marks and can be wrong.", spanNote(S.tl)),
            csv: {header: ["good", "customs_type", "denizen", "alien", "hanse", "spanish", "more_than_one",
                "not_stated", "cargos"], rows},
            draw: S.cargos.length ? width => AnalysisCharts.hbars({width, percent: true, label: "Merchant status by good",
                rightWidth: 84,
                legend: used.map(s => ({label: s.label, color: s.color})),
                rows: entries.map(([name, v]) => {
                    const total = v.reduce((a, b) => a + b, 0);
                    return {label: name, right: `n = ${fmt(total)}`,
                        segments: used.map(s => ({label: s.label, color: s.color, value: v[s.j]})),
                        tip: `<strong>${esc(name)}</strong><br>` + used.map(s =>
                            `${esc(s.label)}: ${fmt(v[s.j])} (${total ? fmt(100 * v[s.j] / total) : 0}%)`).join("<br>")};
                })}) : null
        });
    }

    // ── 7. the ladings themselves, and season ───────────────────────────────

    const ymd = d => {
        const s = String(d);
        return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    };

    function viewEvents() {
        const D = A.data;
        const perType = new Map();
        let undated = 0, from = Infinity, to = -Infinity;
        const rows = [];
        for (const [l, count] of S.sel.ladingHit) {
            const d = D.ladings.date[l];
            const type = D.meta.types[D.ladings.type[l]];
            const precision = D.meta.precisions[D.ladings.precision[l]];
            rows.push([D.ladings.id[l], type, d ? ymd(d) : "", precision, D.meta.directions[D.ladings.dir[l]], count,
                `https://w3id.org/mlca/${D.ladings.id[l]}`]);
            if (!d) { undated++; continue; }
            const x = decimal(ymd(d));
            from = Math.min(from, x);
            to = Math.max(to, x);
            if (!perType.has(type)) perType.set(type, []);
            perType.get(type).push({l, x, count, precision});
        }
        const list = document.createElement("div");
        list.className = "an-list";
        list.id = "anLadingList";
        list.setAttribute("aria-live", "polite");
        const show = (entries, type) => {
            list.innerHTML = `<p><strong>${fmt(entries.length)} ${esc(type)} ladings</strong>, ${esc(ymd(D.ladings.date[entries[0].l]))}`
                + ` to ${esc(ymd(D.ladings.date[entries[entries.length - 1].l]))}${entries.length > 60 ? " (first 60)" : ""}:</p><ul>`
                + entries.slice(0, 60).map(e => {
                    const id = D.ladings.id[e.l];
                    return `<li><a href="entity.html#${esc(id)}" target="_blank" rel="noopener">${esc(id)}</a>
                        ${esc(ymd(D.ladings.date[e.l]))}${e.precision === "day" ? "" : ` (${esc(e.precision)})`}, ${fmt(e.count)} selected
                        cargo${e.count === 1 ? "" : "s"}</li>`;
                }).join("") + "</ul>";
        };
        const draw = width => {
            const span = Math.max(1, (Math.ceil(to) + 1) - (Math.floor(from) - 1));
            const bins = Math.max(1, Math.floor((width - 90) / 4));
            const lanes = D.meta.types.filter(t => perType.has(t)).map(type => {
                const byBin = new Map();
                for (const e of perType.get(type).sort((a, b) => a.x - b.x)) {
                    const b = Math.floor((e.x - (Math.floor(from) - 1)) / span * bins);
                    if (!byBin.has(b)) byBin.set(b, []);
                    byBin.get(b).push(e);
                }
                const most = Math.max(...[...byBin.values()].map(v => v.length));
                return {label: type === "miscellaneous" ? "misc." : type,
                    marks: [...byBin].sort((a, b) => a[0] - b[0]).map(([b, entries]) => ({
                        x0: Math.floor(from) - 1 + b / bins * span, x1: Math.floor(from) - 1 + (b + 1) / bins * span,
                        minWidth: 2,
                        fill: `rgba(37,125,224,${(0.35 + 0.65 * Math.sqrt(entries.length / most)).toFixed(2)})`,
                        data: {"data-v": entries.length},
                        tip: `<strong>${fmt(entries.length)} ${esc(type)} lading${entries.length === 1 ? "" : "s"}</strong><br>`
                            + `${esc(ymd(D.ladings.date[entries[0].l]))} to ${esc(ymd(D.ladings.date[entries[entries.length - 1].l]))}`
                            + "<br>click or press Enter to list them",
                        act: () => show(entries, type)
                    }))};
            });
            return AnalysisCharts.lanes({width, from: Math.floor(from) - 1, to: Math.ceil(to) + 1, lanes,
                laneHeight: 30, label: "Dated ladings holding selected cargos"});
        };
        AnalysisCharts.card($id("anEvents"), {
            id: "ladings",
            title: "When: the dated ladings holding selected cargos",
            notes: notes(`${fmt(S.sel.ladingHit.length - undated)} dated ladings${undated ? `; ${fmt(undated)} undated ones are not drawn` : ""}. `
                + "Darker marks hold more ladings at this scale; select one to list them and open an entry.",
                "These are numbered entries (a ship, a day, a journal entry or a merchant, by account), not voyages. "
                + "Blank stretches may be lost accounts: see the coverage strip above."),
            csv: {header: ["lading_id", "customs_type", "date", "date_precision", "direction", "selected_cargos", "uri"], rows},
            draw: perType.size ? draw : null,
            empty: "No dated lading in the selection.",
            after: list
        });
    }

    function viewSeason() {
        const D = A.data;
        const days = S.cover.get(S.type)?.days || new Set();
        const covered = A.monthCoverage(days);
        const counts = new Array(12).fill(0);
        let used = 0, skipped = 0;
        for (const c of S.cargos) {
            const l = D.cargos.lading[c], d = D.ladings.date[l];
            const p = D.meta.precisions[D.ladings.precision[l]];
            if (!d || (p !== "day" && p !== "month")) { skipped++; continue; }
            counts[Math.floor(d / 100) % 100 - 1]++;
            used++;
        }
        const order = [9, 10, 11, 0, 1, 2, 3, 4, 5, 6, 7, 8];   // from Michaelmas
        const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const rate = m => covered[m] >= 0.5 ? counts[m] / covered[m] : null;
        const rows = order.map(m => [S.type, month[m], counts[m], +covered[m].toFixed(2),
            rate(m) === null ? "" : +rate(m).toFixed(3)]);
        const bases = [...new Set([...(S.cover.get(S.type)?.accounts || [])].map(a => D.meta.accounts[a].date_basis))];
        AnalysisCharts.card($id("anSeason"), {
            id: "season",
            title: `Season: selected cargos per covered month (${typeName(S.type)})`,
            notes: notes(`n = ${fmt(used)} cargos dated to a day or month${skipped ? `; ${fmt(skipped)} less precisely dated are left out` : ""}. `
                + "Each calendar month's count is divided by the number of months of that name the surviving accounts cover "
                + "(shown at the end of each bar), so thinly covered months are not made to look quiet.",
                `What the date records differs between accounts (here: ${bases.join(", ") || "unknown"}). A month covered by `
                + "an account is not proof that every entry of it survives."),
            csv: {header: ["customs_type", "month", "selected_cargos", "covered_months", "cargos_per_covered_month"], rows},
            draw: used ? width => AnalysisCharts.hbars({width, label: "Cargos per covered month", rightWidth: 150,
                rows: order.map(m => ({label: month[m],
                    segments: [{label: "per covered month", color: C.blue, value: rate(m) || 0}],
                    right: rate(m) === null ? "not covered" : `${fmt(rate(m))} (${fmt(covered[m])} mo.)`,
                    tip: `<strong>${month[m]}</strong><br>${fmt(counts[m])} cargos over ${fmt(covered[m])} covered months`}))}) : null
        });
    }

    // ── 8. goods shipped together ───────────────────────────────────────────

    function viewTogether() {
        const D = A.data, k = S.focus, MIN = 5;
        // stratum = account and direction: compare like with like
        const stratum = c => D.ladings.account[D.cargos.lading[c]] * 3 + D.ladings.dir[D.cargos.lading[c]];
        const anchor = S.cargos.filter(c => D.cargoConcepts[c].includes(k));
        const anchorIn = new Map(), observed = new Map();
        for (const c of anchor) {
            const s = stratum(c);
            anchorIn.set(s, (anchorIn.get(s) || 0) + 1);
            for (const b of D.cargoConcepts[c]) if (b !== k) observed.set(b, (observed.get(b) || 0) + 1);
        }
        const size = new Map(), base = new Map();
        for (const c of cargosOfType(S.ctx.mask, S.type)) {
            const s = stratum(c);
            if (!anchorIn.has(s)) continue;
            size.set(s, (size.get(s) || 0) + 1);
            for (const b of D.cargoConcepts[c]) {
                if (!observed.has(b)) continue;
                if (!base.has(b)) base.set(b, new Map());
                base.get(b).set(s, (base.get(b).get(s) || 0) + 1);
            }
        }
        const found = [...observed].filter(([, o]) => o >= MIN).map(([b, o]) => {
            let expected = 0;
            for (const [s, n] of anchorIn) expected += n * (base.get(b)?.get(s) || 0) / (size.get(s) || 1);
            return {b, o, expected, lift: expected ? o / expected : 0};
        }).sort((x, y) => y.lift - x.lift);
        const top = found.slice(0, 15);
        AnalysisCharts.card($id("anTogether"), {
            id: "together",
            title: k === null ? "Goods shipped together"
                : `Entered with ${label(k)}: more often than expected? (${typeName(S.type)})`,
            notes: notes(`n = ${fmt(anchor.length)} selected cargos naming the good. Lift = how many cargos name both, divided `
                + "by the number expected if the second good were spread as it is over all cargos of the same account and "
                + "direction (other filters ignored). 1 = no more than expected.",
                `Companions found in fewer than ${MIN} of the cargos are left out; ${fmt(found.length)} qualify, `
                + `${fmt(top.length)} with the highest lift shown. "Together" means in one merchant's entry, not in one ship. `
                + "Long entries naming many goods raise every lift somewhat; small counts make it unstable.",
                spanNote(S.tl)),
            csv: {header: ["good", "companion", "customs_type", "cargos_with_both", "expected", "lift",
                "cargos_with_good"],
                rows: found.map(f => [label(k), label(f.b), S.type, f.o, +f.expected.toFixed(3), +f.lift.toFixed(3), anchor.length])},
            empty: `No other good appears in ${MIN} or more of these cargos.`,
            draw: top.length ? width => AnalysisCharts.hbars({width, label: "Lift of goods entered together",
                ref: 1, refLabel: "expected (1)", rightWidth: 124,
                rows: top.map(f => ({label: label(f.b),
                    segments: [{label: "lift", color: C.blue, value: f.lift}],
                    right: `${fmt(f.lift)}× (${fmt(f.o)} vs ${fmt(f.expected)})`,
                    tip: `<strong>${esc(label(f.b))}</strong> with ${esc(label(k))}<br>${fmt(f.o)} cargos name both; `
                        + `${fmt(f.expected)} expected<br>lift ${fmt(f.lift)}`}))}) : null
        });
    }

    // ── 9. merchants ────────────────────────────────────────────────────────

    async function viewMerchants() {
        const host = $id("anMerchants");
        const mine = seq, type = S.type, cargos = S.cargos;
        if (!host.firstChild) host.innerHTML = '<p class="an-empty">Loading the names…</p>';
        let net;
        try { net = await A.loadNetwork(); }
        catch (err) {
            host.innerHTML = `<p class="an-empty">The names could not be loaded: ${esc(err.message)}</p>`;
            return;
        }
        if (mine !== seq || type !== S.type || cargos !== S.cargos) return;
        const D = A.data, by = new Map();
        let named = 0, valuedAlone = 0;
        for (const c of cargos) {
            const pids = [...new Set(net.merchants[c])];
            if (!pids.length) continue;
            named++;
            const v = D.cargos.value[c];
            for (const p of pids) {
                if (!by.has(p)) by.set(p, {n: 0, value: 0, valued: 0});
                const e = by.get(p);
                e.n++;
                if (pids.length === 1 && v !== null) { e.value += v; e.valued++; valuedAlone++; }
            }
        }
        const ranked = [...by].sort((a, b) => b[1].n - a[1].n || a[0] - b[0]);
        const top = ranked.slice(0, 15);
        const topSet = new Set(ranked.slice(0, Math.max(1, Math.round(ranked.length / 10))).map(r => r[0]));
        const inTop = cargos.filter(c => net.merchants[c].some(p => topSet.has(p))).length;
        const name = p => net.names.get(p) || `name group ${p}`;
        const more = document.createElement("p");
        more.className = "an-how";
        more.innerHTML = 'Who traded with whom is on the <a href="network.html">merchant network page</a>.';
        AnalysisCharts.card(host, {
            id: "merchants",
            title: `Merchants named most often (${typeName(type)})`,
            notes: notes("Name groups, not reconciled people: identical spellings within a time window, so one person "
                + "under two spellings is split and namesakes may be joined.",
                `${fmt(named)} of ${fmt(cargos.length)} cargos name a merchant; ${fmt(ranked.length)} name groups. `
                + `The most frequent tenth of them appear in ${named ? fmt(100 * inTop / named) : 0}% of the cargos that name one.`,
                `Beside each bar: cargos, then the stated value and the number of cargos it comes from. Values are summed `
                + `only from cargos naming that merchant alone (${fmt(valuedAlone)} such valued cargos); a cargo with several `
                + "merchants counts once for each.", spanNote(S.tl)),
            csv: {header: ["name_group_id", "name_as_written", "customs_type", "cargos", "valued_cargos_alone",
                "value_pence_alone"],
                rows: ranked.map(([p, e]) => [p, name(p), type, e.n, e.valued, e.value])},
            draw: top.length ? width => AnalysisCharts.hbars({width, label: "Merchants by number of cargos", rightWidth: 140,
                rows: top.map(([p, e]) => ({label: name(p),
                    segments: [{label: "cargos", color: C.blue, value: e.n}],
                    right: `${fmt(e.n)}${e.valued ? `; ${pounds(e.value)} in ${fmt(e.valued)}` : ""}`,
                    tip: `<strong>${esc(name(p))}</strong> (name group ${p})<br>${fmt(e.n)} cargos`
                        + (e.valued ? `<br>${pounds(e.value)} stated in ${fmt(e.valued)} cargos of their own` : "")}))}) : null,
            after: more
        });
        window.mlcaAnalysis.merchants = mine;
    }

    // ── the Jupyter notebook ────────────────────────────────────────────────
    // notebooks/analysis_tab.ipynb rebuilds these views from the public tables. The copy
    // downloaded here has its settings cell rewritten to match what is on screen.

    const pyValue = v => v === null || v === undefined ? "None" : v === true ? "True" : v === false ? "False"
        : JSON.stringify(v);

    async function packIds(ids) {
        const stream = new Blob([ids.join("\n")]).stream().pipeThrough(new CompressionStream("gzip"));
        const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        let s = "";
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(s);
    }

    // Which cargos? "All of the types, directions and years", the same without the undated
    // ladings (what the Table shows by default), or else the cargos listed one by one.
    async function selectionSettings() {
        const D = A.data, {mask} = S.sel, ctx = S.ctx.mask;
        let same = true, sameDated = true;
        for (let c = 0; c < D.cargos.n; c++) {
            const dated = D.ladings.mich_year[D.cargos.lading[c]] > 0;
            if (mask[c] !== ctx[c]) same = false;
            if (mask[c] !== (dated ? ctx[c] : 0)) sameDated = false;
        }
        if (same) return {SELECTED: null, INCLUDE_UNDATED: true};
        if (sameDated) return {SELECTED: null, INCLUDE_UNDATED: false};
        const ids = [];
        for (let c = 0; c < D.cargos.n; c++) {
            if (mask[c]) ids.push(D.ladings.id[D.cargos.lading[c]] + "-" + D.cargos.no[c]);
        }
        return {SELECTED: await packIds(ids), INCLUDE_UNDATED: true};
    }

    async function downloadNotebook() {
        const response = await fetch("notebooks/analysis_tab.ipynb", {cache: "no-cache"});
        if (!response.ok) throw new Error(`the notebook could not be fetched (${response.status})`);
        const nb = await response.json();
        const D = A.data, key = k => k === null || k === undefined ? null : D.meta.concepts[k].key;
        const both = filterState.import !== false && filterState.export !== false;
        const settings = {
            CUSTOMS_TYPE: S.type,
            TYPES: filterState.visibleTypes,
            DIRECTIONS: both ? null : ["import", "export"].filter(d => filterState[d] !== false),
            YEARS: filterState.yearRange?.length === 2 ? filterState.yearRange : null,
            FOCUS: key(S.focus),
            GOODS: S.goods.map(key),
            PER_100: STATE.per100,
            VALUE_SCOPE: STATE.valueScope,
            NO_UNIT_PANEL: STATE.noUnit,
            ...await selectionSettings(),
            DATA_URL: new URL("data/tables/", location.href).href,
        };
        const cell = nb.cells.find(c => (c.metadata.tags || []).includes("settings"));
        const filtered = S.sel.kinds.length ? ` Filtered by ${S.sel.kinds.join(" and ")}.` : "";
        cell.source = [`# As on the Analysis tab, ${new Date().toISOString().slice(0, 10)}: `
            + `${S.sel.nCargos.toLocaleString("en-GB")} cargos.${filtered}\n`,
            ...Object.entries(settings).map(([k, v]) => `${k} = ${pyValue(v)}\n`)];
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([JSON.stringify(nb, null, 1)], {type: "application/x-ipynb+json"}));
        a.download = "LCA_analysis.ipynb";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }

    // ── wiring ──────────────────────────────────────────────────────────────

    let resizeTimer = null, lastWidth = 0;
    function redraw() {
        if (!visible()) return;
        const width = $id("analysisPane").clientWidth;
        if (width === lastWidth) return;
        lastWidth = width;
        AnalysisCharts.hideTip();
        document.querySelectorAll("#anViews .an-card").forEach(c => c._draw && c._draw());
    }

    $(() => {
        $("#analysis-tab").on("shown.bs.tab", () => {
            if (!ladings) status("Waiting for the accounts to load…");
            else if (drawnSeq === seq) redraw();
            else schedule();
        });
        $("#anNotebook").on("click", () => downloadNotebook().catch(err => {
            console.error("[analysis]", err);
            status("The notebook could not be made: " + err.message, true);
        }));
        $("#viewTabs").on("hide.bs.tab", () => AnalysisCharts.hideTip());
        window.addEventListener("resize", () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(redraw, 150);
        });
        window.addEventListener("scroll", () => AnalysisCharts.hideTip(), {passive: true});
    });
})();
