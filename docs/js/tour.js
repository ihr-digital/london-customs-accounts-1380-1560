// tour.js
//
// A guided tour: run once, automatically, on a reader's first visit, and at any time from the
// "Tour" button. Step 6 of documentation/search_plan.md (team meeting, 29 Sep 2026).
//
// A first visit spends minutes downloading the corpus, and the table with every control in it
// is hidden until then. So the tour starts DURING the load: a step whose control is not on
// screen yet is shown beside the view tabs and says the control appears when loading is done;
// a step whose control is visible points at it. On the IHR site it waits for the preview
// notice (preview-gate.js) to be acknowledged.
//
// Built on Bootstrap's popovers, which the page already loads. Steps are data: adding one is
// one entry in STEPS. "Seen" is remembered in localStorage; a browser that blocks storage
// simply sees the tour again next time.
//
// Harness runs (window.__mlcaDebug) never auto-start it, because its popovers would sit over
// the controls other checks click; shot.py `tour` sets window.__mlcaTourTest to test it.

const Tour = (() => {
    const SEEN_KEY = "mlca_tour_seen_v1";
    const DOCS = "documentation/content/getting-started.html";
    const STEPS = [
        {el: "h1", title: "Welcome",
         body: "The London customs accounts, 1380&ndash;1560: every lading and cargo, searchable. "
             + "This short tour shows where things are. <strong>Next</strong> to continue, "
             + "<strong>Esc</strong> to leave; the blue signpost brings it back."},
        {el: "#progressBarContainer, #loadingSpinner", onlyWhileLoading: true, title: "The first visit takes a few minutes",
         body: "Your browser is downloading the whole corpus, tens of thousands of ladings, so that everything after this "
             + "is instant and works offline. It happens once; later visits start straight away. "
             + "The tour carries on meanwhile.",
         // Shown instead if the download finishes before the reader reaches this step: the
         // step stays, so the count set at the start never changes (see `steps` below).
         doneTitle: "Download finished",
         doneBody: "Your copy of the accounts has finished downloading. It is kept in this browser, "
             + "so from now on the site starts straight away and works offline."},
        {el: "#termSearchWrap", title: "One box for everything",
         body: "Goods by any spelling, Latin, English or French (<code>vinum</code>, <code>wyne</code>, "
             + "<code>wine</code>), and misspellings too (&asymp;); kinds of goods (<code>spices</code>); places "
             + "(goods from, a ship's port, a merchant from); ships; and people by forename or surname. "
             + "Each suggestion says what it is and how many ladings it would show. "
             + "The tabs at the top of the list narrow it."},
        {el: "#termSearchWrap", title: "Choices become filters",
         body: "Each choice becomes a chip in a <strong>Filters</strong> row above the table. Different kinds "
             + "combine (wine <em>and</em> from Spain); several of one kind mean <em>any</em>. "
             + "For people, <strong>Ctrl/Cmd-click</strong> adds several at once, and the ear "
             + "(<i class=\"fas fa-ear-listen\"></i>) adds names that <em>sound</em> alike."},
        {el: "#dateSelectors", title: "Years",
         body: "Narrow to a span of customs years; the arrow between them reverses the order."},
        {el: "#customsTypes", title: "Which accounts",
         body: "Wool, tunnage, petty and miscellaneous accounts, and the butler's wine accounts, "
             + "with imports or exports below. Letters mark each account type in the list."},
        {el: "#advancedToggle", title: "Advanced",
         body: "<strong>Filter text</strong> searches the words of the transcription itself, with wildcards, "
             + "phrases and AND / OR / NOT; and you can browse every kind of goods as a tree."},
        {el: "#ladingTable tbody tr[data-id] .toggleCargosBtn", title: "Open a lading",
         body: "Shows its cargos. Coloured words are what the tools recognised: hover for what they are, "
             + "click a name to find that person, and use <i class=\"fas fa-table\"></i> for the "
             + "tools' reading of a cargo: goods, quantity, measure, concept."},
        {el: "#chart-tab", title: "Chart",
         body: "The same selection over time, period by period and account by account, set against the "
             + "years for which an account survives and the enrolled national totals. Drag to zoom; "
             + "the figures download as CSV."},
        {el: "#map-tab", title: "Map",
         body: "Where the goods came from, and where merchants and ships were based, for the same selection."},
        {el: "#analysis-tab", title: "Analysis",
         body: "Breakdowns of the selection by goods, quantity, value, merchant status, season and "
             + "goods that travel together, with merchants at the end. These are worked examples, not "
             + "findings: each can be downloaded, as can the full tables and a starter Jupyter notebook."},
        {el: "#resourcesDropdown", title: "More: network, glossary, officials",
         body: "<strong>Merchant network</strong> draws who traded with whom, from the same data. "
             + "The <strong>Glossary</strong> lists every kind of goods with its spellings and Getty AAT "
             + "identifier; <strong>Name Clusters</strong> and <strong>Customs Officials</strong> are here too, "
             + "and so are the Documentation and the Getting Started guide."},
        {el: "#exportButtons", title: "Take it with you",
         body: "Copy a link to this exact view, or a citation; download the selection as CSV, JSON or PDF, "
             + "or its goods as a table; and open the full data tables, with notes on using them in "
             + "Python or Jupyter. Everything follows the filters you have set."},
        {el: "#tourBtn", title: "That's it",
         body: `The blue signpost brings this tour back at any time, from whichever tab you are on. `
             + `For worked examples, read the `
             + `<a href="${DOCS}" target="_blank" rel="noopener">Getting Started</a> guide.`},
    ];

    let i = -1, pop = null, anchor = null;

    // THE PAGE IS INERT WHILE THE TOUR RUNS (Stephen, 29 Sep: tooltips appeared and buttons
    // and links could be clicked underneath it). A transparent veil over the whole page takes
    // every pointer event -- clicks, hovers, the wheel -- so nothing beneath reacts; the tour's
    // popover sits above it. The current step's control is shown through a "spot": a frame
    // over it that dims the rest of the page and takes no pointer events itself, so the
    // control is visible but, being under the veil, not clickable.
    //
    // THE POPOVER HANGS ON THE TOUR'S OWN ELEMENT, never on the control it describes.
    // Bootstrap allows one component per element, and the page's controls may already
    // hold a tooltip: #viewTabs hosts the delegated ones (main.js), and any button gets
    // one when hovered or clicked. `mark` is an invisible box laid over the control.
    let veil = null, spot = null, mark = null;
    function _veilOn() {
        if (veil) return;
        veil = document.createElement("div");
        veil.className = "tour-veil";
        veil.setAttribute("aria-hidden", "true");
        spot = document.createElement("div");
        spot.className = "tour-spot";
        mark = document.createElement("div");
        mark.className = "tour-anchor";
        mark.setAttribute("aria-hidden", "true");
        Object.assign(mark.style, {position: "fixed", pointerEvents: "none"});
        document.body.append(veil, spot, mark);
        document.querySelectorAll(".tooltip").forEach(t => t.remove());   // any already showing
    }
    function _veilOff() {
        if (veil) veil.remove();
        if (spot) spot.remove();
        if (mark) mark.remove();
        veil = spot = mark = null;
    }
    function _placeSpot() {
        if (!spot) return;
        if (anchor) {
            const a = anchor.getBoundingClientRect();
            Object.assign(mark.style, {top: `${a.top}px`, left: `${a.left}px`,
                                       width: `${a.width}px`, height: `${a.height}px`});
        }
        if (!anchor || !anchor.classList.contains("tour-target")) { spot.style.display = "none"; return; }
        const r = anchor.getBoundingClientRect();
        Object.assign(spot.style, {display: "block", top: `${r.top - 6}px`, left: `${r.left - 6}px`,
                                   width: `${r.width + 12}px`, height: `${r.height + 12}px`});
    }

    const visible = el => !!el && el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== "hidden" && !el.closest(".content-hidden");
    const loading = () => !!document.querySelector("#ladingTable.content-hidden");

    function _target(step) {
        for (const sel of step.el.split(",").map(s => s.trim())) {
            const el = document.querySelector(sel);
            if (visible(el)) return {el, ready: true};
        }
        return {el: document.getElementById("viewTabs"), ready: false};
    }

    // THE STEPS OF THIS RUN OF THE TOUR, fixed when it starts: the loading step only if the
    // corpus is still downloading at that moment. Deciding per step made the count change
    // under the reader -- "1 of 11", then "2 of 10" when loading finished (Stephen, 29 Sep).
    let steps = STEPS;

    function _content(step, ready, done) {
        const wait = ready || done ? "" : `<div class="tour-wait"><i class="fas fa-hourglass-half me-1"></i>`
            + `This appears when loading has finished.</div>`;
        return `<div class="tour-body">${done ? step.doneBody : step.body}</div>${wait}
            <div class="tour-nav">
                <span class="tour-count">${i + 1} of ${steps.length}</span>
                <button type="button" class="btn btn-link btn-sm" data-tour="close">Close</button>
                ${i > 0 ? '<button type="button" class="btn btn-outline-secondary btn-sm" data-tour="back">Back</button>' : ""}
                <button type="button" class="btn btn-primary btn-sm" data-tour="next">${i === steps.length - 1 ? "Done" : "Next"}</button>
            </div>`;
    }

    function _hide() {
        if (pop) { try { pop.dispose(); } catch (e) { /* already gone */ } pop = null; }
        if (anchor) anchor.classList.remove("tour-target");
        anchor = null;
    }

    function _show(dir = 1) {
        _hide();
        if (i < 0 || i >= steps.length) { stop(); return; }
        const step = steps[i];
        const done = !!step.onlyWhileLoading && !loading();     // it finished before we got here
        const {el, ready} = done ? {el: document.getElementById("viewTabs"), ready: false} : _target(step);
        anchor = el;
        if (ready) {
            el.classList.add("tour-target");
            el.scrollIntoView({block: "nearest"});
        }
        _placeSpot();
        pop = new bootstrap.Popover(mark, {
            title: done ? step.doneTitle : step.title, content: _content(step, ready, done), html: true, sanitize: false,
            trigger: "manual", placement: ready ? "auto" : "bottom", customClass: "tour-popover",
            container: "body"});
        pop.show();
    }

    function start() {
        try { localStorage.setItem(SEEN_KEY, new Date().toISOString()); } catch (e) { /* per-visit */ }
        // The steps point at the Table tab's controls, so begin there whichever tab is open.
        const tableTab = document.getElementById("table-tab");
        if (tableTab && !tableTab.classList.contains("active")) bootstrap.Tab.getOrCreateInstance(tableTab).show();
        _veilOn();
        steps = STEPS.filter(s => !s.onlyWhileLoading || loading());
        i = 0;
        _show(1);
        document.addEventListener("keydown", _keys, true);
    }

    function stop() {
        _hide();
        _veilOff();
        i = -1;
        document.removeEventListener("keydown", _keys, true);
    }

    function _keys(e) {
        if (i < 0) return;
        if (e.key === "Escape") { e.preventDefault(); stop(); }
        else if (e.key === "ArrowRight" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { i++; _show(1); }
        else if (e.key === "ArrowLeft" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { i--; _show(-1); }
    }

    $(document).on("click", "[data-tour]", function (e) {
        e.preventDefault();
        const a = this.getAttribute("data-tour");
        if (a === "close") stop();
        else if (a === "next") { i++; _show(1); }
        else if (a === "back") { i--; _show(-1); }
    });
    $(document).on("click", "#tourBtn", function (e) { e.preventDefault(); $(this).tooltip("hide"); stop(); start(); });
    // When loading finishes, a step shown beside the tabs can move to its real control.
    $(window).on("resize", () => { if (pop) pop.update(); _placeSpot(); });
    window.addEventListener("scroll", () => { if (spot) _placeSpot(); if (pop) pop.update(); }, true);
    $(() => {
        const table = document.getElementById("ladingTable");
        if (!table) return;
        new MutationObserver(() => {
            if (i >= 0 && !table.classList.contains("content-hidden")) setTimeout(() => _show(1), 900);
        }).observe(table, {attributes: true, attributeFilter: ["class"]});
    });

    function _seen() { try { return !!localStorage.getItem(SEEN_KEY); } catch (e) { return false; } }

    // FIRST VISIT: start once the preview notice (if any) is out of the way.
    function autostart() {
        if (window.__mlcaDebug && !window.__mlcaTourTest) return;
        if (_seen()) return;
        const go = () => setTimeout(() => { if (i < 0) start(); }, 600);
        if (!document.querySelector(".pg-veil")) { go(); return; }
        const mo = new MutationObserver(() => {
            if (!document.querySelector(".pg-veil")) { mo.disconnect(); go(); }
        });
        mo.observe(document.body, {childList: true});
    }
    $(autostart);

    return {start, stop, get step() { return i; }, get steps() { return steps.length; }, SEEN_KEY};
})();
