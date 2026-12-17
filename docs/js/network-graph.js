// network-graph.js: draws one network on a canvas (d3 force layout), with drag, zoom,
// click on a name or a line, a time window over fixed positions, and picture exports.

(function () {
"use strict";

const COLOURS = {
    member: "#d9480f",
    other: "#7f9bb8",
    master: "#0b7285",
    status: {alien: "#c2255c", hanse: "#1c7ed6", spanish: "#e8a400", denizen: "#2b8a3e", mixed: "#7048e8", none: "#adb5bd"},
    // distinct hues for groups and components; the tail is grey
    groups: ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2", "#17becf", "#bcbd22", "#3b5bdb"],
    rest: "#b8bec4",
};
const STATUS_NAMES = ["denizen", "alien", "hanse", "spanish"];

function statusKey(mask) {
    const on = STATUS_NAMES.filter((_, i) => mask & (1 << i));
    return on.length === 0 ? "none" : on.length === 1 ? on[0] : "mixed";
}

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

class NetGraph {
    constructor(canvas, handlers) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");
        this.handlers = handlers;
        this.nodes = [];
        this.edges = [];
        this.byId = new Map();
        this.positions = new Map();       // kept across rebuilds, so a filter does not reshuffle
        this.window = null;               // [fromYear, toYear] or null for the whole period
        this.sizeBy = "weighted";
        this.colourBy = "role";
        this.selected = null;
        this.paused = false;
        this.charge = 90;
        this.distance = 50;
        this.caption = null;              // lines drawn on the canvas while recording
        this.transform = d3.zoomIdentity;
        this.drawn = 0;

        this.sim = d3.forceSimulation([])
            .on("tick", () => this.draw())
            .stop();

        const sel = d3.select(canvas);
        const pointNode = ev => {
            const [x, y] = this.transform.invert(d3.pointer(ev, canvas));
            return this.nodeAt(x, y);
        };
        sel.call(d3.drag()
            .container(canvas)
            .subject(ev => {
                const n = pointNode(ev.sourceEvent);
                return n ? {node: n, x: this.transform.applyX(n.x), y: this.transform.applyY(n.y)} : null;
            })
            .on("start", () => {})
            .on("drag", ev => {
                const n = ev.subject.node;
                n.fx = n.x = this.transform.invertX(ev.x);
                n.fy = n.y = this.transform.invertY(ev.y);
                this.positions.set(n.id, {x: n.x, y: n.y, fx: n.fx, fy: n.fy});
                if (!this.paused && !this.window) this.sim.alpha(0.2).restart();
                else this.draw();
            }));
        this.zoom = d3.zoom().scaleExtent([0.08, 8])
            .filter(ev => (ev.type === "wheel" || !pointNode(ev)) && !ev.button)
            .on("zoom", ev => {
                this.transform = ev.transform;
                if (ev.sourceEvent) this.userMoved = true;
                this.draw();
            });
        sel.call(this.zoom).on("dblclick.zoom", null);

        canvas.addEventListener("click", ev => {
            const [x, y] = this.transform.invert(d3.pointer(ev, canvas));
            const n = this.nodeAt(x, y);
            if (n) return this.handlers.node(n.id);
            const e = this.edgeAt(x, y);
            if (e) return this.handlers.edge(e.a, e.b);
        });
        canvas.addEventListener("mousemove", ev => {
            const [x, y] = this.transform.invert(d3.pointer(ev, canvas));
            const n = this.nodeAt(x, y), e = n ? null : this.edgeAt(x, y);
            canvas.style.cursor = n || e ? "pointer" : "grab";
            const tip = n ? `${n.label} (${n.role}${n.member ? ", member" : ""})`
                : e ? `${this.byId.get(e.a).label} — ${this.byId.get(e.b).label}: ${+this.edgeWeight(e).toFixed(2)}` : "";
            if (canvas.title !== tip) canvas.title = tip;
        });
        new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
        this.resize();
    }

    resize() {
        const box = this.canvas.parentElement.getBoundingClientRect();
        const w = Math.max(200, Math.floor(box.width)), h = Math.max(200, Math.floor(box.height));
        const r = window.devicePixelRatio || 1;
        if (this.canvas.width !== w * r || this.canvas.height !== h * r) {
            this.canvas.width = w * r;
            this.canvas.height = h * r;
            this.canvas.style.width = w + "px";
            this.canvas.style.height = h + "px";
        }
        this.width = w;
        this.height = h;
        if (this.nodes.length && !this.userMoved) this.fit();
        this.draw();
    }

    setData(net, measures) {
        this.proj = net.proj;
        const old = this.positions;
        this.nodes = net.nodes.map((n, i) => {
            const m = {degree: 0, weighted: 0, betweenness: 0, component: 0, community: 0};
            if (measures) for (const k of Object.keys(m)) m[k] = measures[k][i];
            const p = old.get(n.id);
            const angle = i * 2.399963, radius = 12 * Math.sqrt(i + 1);
            return Object.assign({}, n, m, p ? {x: p.x, y: p.y, fx: p.fx, fy: p.fy}
                : {x: radius * Math.cos(angle), y: radius * Math.sin(angle)});
        });
        this.byId = new Map(this.nodes.map(n => [n.id, n]));
        this.edges = net.edges;
        this.links = this.edges.map(e => ({source: e.a, target: e.b, w: e.w}));
        this.maxW = this.edges.reduce((m, e) => Math.max(m, e.w), 0) || 1;
        this.userMoved = false;
        this.applyWindow();          // before any drawing: the lines must match the new names
        this.relayout(false);
    }

    forces() {
        const deg = new Map();
        for (const l of this.links) {
            const s = l.source.id || l.source, t = l.target.id || l.target;
            deg.set(s, (deg.get(s) || 0) + 1);
            deg.set(t, (deg.get(t) || 0) + 1);
        }
        this.sim.nodes(this.nodes)
            .force("link", d3.forceLink(this.links).id(d => d.id).distance(this.distance)
                .strength(l => 0.7 / Math.sqrt(Math.min(deg.get(l.source.id || l.source) || 1, deg.get(l.target.id || l.target) || 1))))
            .force("charge", d3.forceManyBody().strength(-this.charge).distanceMax(600))
            .force("x", d3.forceX(0).strength(0.06))
            .force("y", d3.forceY(0).strength(0.08))
            .force("collide", d3.forceCollide(d => this.radius(d) + 2));
    }

    // lay out at once (so exports and the first view are settled), then idle
    relayout(fresh) {
        if (fresh) {
            this.nodes.forEach((n, i) => {
                const angle = i * 2.399963, radius = 12 * Math.sqrt(i + 1);
                n.x = radius * Math.cos(angle); n.y = radius * Math.sin(angle);
                n.fx = n.fy = null; n.vx = n.vy = 0;
            });
            this.positions.clear();
        }
        this.forces();
        this.sim.stop().alpha(1);
        const t0 = performance.now();
        const steps = this.nodes.length > 600 ? 120 : 260;
        for (let i = 0; i < steps && performance.now() - t0 < 1200; i++) this.sim.tick();
        for (const n of this.nodes) this.positions.set(n.id, {x: n.x, y: n.y, fx: n.fx, fy: n.fy});
        this.userMoved = false;
        this.fit();
        if (!this.paused && !this.window && this.sim.alpha() > 0.01) this.sim.restart();
        this.draw();
    }

    setForces(charge, distance) {
        this.charge = charge;
        this.distance = distance;
        this.forces();
        if (!this.paused && !this.window) this.sim.alpha(0.5).restart();
        else {
            this.sim.alpha(0.5);
            for (let i = 0; i < 80; i++) this.sim.tick();
            this.draw();
        }
    }

    setPaused(p) {
        this.paused = p;
        if (p) this.sim.stop();
        else if (!this.window) this.sim.alpha(0.4).restart();
    }

    unpin() {
        for (const n of this.nodes) n.fx = n.fy = null;
        for (const p of this.positions.values()) p.fx = p.fy = null;
        if (!this.paused && !this.window) this.sim.alpha(0.3).restart();
    }

    setWindow(w) {
        const was = this.window;
        this.window = w;
        // positions stay fixed while looking through time
        if (w) this.sim.stop();
        else if (was && !this.paused) this.draw();
        this.applyWindow();
        this.draw();
    }

    edgeWeight(e) {
        if (!this.window) return e.w;
        const [from, to] = this.window;
        const inside = y => y >= from && y <= to;
        let w = 0;
        if (this.proj === "ss") {
            for (const x of e.ev) if (x.a.some(inside) && x.b.some(inside)) w += x.w;
        } else {
            for (const [y, x] of e.ev) if (inside(y)) w += x;
        }
        return w;
    }

    applyWindow() {
        const weighted = new Map(), degree = new Map();
        this.live = [];
        for (const e of this.edges) {
            const w = this.edgeWeight(e);
            if (w <= 0) continue;
            this.live.push([e, w]);
            for (const id of [e.a, e.b]) {
                weighted.set(id, (weighted.get(id) || 0) + w);
                degree.set(id, (degree.get(id) || 0) + 1);
            }
        }
        for (const n of this.nodes) {
            n.windowWeighted = weighted.get(n.id) || 0;
            n.windowDegree = degree.get(n.id) || 0;
            n.active = !this.window || degree.has(n.id) || n.years.some(y => y >= this.window[0] && y <= this.window[1]);
        }
        const key = {weighted: "weighted", degree: "degree", betweenness: "betweenness", ladings: "ladings"}[this.sizeBy];
        this.maxSize = this.nodes.reduce((m, n) => Math.max(m, n[key] || 0), 0) || 1;
    }

    radius(n) {
        let v = {weighted: n.weighted, degree: n.degree, betweenness: n.betweenness, ladings: n.ladings}[this.sizeBy] || 0;
        if (this.window && this.sizeBy === "weighted") v = n.windowWeighted || 0;
        if (this.window && this.sizeBy === "degree") v = n.windowDegree || 0;
        const small = this.nodes.length > 300 ? 0.7 : 1;
        return small * (3.5 + 11 * Math.sqrt(v / (this.maxSize || 1)));
    }

    colour(n) {
        if (this.colourBy === "status") {
            return n.role === "master" ? "#ffffff" : COLOURS.status[statusKey(n.status)];
        }
        if (this.colourBy === "community") return COLOURS.groups[n.community] || COLOURS.rest;
        if (this.colourBy === "component") return COLOURS.groups[n.component] || COLOURS.rest;
        return n.role === "master" ? COLOURS.master : n.member ? COLOURS.member : COLOURS.other;
    }

    legend() {
        if (this.colourBy === "status") {
            return [["denizen", COLOURS.status.denizen, "circle"], ["alien", COLOURS.status.alien, "circle"],
                ["Hanse", COLOURS.status.hanse, "circle"], ["Spanish", COLOURS.status.spanish, "circle"],
                ["more than one", COLOURS.status.mixed, "circle"], ["not stated", COLOURS.status.none, "circle"],
                ["master (square)", "#ffffff", "square"]];
        }
        if (this.colourBy === "community" || this.colourBy === "component") {
            const what = this.colourBy === "community" ? "group" : "component";
            const n = this.nodes.reduce((m, x) => Math.max(m, x[this.colourBy] + 1), 0);
            const out = [];
            for (let i = 0; i < Math.min(n, 6); i++) out.push([`${what} ${i + 1}`, COLOURS.groups[i], "circle"]);
            if (n > 6) out.push([`${n - 6} more ${what}s`, COLOURS.rest, "circle"]);
            return out;
        }
        const out = [];
        if (this.nodes.some(n => n.member)) out.push(["cluster member", COLOURS.member, "circle"]);
        if (this.nodes.some(n => n.role === "merchant" && !n.member)) out.push(["other merchant", COLOURS.other, "circle"]);
        if (this.nodes.some(n => n.role === "master")) out.push(["shipmaster (square)", COLOURS.master, "square"]);
        return out;
    }

    nodeAt(x, y) {
        let best = null, bestD = Infinity;
        for (const n of this.nodes) {
            if (!n.active) continue;
            const d = Math.hypot(n.x - x, n.y - y);
            if (d <= this.radius(n) + 3 / this.transform.k && d < bestD) { best = n; bestD = d; }
        }
        return best;
    }

    edgeAt(x, y) {
        let best = null, bestD = 5 / this.transform.k;
        for (const [e] of this.live || []) {
            const a = this.byId.get(e.a), b = this.byId.get(e.b);
            const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy || 1;
            const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len));
            const d = Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
            if (d < bestD) { best = e; bestD = d; }
        }
        return best;
    }

    bounds() {
        const xs = this.nodes.map(n => n.x), ys = this.nodes.map(n => n.y);
        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }

    fitTransform(w, h, top, bottom) {
        if (!this.nodes.length) return d3.zoomIdentity.translate(w / 2, h / 2);
        const [x0, y0, x1, y1] = this.bounds();
        const room = h - top - bottom;
        const side = Math.min(120, w * 0.14);       // room for the names to the right
        const k = Math.min(2.2, 0.94 * Math.min((w - side) / (x1 - x0 + 30), room / (y1 - y0 + 40)));
        return d3.zoomIdentity.translate((w - side) / 2 - k * (x0 + x1) / 2, top + room / 2 - k * (y0 + y1) / 2).scale(k);
    }

    fit() {
        if (!this.width) return;
        let bottom = 6;
        if (this.caption) {                        // keep clear of the caption while recording
            this.ctx.font = "11px system-ui, sans-serif";
            bottom += 15 * this.wrap(this.ctx, this.caption, this.width - 20).length + 8;
        }
        d3.select(this.canvas).call(this.zoom.transform, this.fitTransform(this.width, this.height, 34, bottom));
    }

    // labels in order of importance, skipping any that would overlap one already placed
    labels(k, measure) {
        const order = this.nodes.filter(n => n.active)
            .sort((a, b) => (b.id === this.selected) - (a.id === this.selected)
                || this.radius(b) - this.radius(a) || b.member - a.member);
        const placed = [], out = [];
        const size = 11 / k;
        const limit = this.nodes.length > 250 ? 90 : 160;
        for (const n of order) {
            if (out.length >= limit) break;
            const text = n.label.length > 34 ? n.label.slice(0, 32) + "…" : n.label;
            const w = measure(text) / k, x = n.x + this.radius(n) + 2 / k, y = n.y;
            const box = [x, y - size / 2, x + w, y + size / 2];
            if (n.id !== this.selected && placed.some(p => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue;
            placed.push(box);
            out.push({n, text, x, y});
        }
        return out;
    }

    paint(ctx, t) {
        const k = t.k;
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.scale(k, k);
        const maxW = this.maxW || 1;
        // at most 6,000 lines are drawn; the strongest first, so none of those is lost
        const lines = (this.live || []).slice(0, 6000);
        const sel = this.selected;
        for (const [e, w] of lines) {
            const a = this.byId.get(e.a), b = this.byId.get(e.b);
            const hot = sel && (sel === e.a || sel === e.b || sel === e.a + " " + e.b);
            ctx.strokeStyle = hot ? "rgba(33,37,41,0.85)" : "rgba(110,120,130,0.35)";
            ctx.lineWidth = (0.7 + 5 * Math.sqrt(w / maxW)) / Math.max(1, Math.sqrt(k));
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        for (const n of this.nodes) {
            const r = this.radius(n);
            ctx.globalAlpha = n.active ? 1 : 0.1;
            ctx.fillStyle = this.colour(n);
            ctx.strokeStyle = n.id === sel ? "#000" : n.member && this.colourBy !== "role" ? "#212529"
                : this.colourBy === "status" && n.role === "master" ? COLOURS.master : "#fff";
            ctx.lineWidth = (n.id === sel ? 3 : n.member && this.colourBy !== "role" ? 1.8 : 1) / Math.sqrt(k);
            ctx.beginPath();
            if (n.role === "master") ctx.rect(n.x - r * 0.9, n.y - r * 0.9, r * 1.8, r * 1.8);
            else ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
            ctx.fill(); ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.font = `${11 / k}px system-ui, sans-serif`;
        ctx.textBaseline = "middle";
        ctx.lineJoin = "round";
        const widths = s => ctx.measureText(s).width * k;
        for (const {text, x, y} of this.labels(k, widths)) {
            ctx.strokeStyle = "rgba(255,255,255,0.9)";
            ctx.lineWidth = 3 / k;
            ctx.strokeText(text, x, y);
            ctx.fillStyle = "#212529";
            ctx.fillText(text, x, y);
        }
        ctx.restore();
    }

    paintLegend(ctx, x, y) {
        ctx.font = "12px system-ui, sans-serif";
        ctx.textBaseline = "middle";
        for (const [text, colour, shape] of this.legend()) {
            ctx.fillStyle = colour;
            ctx.strokeStyle = "#495057";
            ctx.lineWidth = 0.7;
            ctx.beginPath();
            if (shape === "square") ctx.rect(x, y - 5, 10, 10); else ctx.arc(x + 5, y, 5, 0, 2 * Math.PI);
            ctx.fill(); ctx.stroke();
            ctx.fillStyle = "#212529";
            ctx.fillText(text, x + 14, y);
            x += 28 + ctx.measureText(text).width;
        }
    }

    draw() {
        const ctx = this.ctx, r = window.devicePixelRatio || 1;
        ctx.setTransform(r, 0, 0, r, 0, 0);
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, this.width, this.height);
        this.paint(ctx, this.transform);
        this.paintLegend(ctx, 10, 14);
        if (this.window) {
            const [a, b] = this.window;
            ctx.font = "600 26px system-ui, sans-serif";
            ctx.textAlign = "right";
            ctx.fillStyle = "#495057";
            ctx.fillText(a === b ? String(a) : `${a}–${b}`, this.width - 12, 40);
            ctx.textAlign = "left";
        }
        if (this.caption) {
            ctx.font = "11px system-ui, sans-serif";
            const lines = this.wrap(ctx, this.caption, this.width - 20);
            ctx.fillStyle = "rgba(255,255,255,0.92)";
            ctx.fillRect(0, this.height - 15 * lines.length - 8, this.width, 15 * lines.length + 8);
            ctx.fillStyle = "#212529";
            lines.forEach((s, i) => ctx.fillText(s, 10, this.height - 15 * (lines.length - i) + 4));
        }
        this.drawn++;
    }

    wrap(ctx, text, width) {
        const out = [];
        for (const para of text.split("\n")) {
            let line = "";
            for (const word of para.split(" ")) {
                const next = line ? line + " " + word : word;
                if (line && ctx.measureText(next).width > width) { out.push(line); line = word; }
                else line = next;
            }
            out.push(line);
        }
        return out;
    }

    // a picture of the whole network with its legend and the statement of what it shows
    png(caption) {
        const w = 1600, h = 1150, c = document.createElement("canvas");
        const ctx = c.getContext("2d");
        ctx.font = "13px system-ui, sans-serif";
        const lines = this.wrap(ctx, caption, w - 40);
        const foot = 18 * lines.length + 20;
        c.width = w; c.height = h + foot;
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, w, h + foot);
        this.paint(ctx, this.fitTransform(w, h, 40, 10));
        this.paintLegend(ctx, 20, 20);
        ctx.font = "13px system-ui, sans-serif";
        ctx.fillStyle = "#212529";
        lines.forEach((s, i) => ctx.fillText(s, 20, h + 16 + 18 * i));
        return new Promise(resolve => c.toBlob(resolve, "image/png"));
    }

    svg(caption) {
        const w = 1600, h = 1150;
        const t = this.fitTransform(w, h, 40, 10), k = t.k;
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = "13px system-ui, sans-serif";
        const lines = this.wrap(ctx, caption, w - 40);
        const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h + 18 * lines.length + 20}" font-family="system-ui, sans-serif">`,
            `<desc>${esc(caption)}</desc>`, `<rect width="100%" height="100%" fill="#fff"/>`,
            `<g transform="translate(${t.x},${t.y}) scale(${k})">`];
        const f = v => +v.toFixed(2);
        for (const [e, wt] of this.live || []) {
            const a = this.byId.get(e.a), b = this.byId.get(e.b);
            out.push(`<line class="edge" x1="${f(a.x)}" y1="${f(a.y)}" x2="${f(b.x)}" y2="${f(b.y)}" stroke="#6e7882" stroke-opacity="0.35" stroke-width="${f((0.7 + 5 * Math.sqrt(wt / this.maxW)) / Math.max(1, Math.sqrt(k)))}"/>`);
        }
        for (const n of this.nodes) {
            const r = this.radius(n), o = n.active ? 1 : 0.1;
            const stroke = n.member && this.colourBy !== "role" ? "#212529" : this.colourBy === "status" && n.role === "master" ? COLOURS.master : "#fff";
            const attrs = `class="node" fill="${this.colour(n)}" stroke="${stroke}" opacity="${o}"`;
            const title = `<title>${esc(n.label)} (${n.role}${n.member ? ", member" : ""})</title>`;
            out.push(n.role === "master"
                ? `<rect ${attrs} x="${f(n.x - r * 0.9)}" y="${f(n.y - r * 0.9)}" width="${f(r * 1.8)}" height="${f(r * 1.8)}">${title}</rect>`
                : `<circle ${attrs} cx="${f(n.x)}" cy="${f(n.y)}" r="${f(r)}">${title}</circle>`);
        }
        ctx.font = "11px system-ui, sans-serif";
        for (const {text, x, y} of this.labels(k, s => ctx.measureText(s).width)) {
            out.push(`<text x="${f(x)}" y="${f(y + 4 / k)}" font-size="${f(11 / k)}" fill="#212529" paint-order="stroke" stroke="#fff" stroke-width="${f(3 / k)}">${esc(text)}</text>`);
        }
        out.push("</g>");
        let x = 20;
        ctx.font = "12px system-ui, sans-serif";
        for (const [text, colour, shape] of this.legend()) {
            out.push(shape === "square"
                ? `<rect x="${x}" y="15" width="10" height="10" fill="${colour}" stroke="#495057"/>`
                : `<circle cx="${x + 5}" cy="20" r="5" fill="${colour}" stroke="#495057"/>`);
            out.push(`<text x="${x + 14}" y="24" font-size="12">${esc(text)}</text>`);
            x += 28 + ctx.measureText(text).width;
        }
        lines.forEach((s, i) => out.push(`<text x="20" y="${h + 16 + 18 * i}" font-size="13">${esc(s)}</text>`));
        out.push("</svg>");
        return out.join("\n");
    }
}

window.NetGraph = NetGraph;
window.NetColours = {statusKey};
})();
