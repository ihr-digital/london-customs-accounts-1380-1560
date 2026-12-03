// edition.js -- what the edition says about its own text (IHR issue #6), shared by
// index.html and entity.html. No dependencies.
//
//   NumberSigns   the editor's signs after some numbers (2000†, 50*, 125‡, ⁂)
//   DateText      a lading's date at the precision the edition gives it
//   AccountsMeta  per-account facts from data/accounts_meta.json: what the date means,
//                 what a numbered entry is, the sources and which the text follows
//
// NUMBER SIGNS. A heading or cargo carries `number_signs` as [[at, "†"], ...]: the sign is
// printed between text[at-1] and text[at]. The stored text does not hold it, so every
// annotation offset still counts in the stored text. To draw it, place() puts one
// private-use placeholder per entry into the text and shifts the offsets to match; after
// the annotations are drawn, html() turns each placeholder into the sign. The signs are
// not quantities: nothing is converted.
const NumberSigns = (() => {
    const PLACEHOLDER = 0xE000;
    const MEANING = {
        "†": "written with the sign for a thousand",
        "*": "written with the sign for one half (of a hundred)",
        "‡": "written with the sign for one quarter (of a hundred)",
        "⁂": "written with the second form of the sign for a thousand"
    };

    const sorted = (text, signs) => (signs || [])
        .filter(([at]) => at >= 0 && at <= text.length)
        .sort((a, b) => a[0] - b[0]);

    function insert(text, entries, marker) {
        let out = "", from = 0;
        entries.forEach(([at, sign], i) => {
            out += text.slice(from, at) + marker(sign, i);
            from = at;
        });
        return out + text.slice(from);
    }

    // The text as printed, in plain characters.
    function plain(text, signs) {
        text = text || "";
        return insert(text, sorted(text, signs), sign => sign);
    }

    // {text, annotations, entries}: copies with a placeholder where each sign goes. A span
    // ending at the sign takes it in (so a footnote letter at the same place follows the
    // sign); a span starting there begins after it.
    function place(text, annotations, signs) {
        text = text || "";
        const entries = sorted(text, signs);
        if (!entries.length) return {text, annotations, entries};
        const shift = x => x + entries.filter(([at]) => at <= x).length;
        const moved = a => {
            if (typeof a.start !== "number") return a;
            const b = {...a, start: shift(a.start), end: shift(a.end)};
            if (a.qualifiers) b.qualifiers = a.qualifiers.map(moved);
            return b;
        };
        return {
            text: insert(text, entries, (sign, i) => String.fromCharCode(PLACEHOLDER + i)),
            annotations: (annotations || []).map(moved),
            entries
        };
    }

    function title(sign) {
        return "Edition's sign: the number was " + (MEANING[sign]
            || [...sign].map(s => MEANING[s] || s).join("; and "));
    }

    function html(markup, entries) {
        entries.forEach(([, sign], i) => {
            markup = markup.split(String.fromCharCode(PLACEHOLDER + i))
                .join(`<span class="number-sign" title="${title(sign).replace(/'/g, "&#39;")}">${sign}</span>`);
        });
        return markup;
    }

    return {plain, place, html, title};
})();


// A lading's `date` as it should be read (process/clean_dates.py): the editor's own words
// (`stated`) where there are any, otherwise the dates at their `precision`. "month" and
// "year" dates are stored with 01 for the missing parts, which are never shown.
const DateText = (() => {
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const INFERRED = "Not dated in the account; limits supplied by the project";
    const QUALIFIED = {before: "before ", after: "after ", circa: "c. "};

    function one(iso, precision) {
        const [y, m, d] = String(iso || "").split("-").map(Number);
        if (!y || !MONTHS[m - 1] || !d) return "";       // the 0000-01-01 placeholder
        if (precision === "year") return String(y);
        if (precision === "month") return `${MONTHS[m - 1]} ${y}`;
        return `${d} ${MONTHS[m - 1]} ${y}`;
    }

    // `legacy` is for a date object with no precision: "first" date only, or "all".
    function show(date, legacy = "first") {
        if (!date) return "";
        if (date.stated) return date.stated;
        const precision = date.precision;
        const dates = date.dates || [];
        if (!precision) {
            return (legacy === "all" ? dates : dates.slice(0, 1)).map(d => one(d)).filter(Boolean).join("; ");
        }
        const shown = dates.map(d => one(d, precision)).filter(Boolean);
        return (QUALIFIED[precision] && shown.length ? QUALIFIED[precision] : "")
            + shown.join(precision === "range" ? " to " : precision === "alternative" ? " or " : "; ");
    }

    // The stored dates for export, without the parts that were never stated.
    function iso(date) {
        const length = {month: 7, year: 4}[date?.precision];
        return (date?.dates || []).map(d => length ? d.slice(0, length) : d);
    }

    return {show, iso, INFERRED};
})();


