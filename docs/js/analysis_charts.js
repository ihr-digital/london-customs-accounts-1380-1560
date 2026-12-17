// analysis_charts.js
//
// Small SVG chart kit for the Analysis tab. Every chart is one self-contained SVG
// (presentation attributes only, legend inside), so what is on screen is what the SVG
// and PNG downloads contain. Hover and keyboard share one tooltip: each plot is a tab
// stop, arrow keys step through its marks, Enter acts on the mark where it has an action.

const AnalysisCharts = (() => {
    const NS = "http://www.w3.org/2000/svg";
    const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";
    const INK = "#191919", MUTED = "#5f5f5f", GRID = "#e6e6e6", AXIS = "#b0b0b0";
    // Reference palette (dataviz skill), in its validated fixed order.
    const C = {
        blue: "#257de0", orange: "#f47230", aqua: "#00b894", yellow: "#f2a600",
        magenta: "#ee7fac", none: "#d4d4d4", partial: "#a9cbf3"
    };
    let uid = 0;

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

    function esc(s) {
        return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function fmt(n) {
        if (n === null || n === undefined || Number.isNaN(n)) return "";
        const a = Math.abs(n);
        return n.toLocaleString("en-GB", {maximumFractionDigits: a >= 100 ? 0 : a >= 10 ? 1 : 2});
    }

    const compact = n => n >= 1e6 ? fmt(n / 1e6) + "M" : n >= 1e4 ? fmt(Math.round(n / 100) / 10) + "k" : fmt(n);

    function niceMax(v) {
        if (!(v > 0)) return 1;
        const p = Math.pow(10, Math.floor(Math.log10(v)));
        for (const m of [1, 2, 3, 4, 5, 6, 8, 10]) if (v <= m * p) return m * p;
        return 10 * p;
    }

    const clip = (s, chars) => s.length > chars ? s.slice(0, Math.max(1, chars - 1)) + "…" : s;

    function svgRoot(width, height, label) {
        const svg = el("svg", {width, height, viewBox: `0 0 ${width} ${height}`, role: "group",
            "aria-label": label, xmlns: NS});
        svg.style.maxWidth = "100%";
        svg.style.height = "auto";
        return svg;
    }

    function hatch(svg) {
        const id = "anHatch" + (++uid);
        const p = el("pattern", {id, patternUnits: "userSpaceOnUse", width: 6, height: 6,
            patternTransform: "rotate(45)"}, el("defs", {}, svg));
        el("rect", {width: 6, height: 6, fill: "#f8f8f8"}, p);
        el("line", {x1: 0, y1: 0, x2: 0, y2: 6, stroke: "#dedede", "stroke-width": 1.5}, p);
        return `url(#${id})`;
    }

    // Legend rows inside the SVG; returns the height used.
    function legend(svg, items, width, y = 0) {
        let x = 2, row = 0;
        for (const it of items) {
            const w = 22 + it.label.length * 6.2;
            if (x + w > width && x > 2) { x = 2; row++; }
            const cy = y + row * 17 + 8;
            if (it.line) el("line", {x1: x, x2: x + 12, y1: cy, y2: cy, stroke: it.color, "stroke-width": 2,
                "stroke-dasharray": "3 2"}, svg);
            else el("rect", {x, y: cy - 5, width: 11, height: 10, rx: 2, fill: it.color,
                stroke: it.stroke || "none"}, svg);
            text(svg, x + 15, cy + 4, it.label);
            x += w;
        }
        return (row + 1) * 17;
    }

    // ── tooltip, shared by hover and keyboard ───────────────────────────────
    let tip = null, live = null;
    function ensureTip() {
        if (tip) return;
        tip = document.createElement("div");
        tip.className = "an-tip";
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
        const left = Math.min(Math.max(4, x + 12), window.innerWidth - w - 4);
        const top = y + 14 + h > window.innerHeight ? y - h - 10 : y + 14;
        tip.style.left = left + "px";
        tip.style.top = Math.max(4, top) + "px";
    }

    function hideTip() { if (tip) tip.hidden = true; }

    // marks: [{node (hit target), tip (html), act?}] in reading order.
    function interact(group, marks, label) {
        if (!marks.length) return;
        group.setAttribute("tabindex", "0");
        group.setAttribute("role", "application");
        group.setAttribute("aria-label", label + ": use arrow keys to read values");
        group.classList.add("an-plot");
        let at = -1, ring = null;
        const focusMark = i => {
            at = Math.max(0, Math.min(marks.length - 1, i));
            const m = marks[at];
            if (ring) ring.remove();
            const b = m.node.getBBox();
            ring = el("rect", {x: b.x - 1, y: b.y - 1, width: b.width + 2, height: b.height + 2,
                fill: "none", stroke: INK, "stroke-width": 1.5, "pointer-events": "none",
                class: "an-ring"}, group);
            const r = m.node.getBoundingClientRect();
            showTip(m.tip, r.left + r.width / 2, r.top + Math.min(r.height, 60));
            live.textContent = tip.textContent;
        };
        const clear = () => { if (ring) ring.remove(); ring = null; hideTip(); };
        group.addEventListener("keydown", e => {
            const step = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1,
                PageDown: 10, PageUp: -10}[e.key];
            if (step) focusMark(at < 0 ? 0 : at + step);
            else if (e.key === "Home") focusMark(0);
            else if (e.key === "End") focusMark(marks.length - 1);
            else if (e.key === "Escape") clear();
            else if ((e.key === "Enter" || e.key === " ") && at >= 0 && marks[at].act) marks[at].act();
            else return;
            e.preventDefault();
        });
        group.addEventListener("focus", () => focusMark(at < 0 ? 0 : at));
        group.addEventListener("blur", clear);
        for (const m of marks) {
            m.node.addEventListener("pointermove", e => showTip(m.tip, e.clientX, e.clientY));
            m.node.addEventListener("pointerleave", hideTip);
            if (m.act) {
                m.node.style.cursor = "pointer";
                m.node.addEventListener("click", m.act);
            }
        }
    }

    // ── time panels (small multiples sharing one year axis) ─────────────────
    // o: {width, years[], coverage[] (0..1 per year), gap[] (no account and nothing recorded),
    //     panels:[{title, series:[{label,color,
    //     values[]}], note[] (per year: true = recorded, but not in this measure), tip(i),
    //     max?}], columns, panelHeight, legend:[], label, yfmt}
    function timePanels(o) {
        const width = o.width;
        const cols = Math.max(1, Math.min(o.columns || 3, Math.floor(width / 250) || 1, o.panels.length));
        const gap = 14;
        const pw = (width - gap * (cols - 1)) / cols;
        const ph = o.panelHeight || 150;
        const rows = Math.ceil(o.panels.length / cols);
        const items = [...(o.legend || []),
            {label: "no surviving account", color: "#ededed", stroke: "#c9c9c9"},
            {label: "year covered in part", color: C.partial}];
        const legendH = Math.ceil(items.reduce((s, i) => s + 22 + i.label.length * 6.2, 0) / Math.max(1, width - 40)) * 17 + 6;
        const svg = svgRoot(width, rows * ph + (rows - 1) * 8 + legendH, o.label);
        const gapFill = hatch(svg);
        legend(svg, items, width);
        const n = o.years.length;

        o.panels.forEach((panel, p) => {
            const x0 = (p % cols) * (pw + gap), y0 = legendH + Math.floor(p / cols) * (ph + 8);
            const g = el("g", {transform: `translate(${x0},${y0})`, class: "an-panel",
                "data-panel": panel.title}, svg);
            const left = 40, right = 4, top = 20, bottom = 26;
            const iw = pw - left - right, ih = ph - top - bottom;
            const bw = iw / Math.max(1, n);
            const totals = o.years.map((_, i) => panel.series.reduce((s, se) => s + (se.values[i] || 0), 0));
            const max = niceMax(panel.max !== undefined ? panel.max : Math.max(0, ...totals));
            const sy = v => top + ih - (v / max) * ih;
            text(g, 0, 12, clip(panel.title, Math.floor(pw / 6.6)), {"font-size": 12, "font-weight": 600, fill: INK});
            // gaps: years no account of this kind survives for (and nothing is plotted)
            for (let i = 0; i < n; i++) {
                if (o.gap[i]) {
                    el("rect", {x: left + i * bw, y: top, width: bw + 0.3, height: ih, fill: gapFill,
                        class: "an-gap", "data-year": o.years[i]}, g);
                }
            }
            for (const f of [0.5, 1]) {
                el("line", {x1: left, x2: left + iw, y1: sy(max * f), y2: sy(max * f), stroke: GRID}, g);
                text(g, left - 4, sy(max * f) + 4, (o.yfmt || compact)(max * f), {"text-anchor": "end", "font-size": 10});
            }
            el("line", {x1: left, x2: left + iw, y1: top + ih, y2: top + ih, stroke: AXIS}, g);
            text(g, left - 4, top + ih + 4, "0", {"text-anchor": "end", "font-size": 10});

            const barW = Math.max(1, Math.min(24, bw - (bw > 4 ? 2 : 0)));
            for (let i = 0; i < n; i++) {
                const x = left + i * bw + (bw - barW) / 2;
                let base = 0;
                const present = panel.series.filter(se => se.values[i] > 0);
                present.forEach((se, k) => {
                    const v = se.values[i];
                    const y1 = sy(base), y = sy(base + v);
                    const sep = k > 0 && y1 - y > 3 ? 1 : 0;
                    const h = Math.max(1, y1 - y - sep);
                    const topmost = k === present.length - 1;
                    const attrs = {fill: se.color, class: "an-bar", "data-year": o.years[i],
                        "data-v": v, "data-series": se.label};
                    if (topmost && barW >= 6 && h >= 4) {
                        el("path", {d: `M${x},${y1 - sep}v${-(h - 3)}q0,-3 3,-3h${barW - 6}q3,0 3,3v${h - 3}z`, ...attrs}, g);
                    } else {
                        el("rect", {x, y: y1 - sep - h, width: barW, height: h, ...attrs}, g);
                    }
                    base += v;
                });
                if (panel.note && panel.note[i]) {
                    // a hollow diamond above the baseline: recorded, but not countable here
                    const cx = x + barW / 2, cy = top + ih - 6, r = Math.max(2, Math.min(3.5, bw / 2));
                    el("path", {d: `M${cx},${cy - r}l${r},${r}l${-r},${r}l${-r},${-r}z`, fill: "#fff",
                        stroke: INK, "stroke-width": 1, class: "an-other", "data-year": o.years[i]}, g);
                }
                // coverage rug under the axis
                const cov = o.coverage[i];
                el("rect", {x: left + i * bw, y: top + ih + 2, width: Math.max(0.5, bw - (bw > 4 ? 1 : 0)), height: 3,
                    fill: cov >= 0.9 ? "#8a8a8a" : o.gap[i] ? "#ededed" : C.partial,
                    class: "an-rug", "data-year": o.years[i], "data-coverage": cov.toFixed(3)}, g);
            }
            // year labels
            const every = [1, 2, 5, 10, 20, 25, 50].find(s => s * bw >= 30) || 50;
            let lastX = -99;
            for (let i = 0; i < n; i++) {
                if (o.years[i] % every) continue;
                const x = left + i * bw + bw / 2;
                if (x - lastX < 28 || x > left + iw - 8) continue;
                lastX = x;
                text(g, x, top + ih + 17, o.years[i], {"text-anchor": "middle", "font-size": 10});
            }
            const hits = el("g", {}, g);
            const marks = o.years.map((yr, i) => ({
                node: el("rect", {x: left + i * bw, y: top, width: bw, height: ih + 6, fill: "transparent",
                    class: "an-hit", "data-year": yr}, hits),
                tip: panel.tip(i)
            }));
            interact(hits, marks, `${panel.title} by accounting year`);
        });
        return svg;
    }

    // ── horizontal bars (stacked) ───────────────────────────────────────────
    // o: {width, rows:[{label, segments:[{label,color,value}], right, tip, act}], max,
    //     legend, ref (value for a reference line), refLabel, label, percent}
    function hbars(o) {
        const width = o.width;
        const labelW = Math.min(170, Math.max(80, width * 0.26));
        const rightW = o.rightWidth || 70;
        const rowH = 22;
        const items = o.legend || [];
        const legendH = items.length
            ? Math.ceil(items.reduce((s, i) => s + 22 + i.label.length * 6.2, 0) / Math.max(1, width - 40)) * 17 + 6 : 0;
        const top = legendH + (o.refLabel ? 14 : 0);
        const svg = svgRoot(width, top + o.rows.length * rowH + 6, o.label);
        if (items.length) legend(svg, items, width);
        const iw = Math.max(40, width - labelW - rightW);
        const max = o.percent ? 1 : (o.max || niceMax(Math.max(0, ...o.rows.map(r =>
            r.segments.reduce((s, g) => s + g.value, 0)))));
        const marks = [];
        const plot = el("g", {}, svg);
        o.rows.forEach((row, i) => {
            const y = top + i * rowH;
            const total = row.segments.reduce((s, g) => s + g.value, 0);
            text(plot, labelW - 6, y + 14, clip(row.label, Math.floor(labelW / 6.4)), {"text-anchor": "end", fill: INK});
            let x = labelW;
            const present = row.segments.filter(g => g.value > 0);
            present.forEach((g, k) => {
                const w = (o.percent ? (total ? g.value / total : 0) : g.value / max) * iw;
                el("rect", {x, y: y + 4, width: Math.max(0.5, w - (k < present.length - 1 && w > 3 ? 2 : 0)),
                    height: 13, rx: !o.percent && k === present.length - 1 && w > 8 ? 3 : 0, fill: g.color,
                    class: "an-seg", "data-row": row.label, "data-series": g.label, "data-v": g.value}, plot);
                x += w;
            });
            text(plot, labelW + iw + 6, y + 14, row.right, {"font-size": 10.5});
            marks.push({node: el("rect", {x: 0, y: y + 1, width, height: rowH - 2, fill: "transparent"}, plot),
                tip: row.tip, act: row.act});
        });
        if (o.ref !== undefined) {
            const x = labelW + (o.ref / max) * iw;
            el("line", {x1: x, x2: x, y1: top - 2, y2: top + o.rows.length * rowH, stroke: INK,
                "stroke-width": 1, "stroke-dasharray": "3 2", "pointer-events": "none"}, plot);
            text(svg, x, top - 4, o.refLabel, {"text-anchor": "middle", "font-size": 10});
        }
        interact(plot, marks, o.label);
        return svg;
    }

    // ── lanes along a time axis (coverage strip, lading strip) ──────────────
    // o: {width, from, to (decimal years), lanes:[{label, marks:[{x0,x1,fill,stroke,tip,act,
    //     data}]}], legend, laneHeight, label}
    function lanes(o) {
        const width = o.width;
        const labelW = Math.min(110, Math.max(64, width * 0.16));
        const laneH = o.laneHeight || 26;
        const items = o.legend || [];
        const legendH = items.length
            ? Math.ceil(items.reduce((s, i) => s + 22 + i.label.length * 6.2, 0) / Math.max(1, width - 40)) * 17 + 6 : 0;
        const svg = svgRoot(width, legendH + o.lanes.length * laneH + 20, o.label);
        if (items.length) legend(svg, items, width);
        const iw = width - labelW - 6;
        const sx = v => labelW + (v - o.from) / Math.max(0.01, o.to - o.from) * iw;
        const axisY = legendH + o.lanes.length * laneH;
        const every = [1, 2, 5, 10, 20, 25, 50].find(s => s / Math.max(0.01, o.to - o.from) * iw >= 34) || 50;
        for (let y = Math.ceil(o.from / every) * every; y <= o.to; y += every) {
            el("line", {x1: sx(y), x2: sx(y), y1: legendH, y2: axisY, stroke: GRID}, svg);
            text(svg, sx(y), axisY + 14, y, {"text-anchor": "middle", "font-size": 10});
        }
        o.lanes.forEach((lane, i) => {
            const y = legendH + i * laneH;
            text(svg, labelW - 6, y + laneH / 2 + 4, lane.label, {"text-anchor": "end", fill: INK});
            el("line", {x1: labelW, x2: width - 6, y1: y + laneH - 0.5, y2: y + laneH - 0.5, stroke: GRID}, svg);
            const g = el("g", {class: "an-lane", "data-lane": lane.label}, svg);
            const marks = lane.marks.map(m => {
                const x = sx(m.x0), w = Math.max(m.minWidth || 1.5, sx(m.x1) - x);
                const node = el("rect", {x, y: y + 4, width: w, height: laneH - 9, fill: m.fill,
                    stroke: m.stroke || "none", ...(m.data || {})}, g);
                return {node, tip: m.tip, act: m.act};
            });
            interact(g, marks, lane.label);
        });
        return svg;
    }

    // ── cards: title, notes, chart, downloads, table view ───────────────────
    function csvText(header, rows) {
        const cell = v => {
            const s = v === null || v === undefined ? "" : String(v);
            // a leading = + @ would be run as a formula by a spreadsheet
            return '"' + (/^[=+@]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
        };
        return [header, ...rows].map(r => r.map(cell).join(",")).join("\r\n");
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

    // The chart with its title and notes written into it, so the file stands alone.
    function standalone(svg, title, notes) {
        const width = Math.max(480, +svg.getAttribute("width"));
        const head = [...wrap(title, Math.floor(width / 7.6)).map(s => [s, 14, 600, INK])];
        const foot = notes.concat("London Customs Accounts, ed. Stuart Jenks; "
            + "https://docuracy.github.io/London_Customs_Accounts/")
            .flatMap(n => wrap(n, Math.floor(width / 5.9)).map(s => [s, 11, 400, MUTED]));
        const bodyH = +svg.getAttribute("height");
        const headH = head.length * 19 + 8;
        const height = headH + bodyH + foot.length * 15 + 20;
        const out = svgRoot(width + 20, height, title);
        out.style.maxWidth = "";
        out.style.height = "";
        el("rect", {width: width + 20, height, fill: "#ffffff"}, out);
        head.forEach(([s, size, weight, fill], i) =>
            text(out, 10, 18 + i * 19, s, {"font-size": size, "font-weight": weight, fill}));
        const body = el("g", {transform: `translate(10,${headH})`}, out);
        for (const child of svg.childNodes) body.appendChild(child.cloneNode(true));
        body.querySelectorAll(".an-ring").forEach(n => n.remove());
        foot.forEach(([s, size, weight, fill], i) =>
            text(out, 10, headH + bodyH + 18 + i * 15, s, {"font-size": size, "font-weight": weight, fill}));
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

    // o: {id, title, notes:[], csv:{header, rows}, draw(width) -> svg | null, empty,
    //     controls (DOM node), after (DOM node)}
    function card(host, o) {
        host.innerHTML = "";
        const h = document.createElement("h3");
        h.className = "an-title";
        h.id = o.id + "-title";
        h.textContent = o.title;
        host.appendChild(h);
        if (o.controls) host.appendChild(o.controls);
        const notes = document.createElement("div");
        notes.className = "an-notes";
        for (const n of o.notes || []) {
            const p = document.createElement("p");
            p.textContent = n;
            notes.appendChild(p);
        }
        host.appendChild(notes);
        const box = document.createElement("div");
        box.className = "an-chart";
        host.appendChild(box);
        const draw = () => {
            box.innerHTML = "";
            const width = Math.max(280, Math.floor(box.clientWidth || host.clientWidth || 800));
            const svg = o.draw ? o.draw(width) : null;
            if (svg) box.appendChild(svg);
            else box.innerHTML = `<p class="an-empty">${esc(o.empty || "Nothing in the selection to chart here.")}</p>`;
        };
        draw();
        host._draw = draw;
        if (o.after) host.appendChild(o.after);
        if (!o.csv || !o.csv.rows.length) return;

        const bar = document.createElement("div");
        bar.className = "an-actions";
        const button = (label, action, fn) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "btn btn-sm btn-outline-secondary";
            b.textContent = label;
            b.dataset.action = action;
            b.addEventListener("click", () => fn(b));
            bar.appendChild(b);
        };
        const table = document.createElement("div");
        table.className = "an-table table-responsive";
        table.hidden = true;
        const chartSvg = () => box.querySelector("svg");
        button("Download the data behind this chart (CSV)", "csv", () =>
            save(new Blob(["﻿" + csvText(o.csv.header, o.csv.rows)], {type: "text/csv;charset=utf-8"}),
                `LCA_${o.id}.csv`));
        if (o.draw) {
            button("SVG", "svg", () => {
                const svg = chartSvg();
                if (svg) save(new Blob([serialise(standalone(svg, o.title, o.notes || []))],
                    {type: "image/svg+xml"}), `LCA_${o.id}.svg`);
            });
            button("PNG", "png", () => {
                const svg = chartSvg();
                if (svg) downloadPNG(standalone(svg, o.title, o.notes || []), `LCA_${o.id}.png`);
            });
        }
        button("Show table", "table", b => {
            table.hidden = !table.hidden;
            b.textContent = table.hidden ? "Show table" : "Hide table";
            b.setAttribute("aria-expanded", String(!table.hidden));
            if (!table.hidden && !table.firstChild) {
                const shown = o.csv.rows.slice(0, 300);
                table.innerHTML = `<table class="table table-sm table-striped"><thead><tr>`
                    + o.csv.header.map(c => `<th scope="col">${esc(c)}</th>`).join("") + "</tr></thead><tbody>"
                    + shown.map(r => "<tr>" + r.map(c => `<td>${esc(c)}</td>`).join("") + "</tr>").join("")
                    + "</tbody></table>"
                    + (shown.length < o.csv.rows.length
                        ? `<p class="an-empty">First ${shown.length} of ${fmt(o.csv.rows.length)} rows; the CSV has all.</p>` : "");
            }
        });
        host.appendChild(bar);
        host.appendChild(table);
    }

    return {card, timePanels, hbars, lanes, hideTip, fmt, esc, colours: C};
})();
