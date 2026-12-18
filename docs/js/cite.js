// cite.js: one citation for the dataset, in three forms, on every public page (issue #3).
//
//   Cite.text()    the sentence the Table's quotation-mark button copies
//   Cite.bibtex()  a BibTeX @misc entry
//   Cite.ris()     an RIS record (Zotero, EndNote, Mendeley)
//
// AUTHORS, TITLE AND DOI MIRROR CITATION.cff at the repository root (the IHR copy is the authoritative one; publish_ihr must NOT overwrite it), which is what
// GitHub's "Cite this repository" reads. Change one, change the other. The DOI is the
// CONCEPT doi, which always resolves to the newest release.
//
// The ACCESS DATE is ISO, not toLocaleDateString(): a citation pasted in Hamburg read
// 22.9.2026 and one in Boston 9/22/2026, for the same data. The URL is the reader's
// CURRENT view, filters and all, because the view can be rebuilt from it.
//
// No dependencies (not even jQuery), so it works on every page. It puts a small "Cite"
// menu after the first <h1>, or inside any element marked data-cite.
const Cite = (() => {
    const C = {
        authors: [["Colson", "J."], ["Scheltjens", "W."], ["Benbow", "E."], ["Gadd", "S."], ["Grove-Gordillo", "M."]],
        title: "London Customs Accounts, 1380-1560: machine-readable data and research tools",
        doi: "https://doi.org/10.5281/zenodo.22709785",
        publisher: "Zenodo",
        transcripts: "Derived from the transcriptions of Stuart Jenks.",
    };
    const today = () => new Date().toISOString().slice(0, 10);
    const page = () => (location.pathname.split("/").pop() || "index.html") === "index.html" ? "" : document.title;
    const names = () => C.authors.map(([f, i]) => `${f}, ${i}`);

    function text() {
        const n = names(), who = n.slice(0, -1).join(", ") + ", & " + n[n.length - 1];
        return `${who} ${C.title} [Data set]. ${C.publisher}. ${C.doi}. ${C.transcripts} `
             + (page() ? `Page: ${page()}. ` : "") + `View: ${location.href} (accessed ${today()}).`;
    }
    function bibtex() {
        return `@misc{lca_customs_accounts,\n`
             + `  author = {${names().join(" and ")}},\n`
             + `  title = {${C.title}},\n`
             + `  howpublished = {Data set},\n`
             + `  publisher = {${C.publisher}},\n`
             + `  doi = {${C.doi.replace("https://doi.org/", "")}},\n`
             + `  url = {${location.href}},\n`
             + `  urldate = {${today()}},\n`
             + `  note = {${C.transcripts}${page() ? " Page: " + page() + "." : ""}}\n}\n`;
    }
    function ris() {
        return ["TY  - DATA", ...names().map(n => `AU  - ${n}`), `TI  - ${C.title}`, `PB  - ${C.publisher}`,
                `DO  - ${C.doi.replace("https://doi.org/", "")}`, `UR  - ${location.href}`, `Y2  - ${today().replace(/-/g, "/")}`,
                `N1  - ${C.transcripts}${page() ? " Page: " + page() + "." : ""}`, "ER  - ", ""].join("\r\n");
    }
    function download(name, body, type) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([body], {type}));
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    }
    async function copy(button) {
        const label = button.textContent;
        try { await navigator.clipboard.writeText(text()); button.textContent = "Copied"; }
        catch (e) {
            const t = document.createElement("textarea");
            t.value = text(); document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
            button.textContent = "Copied";
        }
        setTimeout(() => { button.textContent = label; }, 1500);
    }

    function widget() {
        const d = document.createElement("details");
        d.className = "cite-menu";
        d.innerHTML = `<summary title="Cite this dataset">Cite</summary><div class="cite-body">`
            + `<button type="button" data-cite-act="copy">Copy citation</button>`
            + `<button type="button" data-cite-act="bib">BibTeX (.bib)</button>`
            + `<button type="button" data-cite-act="ris">RIS (.ris)</button>`
            + `<a href="${C.doi}" target="_blank" rel="noopener">DOI</a></div>`;
        d.addEventListener("click", e => {
            const act = e.target.getAttribute && e.target.getAttribute("data-cite-act");
            if (act === "copy") copy(e.target);
            else if (act === "bib") download("london-customs-accounts.bib", bibtex(), "application/x-bibtex");
            else if (act === "ris") download("london-customs-accounts.ris", ris(), "application/x-research-info-systems");
        });
        return d;
    }
    function mount() {
        if (document.querySelector(".cite-menu")) return;
        const marked = document.querySelectorAll("[data-cite]");
        if (marked.length) { marked.forEach(m => m.appendChild(widget())); return; }
        const h1 = document.querySelector("h1");
        if (h1) h1.insertAdjacentElement("afterend", widget());
    }
    const style = document.createElement("style");
    style.textContent = `.cite-menu{display:inline-block;position:relative;font:0.8rem/1.2 system-ui,sans-serif;margin:0.25rem 0.5rem}
.cite-menu summary{cursor:pointer;color:#2c5f8a;list-style:none;padding:0.15rem 0.5rem;border:1px solid #2c5f8a;border-radius:4px;display:inline-block}
.cite-menu summary::-webkit-details-marker{display:none}
.cite-body{position:absolute;z-index:1050;left:0;top:100%;margin-top:2px;background:#fff;border:1px solid #d4d0c8;border-radius:4px;padding:0.35rem;display:flex;flex-direction:column;gap:0.2rem;min-width:9rem;box-shadow:0 2px 6px rgba(0,0,0,.15)}
.cite-body button,.cite-body a{background:none;border:0;text-align:left;padding:0.2rem 0.4rem;color:#1a1a1a;text-decoration:none;cursor:pointer;font:inherit}
.cite-body button:hover,.cite-body a:hover{background:#eef3f8}`;
    document.head.appendChild(style);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
    return {text, bibtex, ris, mount, CONFIG: C};
})();