const AccountsMeta = (() => {
    const ROMAN = ["", "I", "II", "III", "IV", "V", "VI"];
    // The rule of process/accounts_meta.py: a note saying words were supplied from
    // somewhere, and not merely from another page of the same document.
    const SUPPLIED = /\b(?:[Ss]upplied|[Ss]upplemented) from\b/;
    const SAME_DOCUMENT = /(?:[Ss]upplied|[Ss]upplemented) from (?:f\.|the following ship)|[Ii]nformation given in ships? No/;
    const SUPPLIED_LABEL = "Partly supplied from another source (see footnote)";

    const DATE = {
        "cocket issue": "Date the cocket was issued, not necessarily the day the ship arrived or sailed.",
        "arrival": "Date the ship arrived.",
        "journal entry": "Date of the journal entry. The journal records the issue of cockets.",
        "packer's book": "Date in the packer's book. The edition does not say what it records.",
        "unknown": "The edition does not say what this date records."
    };
    const UNIT = {
        "ship": "A numbered entry here is a ship's heading.",
        "date": "A numbered entry here is a day's heading, not a ship.",
        "journal entry": "A numbered entry here is a journal entry, not necessarily a whole ship.",
        "merchant": "A numbered entry here is a merchant's entry, not a ship.",
        "arrival": "A numbered entry here is a ship's arrival.",
        "mixed": "A numbered entry here does not necessarily stand for one ship.",
        "unknown": "The edition does not say what a numbered entry here is."
    };

    let books = null, pending = null;

    // Resolves either way: without the file the site shows the accounts and says nothing
    // about them.
    function load() {
        if (!pending) {
            pending = fetch("data/accounts_meta.json", {cache: "no-cache"})
                .then(r => {
                    if (!r.ok) throw new Error(`accounts_meta.json: ${r.status}`);
                    return r.json();
                })
                .then(doc => { books = doc.books; })
                .catch(err => { console.warn("Account notes are not available:", err); });
        }
        return pending;
    }

    // The facts for one lading, with the overrides for its bracketed number applied; null
    // if nothing is recorded for its account.
    function forLading(ladingId) {
        const [book, volume, section, number] = String(ladingId || "").split("-");
        const account = books && books[`${ROMAN[+book]}-${volume}`]?.accounts?.[section];
        if (!account) return null;
        const info = {
            witnesses: Array.isArray(account.witnesses) ? account.witnesses : [],
            witnessNote: account.witness_note || "",
            textFrom: account.basis_witnesses?.value || "unknown",
            textNote: account.basis_witnesses?.note || "",
            dateBasis: account.date_basis?.value || "unknown",
            dateNote: account.date_basis?.note || "",
            unit: account.lading_unit?.value || "unknown",
            unitNote: account.lading_unit?.note || ""
        };
        const n = parseInt(number, 10);
        (account.overrides || []).forEach(o => {
            if (!(n >= o.from && (o.to === null || o.to === undefined || n <= o.to))) return;
            if (o.basis_witnesses) { info.textFrom = o.basis_witnesses; info.textNote = o.note || ""; }
            if (o.date_basis) { info.dateBasis = o.date_basis; info.dateNote = o.note || ""; }
            if (o.lading_unit) { info.unit = o.lading_unit; info.unitNote = o.note || ""; }
        });
        return info;
    }

    function dateText(info) {
        if (!info) return "";
        // a note on an unknown date or a journal says more than, or the same as, the sentence
        if (info.dateNote && info.dateBasis === "unknown") return info.dateNote;
        if (info.dateBasis === "journal entry") return DATE[info.dateBasis];
        if (info.dateBasis === "packer's book") return DATE[info.dateBasis];
        return [DATE[info.dateBasis], info.dateNote].filter(Boolean).join(" ");
    }

    function unitText(info) {
        if (!info) return "";
        // IV-26 O 19-33: the headings give a date and do not say the ship arrived
        const unit = info.unit === "arrival" && info.dateBasis !== "arrival" ? "ship" : info.unit;
        if (info.unitNote && (unit === "mixed" || unit === "unknown")) return info.unitNote;
        return [UNIT[unit], info.unitNote].filter(Boolean).join(" ");
    }

    function witnessesText(info) {
        if (!info || !info.witnesses.length) return "";
        return info.witnesses.map(w => {
            const what = [w.document_type, w.shelf_mark].filter(v => v && v !== "unknown").join(", ");
            return `${w.sigil}: ${what || "not described"}`;
        }).join("; ");
    }

    const textFromText = info => !info ? ""
        : Array.isArray(info.textFrom) ? info.textFrom.join(", ") : "not stated";

    // [{label, value}] for the sources of a lading's text, ready to show.
    function sourceLines(info) {
        if (!info) return [];
        const lines = [];
        const witnesses = witnessesText(info);
        if (witnesses) {
            lines.push({label: "Sources", value: [witnesses, info.witnessNote].filter(Boolean).join(". ")});
            lines.push({label: "Text from",
                        value: [textFromText(info), info.textNote].filter(Boolean).join(". ")});
        }
        return lines;
    }

    // The notes, among those `marks` point to, that say words were supplied from another
    // source. `marks` are a heading's or cargo's footnote marks or annotations.
    function suppliedNotes(footnotes, marks) {
        const labels = new Set((marks || [])
            .filter(m => m.type === undefined || m.type === "footnote")
            .map(m => String(m.label)));
        return Object.entries(footnotes || {})
            .filter(([label, note]) => labels.has(label) && SUPPLIED.test(note) && !SAME_DOCUMENT.test(note))
            .map(([, note]) => note);
    }

    return {load, forLading, dateText, unitText, witnessesText, textFromText, sourceLines,
            suppliedNotes, SUPPLIED_LABEL};
})();
