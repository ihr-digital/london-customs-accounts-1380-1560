/* Counts page views, tab shows and downloads, and nothing about the visitor (counter/worker.js).
 *
 * Sends only: which page, what kind of event, which tab or file TYPE, and the referring
 * host on a page view. No cookie, no storage, no identifier. Stays silent when the browser
 * says Do Not Track or Global Privacy Control, when a script is driving it (webdriver),
 * and anywhere but the two published hosts.
 *
 * Fails silently by design: if the counter is down, blocked or unset, nothing on the page
 * notices. Nothing here may throw into the site's own code.
 */
(function () {
    "use strict";
    var C = window.LCA_COUNTER || {};
    if (!C.endpoint) return;
    if (!C.force) {
        if ((C.hosts || []).indexOf(location.hostname) < 0) return;
        if (navigator.webdriver) return;
        if (navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl) return;
    }

    var PAGE = location.pathname.split("/").pop() || "index.html";
    var lastTab = null, lastDl = {name: "", t: 0};

    function send(kind, name, ref) {
        try {
            var body = JSON.stringify({p: PAGE, k: kind, n: name || "", r: ref || ""});
            var url = C.endpoint.replace(/\/$/, "") + "/hit";
            // text/plain keeps it a "simple" request: no preflight, and the beacon survives unload.
            if (!(navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], {type: "text/plain"})))) {
                fetch(url, {method: "POST", body: body, keepalive: true, headers: {"Content-Type": "text/plain"}})
                    .catch(function () {});
            }
        } catch (e) { /* never into the page */ }
    }

    function ext(s) {
        var m = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(String(s || ""));
        return m ? m[1].toLowerCase() : "other";
    }
    function download(kindOrName) {
        var n = /^[a-z0-9]{2,5}$/.test(kindOrName) ? kindOrName : ext(kindOrName);   // "pdf", or a file name or path
        var now = Date.now();
        if (n === lastDl.name && now - lastDl.t < 1000) return;       // one click, one count
        lastDl = {name: n, t: now};
        send("download", n);
    }

    function view() {
        var ref = "";
        try {
            var h = document.referrer ? new URL(document.referrer).hostname : "";
            ref = h && h !== location.hostname ? h : "";
        } catch (e) {}
        send("view", "-", ref);
        var active = document.querySelector("#tablePane.active, #chartPane.active, #mapPane.active, #analysisPane.active");
        if (active) tab(active.id.replace("Pane", ""));
    }
    function tab(name) {
        if (name === lastTab) return;                                  // a restore re-shows the same tab
        lastTab = name;
        send("tab", name);
    }

    // Tabs (index.html): Bootstrap fires shown.bs.tab on the button, and it bubbles.
    document.addEventListener("shown.bs.tab", function (e) {
        var id = e.target && e.target.id || "";
        if (/-tab$/.test(id)) tab(id.replace(/-tab$/, ""));
    });

    // Downloads. Most are built in the browser (a Blob and a programmatic a.click()), which
    // never reaches a document listener, so click() itself is wrapped; real links are caught
    // in the capture phase. A programmatic click on an anchor in the page fires both, hence
    // the one-second guard above.
    var click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
        try { if (this.hasAttribute("download")) download(this.getAttribute("download") || this.href); } catch (e) {}
        return click.apply(this, arguments);
    };
    document.addEventListener("click", function (e) {
        try {
            var a = e.target && e.target.closest && e.target.closest("a");
            if (!a) return;
            if (a.hasAttribute("download")) download(a.getAttribute("download") || a.href);
            else if (/\.(zip|xlsx|csv|tsv|ipynb|pdf)$/i.test(a.pathname)) download(a.pathname);
        } catch (err) {}
    }, true);

    // For a download that is not an anchor (the PDF export opens a print window).
    window.LCACounter = {download: function (n) { try { download(n); } catch (e) {} }};

    function start() {
        if (document.prerendering) document.addEventListener("prerenderingchange", view, {once: true});
        else view();
    }
    if (document.readyState === "complete") start(); else window.addEventListener("load", start);
})();
