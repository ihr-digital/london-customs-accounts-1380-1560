// annotations.js

const NAME_ANNOTATION_TYPES = new Set([
    "forename", "surname", "master-forename", "master-surname"
]);

const NAME_TYPE_LABEL = {
    "forename":        "Forename",
    "surname":         "Surname",
    "master-forename": "Master forename",
    "master-surname":  "Master surname"
};

function getTitleForAnnotation(annotation, footnotes) {
    if (annotation.type === "footnote") {
        return `${footnotes[annotation.label] || "No label"}`;
    }
    else if (annotation.type === "pence") {
        return `${annotation.label + " pence" || "No label"}`;
    }
    else if (NAME_ANNOTATION_TYPES.has(annotation.type)) {
        const base = NAME_TYPE_LABEL[annotation.type];
        if (annotation.pid !== undefined && annotation.pid !== null) {
            return `${base} — click to find similar people`;
        }
        if (annotation.pidStatus === "unmatched") {
            return `${base} — no cluster match`;
        }
        return base;
    }
    else if (annotation.type === "merchant-place") {
        // "mercatore Colonie": where the merchant came from (not the goods, and
        // not the ship's home port, which is "place" on the lading heading)
        const g = annotation.geo;
        return g ? `Merchant's place of origin: ${g.label} (Wikidata ${g.id})`
                 : "Merchant's place of origin";
    }
    else if (annotation.type === "commodity" || annotation.type === "unit" || annotation.type === "commodity-unit") {
        // For commodity/unit annotations with matches, create HTML tooltip
        // Group by subject grouping (grouping as heading, terms as list)
        if (annotation.matches && annotation.matches.length > 0) {
            const UNIT_GROUP = 'Units, weights & measures';

            // Build map of grouping -> Set of terms
            const groupToTerms = new Map();

            annotation.matches.forEach(match => {
                const groups = (match.groups && match.groups.length) ? match.groups : ['(ungrouped)'];
                groups.forEach(g => {
                    if (!groupToTerms.has(g)) {
                        groupToTerms.set(g, new Set());
                    }
                    groupToTerms.get(g).add(match.headword);
                });
            });

            // Convert Sets to sorted arrays and create term signature
            const groupData = [];
            groupToTerms.forEach((termSet, grouping) => {
                const terms = Array.from(termSet).sort();
                const signature = terms.join('|');
                groupData.push({
                    grouping: grouping,
                    terms: terms,
                    signature: signature,
                    isUnit: grouping === UNIT_GROUP
                });
            });

            // Combine groupings with identical term lists
            const signatureToGroupings = new Map();
            groupData.forEach(data => {
                if (!signatureToGroupings.has(data.signature)) {
                    signatureToGroupings.set(data.signature, {
                        groupings: [],
                        terms: data.terms,
                        isUnit: data.isUnit
                    });
                }
                signatureToGroupings.get(data.signature).groupings.push(data.grouping);
            });

            // Separate commodity and unit groups, sort alphabetically
            const commodityGroups = [];
            const unitGroups = [];

            signatureToGroupings.forEach(group => {
                if (group.isUnit) {
                    unitGroups.push(group);
                } else {
                    commodityGroups.push(group);
                }
            });

            commodityGroups.sort((a, b) => a.groupings[0].localeCompare(b.groupings[0]));
            unitGroups.sort((a, b) => a.groupings[0].localeCompare(b.groupings[0]));

            // Build HTML: commodities first, then units
            let html = '<div class="annotation-tooltip">';
            let isFirst = true;

            [...commodityGroups, ...unitGroups].forEach(group => {
                if (!isFirst) html += '<div class="tooltip-divider"></div>';
                isFirst = false;

                const categoryClass = group.isUnit ? 'tooltip-category-unit' : 'tooltip-category';
                html += `<div class="tooltip-entry ${group.isUnit ? 'tooltip-entry-unit' : ''}">`;
                html += `<div class="${categoryClass}">${group.groupings.join(', ')}</div>`;
                html += `<div class="tooltip-terms">${group.terms.join(', ')}</div>`;
                html += `</div>`;
            });

            // Nested qualifiers (e.g. "white", "sine grano") attached to this commodity
            if (annotation.qualifiers && annotation.qualifiers.length > 0) {
                const qterms = annotation.qualifiers.map(q => q.canonical || q.text);
                if (!isFirst) html += '<div class="tooltip-divider"></div>';
                html += '<div class="tooltip-entry">';
                html += '<div class="tooltip-category">Qualifiers</div>';
                html += `<div class="tooltip-terms">${qterms.join(', ')}</div>`;
                html += '</div>';
            }

            html += '</div>';
            return html;
        }
    }
    return annotation.label || annotation.type;
}

const COMMODITY_ANNOTATION_TYPES = new Set(["commodity", "unit", "commodity-unit"]);

function _escAttr(s) {
    // Escape a string for safe inclusion in an HTML attribute value.
    return $('<div>').text(s).html().replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function _qualifierTitle(q) {
    const name = q.canonical || q.text || "";
    let t = `Qualifier: ${name}`;
    if (q.attested_on_concept === false) t += " (borrowed)";
    return t;
}

// The search term a span stands for, in the form db_operations.js _collectLadingTerms
// gives a lading: "c:<key>" goods, "u:<key>" unit, "q:<canonical>" qualifier. Written
// on the span as data-term so a chosen term can be highlighted in the cargo text
// (search_plan.md step 3); "" where the span names no term.
function _termAttr(a, isQualifier) {
    let id = "";
    if (isQualifier) {
        if (a && a.canonical) id = "q:" + String(a.canonical).toLowerCase();
    } else if (a && (a.type === "commodity" || a.type === "commodity-unit" || a.type === "unit")) {
        const m = Array.isArray(a.matches) && a.matches[0];
        if (m && m.key) id = (a.type === "unit" ? "u:" : "c:") + m.key;
    }
    return id ? ` data-term="${_escAttr(id)}"` : "";
}

// Render a single commodity/unit head span (with its rich HTML tooltip).
function _renderHeadSpan(text, head, footnotes) {
    const sub = text.substring(head.start, head.end);
    const tooltip = getTitleForAnnotation(head, footnotes);
    return `<span class="anno ${head.type}"${_termAttr(head)} data-bs-toggle="tooltip" data-bs-html="true" `
        + `title="${tooltip.replace(/"/g, '&quot;').replace(/'/g, '&#39;')}">`
        + `${$('<div>').text(sub).html()}</span>`;
}

function _renderQualSpan(text, q) {
    const sub = text.substring(q.start, q.end);
    const cls = q.attested_on_concept === false ? "anno qualifier qualifier-borrowed" : "anno qualifier";
    // Rich popover (canonical label + gloss + linked AAT + linked geo) once the
    // shared qualifier store is loaded; falls back to a plain title otherwise.
    if (window.MLCAQualifiers && MLCAQualifiers.isLoaded()) {
        return `<span class="${cls}"${_termAttr(q, true)} data-bs-toggle="tooltip" data-bs-html="true" `
            + `title="${_escAttr(MLCAQualifiers.popoverHTML(q))}">`
            + `${$('<div>').text(sub).html()}</span>`;
    }
    return `<span class="${cls}"${_termAttr(q, true)} data-bs-toggle="tooltip" title="${_escAttr(_qualifierTitle(q))}">`
        + `${$('<div>').text(sub).html()}</span>`;
}

// Load the canonical qualifier store early so qualifier hovers are rich.
if (typeof window !== "undefined" && window.MLCAQualifiers) {
    MLCAQualifiers.load().catch(() => {});
}

// A commodity/unit head with nested qualifiers is rendered as a bounded
// "cluster" so the concept+qualifier(s) grouping boundary is visible: the head
// keeps its strong highlight, each qualifier gets a lighter highlight, and the
// whole run is wrapped in an outlined .anno-cluster box. The parser masks
// names/qty/money, so nothing but the head and its qualifiers can fall inside
// the [cmin, cmax] extent. Returns {start, end, html} or null to fall back.
function _buildClusterOp(text, head, footnotes) {
    const quals = (head.qualifiers || []).filter(q =>
        typeof q.start === "number" && typeof q.end === "number" &&
        q.end > q.start && q.start >= 0 && q.end <= text.length);
    if (!quals.length) return null;

    const subs = [{ start: head.start, end: head.end, kind: "head" }]
        .concat(quals.map(q => ({ start: q.start, end: q.end, kind: "qual", q })))
        .sort((a, b) => a.start - b.start);
    // Reject if any spans overlap (bad offsets) — fall back to a plain head span.
    for (let i = 1; i < subs.length; i++) {
        if (subs[i].start < subs[i - 1].end) return null;
    }

    const cmin = subs[0].start;
    const cmax = subs[subs.length - 1].end;
    let inner = "";
    let cursor = cmin;
    for (const s of subs) {
        if (s.start > cursor) inner += $('<div>').text(text.substring(cursor, s.start)).html();
        inner += s.kind === "head" ? _renderHeadSpan(text, head, footnotes) : _renderQualSpan(text, s.q);
        cursor = s.end;
    }
    const html = `<span class="anno-cluster anno-cluster-${head.type}">${inner}</span>`;
    return { start: cmin, end: cmax, html };
}

// #27: names the annotator filled in for a back-reference ("De eodem" -> the master or the
// previous merchant, "dicto magistro" -> the master, "Et pro" -> the previous merchant) carry
// a back_reference span {start, end, text, source}. Marked with a dotted underline; with the
// "Source words" switch on, the source's words are shown in their place instead.
function _resolvedSpans(annotations) {
    return (annotations || []).filter(a => a.type === "back_reference" && typeof a.start === "number"
        && typeof a.end === "number" && a.end > a.start && a.source);
}

function _toSourceWords(text, annotations, resolved) {
    // Replace each resolved span by its source words (right to left), drop the annotations
    // inside it (the resolved name's own spans), shift those after it.
    let anns = (annotations || []).filter(a => a.type !== "back_reference");
    const marks = [];
    [...resolved].sort((a, b) => b.start - a.start).forEach(r => {
        const delta = r.source.length - (r.end - r.start);
        text = text.slice(0, r.start) + r.source + text.slice(r.end);
        anns = anns.filter(a => !(typeof a.start === "number" && a.start < r.end && a.end > r.start))
            .map(a => (typeof a.start === "number" && a.start >= r.end) ? {...a, start: a.start + delta, end: a.end + delta} : a);
        marks.forEach(m => { m.start += delta; m.end += delta; });
        marks.push({start: r.start, end: r.start + r.source.length, resolvedAs: r.text});
    });
    return {text, anns, marks};
}

// Note texts are plain text from the transcripts; escape them wherever they are shown.
function _noteText(footnotes, label) {
    return (footnotes && footnotes[label]) || "No note recorded";
}

// The Footnotes view (IHR issue #3): the words a note covers are tinted, and the note's
// letter stands after them. The letter is drawn by CSS from data-label, so it is not part
// of the element's text -- search highlighting and copying see the source words only.
function _renderFootnotes(text, annotations, footnotes) {
    const esc = s => $('<div>').text(s).html();
    const clamp = x => Math.max(0, Math.min(x, text.length));
    const marks = (annotations || [])
        .filter(a => a.type === "footnote" && typeof a.start === "number" && typeof a.end === "number")
        .map(a => ({start: clamp(a.start), end: clamp(a.end), label: String(a.label)}));
    if (!marks.length) return text;
    const title = list => _escAttr(list.map(m => `${m.label}: ${_noteText(footnotes, m.label)}`).join(" | "));
    const refs = at => {
        const seen = new Set();
        return marks.filter(m => m.end === at && !seen.has(m.label) && seen.add(m.label))
            .map(m => `<sup class="footnote-ref" data-label="${_escAttr(m.label)}" `
                + `data-bs-toggle="tooltip" title="${title([m])}"></sup>`).join("");
    };
    const points = [...new Set([0, text.length, ...marks.flatMap(m => [m.start, m.end])])].sort((a, b) => a - b);
    let html = refs(0);
    for (let i = 0; i + 1 < points.length; i++) {
        const [p, q] = [points[i], points[i + 1]];
        // narrowest first, so a word's own note leads one that covers the whole entry
        const covering = marks.filter(m => m.start <= p && m.end >= q)
            .sort((a, b) => (a.end - a.start) - (b.end - b.start));
        const segment = esc(text.substring(p, q));
        html += covering.length
            ? `<span class="anno footnote" data-bs-toggle="tooltip" title="${title(covering)}">${segment}</span>`
            : segment;
        html += refs(q);
    }
    return html;
}

// Every note of a lading, listed under it; shown only in the Footnotes view (styles.css).
function footnoteListHTML(footnotes) {
    if (!footnotes || Array.isArray(footnotes)) return "";
    const order = label => {
        const [letters, block] = label.split(".");
        return [Number(block || 1), letters.length, letters];
    };
    const labels = Object.keys(footnotes).sort((a, b) => {
        const x = order(a), y = order(b);
        return (x[0] - y[0]) || (x[1] - y[1]) || x[2].localeCompare(y[2]);
    });
    if (!labels.length) return "";
    const esc = s => $('<div>').text(s).html();
    return '<dl class="footnote-list">' + labels.map(l =>
        `<div><dt>${esc(l)}</dt><dd>${esc(footnotes[l])}</dd></div>`).join("") + '</dl>';
}

// `signs` are the item's number_signs (edition.js): drawn inline, the stored offsets kept.
function applyOffsetAnnotations(text, annotations, footnotes, signs, mode=filterState.annotationMode) {
    const placed = NumberSigns.place(text, annotations, signs);
    return NumberSigns.html(_drawAnnotations(placed.text, placed.annotations, footnotes, mode), placed.entries);
}

// "Partly supplied from another source", after a heading or cargo whose footnote says so.
// It stands outside the text span, so searching and copying see the source words only.
function suppliedMarkerHTML(footnotes, marks) {
    const notes = AccountsMeta.suppliedNotes(footnotes, marks);
    if (!notes.length) return "";
    return ` <span class="supplied-marker" data-bs-toggle="tooltip" title="${_escAttr(_escAttr(notes.join(" | ")))}">`
        + `${AccountsMeta.SUPPLIED_LABEL}</span>`;
}

function _drawAnnotations(text, annotations, footnotes, mode) {
    if (mode === "footnotes") return _renderFootnotes(text, annotations, footnotes);
    const seen = new Set();
    const ops = [];
    const resolved = _resolvedSpans(annotations);
    let sourceMarks = [];
    if (resolved.length && filterState.showSourceWords) {
        const swapped = _toSourceWords(text, annotations, resolved);
        text = swapped.text; annotations = swapped.anns; sourceMarks = swapped.marks;
    }
    (annotations || [])
        .filter(a => a.type !== "footnote")
        .filter(a => a.type !== "back_reference") // Exclude back_reference annotations - they're metadata only
        .filter(a => typeof a.start === "number" && typeof a.end === "number")
        .filter(a => a.text !== "") // Filter out empty .text annotations: this is a bugfix which might later safely be removed
        .filter(a => {
            const key = `${a.type}-${a.start}-${a.end}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .forEach(a => {
            const tooltipContent = getTitleForAnnotation(a, footnotes);

            // Handle inserted annotations (zero-width, text needs to be inserted)
            if (a.inserted && a.start === a.end) {
                const escapedText = $('<div>').text(a.text).html();
                const escapedTitle = $('<div>').text(tooltipContent).html();
                ops.push({
                    start: a.start, end: a.end,
                    html: ` <span class="anno ${a.type} inserted" data-bs-toggle="tooltip" title="${escapedTitle}">${escapedText}</span>`
                });
                return;
            }

            // Commodity/unit with nested qualifiers → bounded cluster span.
            if (COMMODITY_ANNOTATION_TYPES.has(a.type) && a.qualifiers && a.qualifiers.length) {
                const cluster = _buildClusterOp(text, a, footnotes);
                if (cluster) { ops.push(cluster); return; }
            }

            const escapedText = $('<div>').text(text.substring(a.start, a.end)).html();

            // Use HTML tooltips for commodity/unit annotations, plain text for others
            if (COMMODITY_ANNOTATION_TYPES.has(a.type)) {
                const escapedTooltip = tooltipContent
                    .replace(/"/g, '&quot;')
                    .replace(/'/g, '&#39;');
                ops.push({
                    start: a.start, end: a.end,
                    html: `<span class="anno ${a.type}"${_termAttr(a)} data-bs-toggle="tooltip" data-bs-html="true" title="${escapedTooltip}">${escapedText}</span>`
                });
            } else {
                const escapedTitle = $('<div>').text(tooltipContent).html();
                let extraClass = "";
                let extraAttrs = "";
                if (NAME_ANNOTATION_TYPES.has(a.type)) {
                    if (a.pid !== undefined && a.pid !== null) {
                        extraClass = " clickable-name";
                        extraAttrs = ` data-pid="${$('<div>').text(a.pid).html()}"`;
                    } else if (a.pidStatus === "unmatched") {
                        extraClass = " unmatched-name";
                    }
                }
                ops.push({
                    start: a.start, end: a.end,
                    html: `<span class="anno ${a.type}${extraClass}" data-bs-toggle="tooltip" title="${escapedTitle}"${extraAttrs}>${escapedText}</span>`
                });
            }
        });

    // Resolve overlapping ops (e.g. a qualifier cluster whose extent spans a
    // neighbouring anchor) — splicing overlapping ranges would corrupt the HTML
    // and leak tags into the page. Greedily keep the longest op on any clash
    // (clusters beat the contained standalone spans they already render).
    ops.sort((a, b) => (b.end - b.start) - (a.end - a.start));
    const placed = [];
    for (const op of ops) {
        if (placed.some(p => op.start < p.end && op.end > p.start)) continue;
        placed.push(op);
    }
    const esc = s => $('<div>').text(s).html();
    // The source's words, shown in place of a resolved name
    sourceMarks.forEach(m => {
        if (placed.some(p => m.start < p.end && m.end > p.start)) return;
        placed.push({start: m.start, end: m.end,
            html: `<span class="resolved-source" data-bs-toggle="tooltip" title="${esc("Resolved as: " + m.resolvedAs)}">${esc(text.substring(m.start, m.end))}</span>`});
    });
    // A resolved name: wrap whatever is drawn inside it (its forename and surname spans stay
    // clickable), unless some span crosses its edges.
    if (!filterState.showSourceWords) {
        resolved.forEach(r => {
            if (placed.some(p => (p.start < r.start && p.end > r.start) || (p.start < r.end && p.end > r.end))) return;
            const title = esc(`In the source: “${r.source}”`);
            placed.push({start: r.end, end: r.end, html: `</span>`, zero: true});
            placed.push({start: r.start, end: r.start, zero: true,
                html: `<span class="resolved-name" data-bs-toggle="tooltip" title="${title}">`});
        });
    }
    // Splice right-to-left so earlier offsets stay valid. At one offset the real spans go
    // first, so a zero-width tag inserted after them lands in front of them.
    placed.sort((x, y) => (y.start - x.start) || ((x.zero ? 1 : 0) - (y.zero ? 1 : 0)));
    let annotatedText = text;
    placed.forEach(op => {
        annotatedText = annotatedText.slice(0, op.start) + op.html + annotatedText.slice(op.end);
    });
    return annotatedText;
}

async function handleAnnotationModeChange(mode) {
    showGenericSpinner();
    filterState.annotationMode = mode;
    $("#ladingTable").toggleClass("mode-footnotes", mode === "footnotes");

    try {
        const ladingTextPromises = $("#ladingTable tbody tr span.lading-text").map(async function () {
            const $lading = $(this);
            const ladingId = $lading.parents("tr").data("id");
            const lading = await db.ladings.get(ladingId);
            if (lading) {
                $lading.html(applyOffsetAnnotations(lading.text || "", lading.annotations, lading.footnotes || [], lading.number_signs));
            }
            highlightMatches($lading, filterState.searchQuery);
        }).get();

        const cargoListPromises = $("#ladingTable tbody tr button.toggleCargosBtn.btn-danger").map(async function () {
            const $button = $(this);
            const ladingId = $button.parents("tr").data("id");
            const $cargosList = $button.parents("td").find("ul.cargos-list");
            const cargos = await db.cargos.where("lading_id").equals(ladingId).toArray();
            renderCargosList($cargosList, cargos);
            $cargosList.find(".cargo-text-content").each(function () {
                highlightMatches($(this), filterState.searchQuery);
            });
        }).get();

        await Promise.all([...ladingTextPromises, ...cargoListPromises]);
        // The note lists change row heights; the virtual table has to measure again.
        if (typeof VT !== "undefined" && VT) measureWindow();
    } catch (error) {
        console.error("Error during annotation mode change:", error);
    } finally {
        hideGenericSpinner();
        updateURLFromFilterState();
        localStorage.setItem("LCA_FilterState", filterState);
    }
}