// The cargo record (plan §13): what the tools read out of one cargo -- a row per
// commodity with its quantity, measure, qualifiers and concept, and the frame of
// people and ship around it. Built by process/cargo_records.py.
//
// The records are NOT in the ladings: inside them they add 67% to the corpus every
// visitor downloads. They sit in data/records/<volume>.json.gz, 140-400 KB each, and
// a volume is fetched the first time a reader opens a record in it, then kept for
// the session. Nothing is fetched for a reader who never opens one.
const CargoRecord = (() => {
    const cache = new Map();          // volume -> {ladings: {lading_id: {idx: record}}}
    const pending = new Map();        // volume -> in-flight promise
    const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];

    // "4-19-A-0020" is volume IV-19: the lading id counts the volume in arabic.
    function volumeOf(ladingId) {
        const m = /^(\d+)-(\d+)/.exec(ladingId || '');
        return m && ROMAN[+m[1]] ? `${ROMAN[+m[1]]}-${m[2]}` : null;
    }

    // A cargo's position in its lading, from an identifier that counts positions. Lettered
    // and renumbered cargos do not, so a stored cargo carries `idx` and that is used first.
    function indexOf(cargoId) {
        const m = /-(\d{4})$/.exec(cargoId || '');
        return m ? String(+m[1] - 1) : null;   // the id counts from 1, the record from 0
    }

    async function volume(vol) {
        if (cache.has(vol)) return cache.get(vol);
        if (!pending.has(vol)) {
            pending.set(vol, _fetchGzippedJson(`data/records/${vol}.json.gz`)
                .then(doc => { cache.set(vol, doc); pending.delete(vol); return doc; })
                .catch(err => { pending.delete(vol); throw err; }));
        }
        return pending.get(vol);
    }

    async function forCargo(cargo) {
        const vol = volumeOf(cargo.lading_id), idx = cargo.idx != null ? String(cargo.idx) : indexOf(cargo.id);
        if (!vol || idx === null) return null;
        const doc = await volume(vol);
        return ((doc.ladings || {})[cargo.lading_id] || {})[idx] || null;
    }

    const esc = s => $('<div>').text(s == null ? '' : s).html();

    // An identifier is worth showing only if a reader can follow it: AAT numbers go
    // to Getty, Q-numbers to Wikidata.
    function idLink(c) {
        if (!c || !c.id) return '';
        const q = /^Q\d+$/.test(c.id);
        const href = q ? `https://www.wikidata.org/entity/${c.id}`
                       : `https://vocab.getty.edu/aat/${c.id}`;
        const note = c.broader ? ' (broader)' : c.match && c.match !== 'exact' ? ` (${esc(c.match)})` : '';
        return `<a href="${href}" target="_blank" rel="noopener" title="${q ? 'Wikidata' : 'Getty AAT'} ${esc(c.id)}">`
             + `${esc(c.label || c.id)}</a>${note}`;
    }

    function person(p) {
        if (!p) return '';
        const name = [p.forename, p.surname].filter(Boolean).join(' ');
        const status = (p.status || []).length ? ` <span class="cr-status">${esc(p.status.join(', '))}</span>` : '';
        const place = p.place && p.place.label ? ` <span class="cr-place">of ${esc(p.place.label)}</span>` : '';
        const from = p.from ? ` <span class="cr-from" title="named in the lading heading, not this cargo">(heading)</span>` : '';
        // A person opens the name picker, exactly as a name in the cargo text does:
        // name-picker.js binds one delegated handler for `span.clickable-name[data-pid]`
        // on the document. This was `<a href="entity.html?pid=...">` and went nowhere --
        // entity.html routes on location.hash and has no pid route at all, so every
        // person link in a record landed on "No entity identifier found in URL".
        const inner = p.pid
            ? `<span class="clickable-name" data-pid="${esc(p.pid)}" role="button"
                     title="Find this person, and people who may be the same">${esc(name)}</span>`
            : esc(name);
        return inner + status + place + from;
    }

    // The edition's sign after a quantity (number_signs), as printed.
    const signOf = q => esc((q || {}).sign || '');

    const shipName = ship => !ship ? ''
        : esc(ship.name) + (ship.from ? ' <span class="cr-from">(heading)</span>' : '');

    // A cargo shipped in more than one vessel: each "de navi ..." clause in order. The
    // goods rows say which one they stand under.
    function carriers(list) {
        if (!list || !list.length) return '';
        return '<ol class="cr-carriers">' + list.map(c => {
            const parts = [
                c.master ? `<span class="cr-role">master</span> ${person(c.master)}` : '',
                c.ship ? `<span class="cr-role">ship</span> ${shipName(c.ship)}` : '',
            ].filter(Boolean);
            if (!parts.length) {
                parts.push(c.as === 'lading heading' ? 'the ship of the lading heading'
                    : c.as === 'back-reference' ? 'a ship named earlier' : 'master not read');
            }
            return `<li>${parts.join(' · ')}</li>`;
        }).join('') + '</ol>';
    }

    // The value read from a quantity, else the words as written. `value` is a number (a
    // string in records built before Dec 2026); thousands are grouped where the account
    // wrote them so.
    function quantityText(q) {
        if (q.value == null) return String(q.w || '').trim();
        if (typeof q.value === 'number' && /\d,\d/.test(q.w || ''))
            return q.value.toLocaleString('en-GB', {maximumFractionDigits: 4});
        return String(q.value).trim();
    }

    // What the edition says about the account this cargo is in, and any note that part of
    // the cargo was supplied from another source.
    function accountNotes(cargo, footnotes, date) {
        if (!cargo) return '';
        const info = AccountsMeta.forLading(cargo.lading_id);
        const lines = !info ? [] : [esc(AccountsMeta.unitText(info))].concat(AccountsMeta.sourceLines(info)
            .map(l => `<span class="cr-role">${l.label.toLowerCase()}</span> ${esc(l.value)}`));
        const shown = DateText.show(date);
        if (shown) {
            const meaning = date.inferred ? DateText.INFERRED : info ? AccountsMeta.dateText(info) : '';
            lines.unshift(`<span class="cr-role">date</span> ${esc(shown)}`
                + (meaning ? `. ${esc(meaning)}` : ''));
        }
        AccountsMeta.suppliedNotes(footnotes, cargo.annotations).forEach(note =>
            lines.push(`<span class="supplied-marker">${AccountsMeta.SUPPLIED_LABEL}</span> ${esc(note)}`));
        return lines.length ? `<div class="cr-account">${lines.map(l => `<div>${l}</div>`).join('')}</div>` : '';
    }

    function render(record, cargo, footnotes, date) {
        if (!record) return '<div class="cr-none">No record for this cargo.</div>' + accountNotes(cargo, footnotes, date);
        const f = record.frame || {};
        const frame = [
            f.merchant ? `<span class="cr-role">merchant</span> ${person(f.merchant)}` : '',
            f.master ? `<span class="cr-role">master</span> ${person(f.master)}` : '',
            f.ship ? `<span class="cr-role">ship</span> ${shipName(f.ship)}` : '',
        ].filter(Boolean).join(' · ');

        const rows = (record.rows || []).map(r => {
            const qty = r.quantity ? esc(quantityText(r.quantity)) + signOf(r.quantity) : '';
            // "~" marks a measure with no glossary entry. "~half pecia" reads as it stands (the
            // written word alone would lose the half); otherwise show the words written
            const unit = r.measure && r.measure.key;
            const measure = r.measure ? esc(unit && unit.startsWith('~half ') ? unit.slice(1)
                : unit && unit[0] !== '~' ? unit : r.measure.w) : '<span class="cr-none">counted</span>';
            // The container it travelled in, where the cargo named one: "1 cista cum 29
            // peciis tele lini" is ONE lot of cloth in a chest, not a chest and some cloth.
            const container = (r.container || []).map(c =>
                `${esc(((c.quantity || {}).w || '').trim())}${signOf(c.quantity)} ${esc(c.w)}`.trim()).join(', ');
            const pair = (word, list) => (list || []).map(a =>
                `<span class="cr-extra">${word} ${esc(((a.quantity || {}).w || '').trim())}${signOf(a.quantity)} ${esc((a.measure || {}).w || '')}</span>`);
            // "17 pannis, 4 vergis": the yards are more of the same lot; "continentibus 1800
            // ulnas" what it contains; "ponderantibus 18,000 lb." what it weighs
            const extras = [...pair('also', r.also), ...pair('containing', r.content), ...pair('weighing', r.equiv)];
            // "ollarum et patellarum": two goods under one count, which the accounts never divide
            const shared = (r.quantity_shared_with || []).map(i => ((record.rows || [])[i] || {}).span || {});
            if (shared.length) extras.push(`<span class="cr-extra" title="one count for these goods together; the accounts do not say how it divides">shared with ${shared.map(s => esc(s.w || '')).join(', ')}</span>`);
            const extra = extras.join(' ');
            const quals = (r.qualifiers || []).map(q => q.geo
                ? `<span class="cr-qual cr-geo" title="a place the goods are named with — not proof of origin (${esc(q.geo.id)})">${esc(q.w)}</span>`
                : `<span class="cr-qual">${esc(q.w)}</span>`).join(' ');
            const concept = r.concept || {};
            const ids = (concept.aat || []).map(idLink).filter(Boolean).join(', ')
                || '<span class="cr-none">no identifier</span>';
            const materials = (concept.materials || []).length
                ? `<div class="cr-materials">material: ${(concept.materials || []).map(idLink).join(', ')}</div>` : '';
            return `<tr>
                <td class="cr-goods">${(r.concept || {}).match_quality === 'implied' && !(r.span || {}).w
                    ? '<span class="cr-none" title="the entry does not name the goods">implied</span>'
                    : esc((r.span || {}).w)}${r.carrier !== undefined
                    ? ` <span class="cr-from" title="the numbered ship above">(ship ${r.carrier + 1})</span>` : ''}${quals ? `<div class="cr-quals">${quals}</div>` : ''}</td>
                <td class="cr-qty">${qty}${extra ? `<div>${extra}</div>` : ''}</td>
                <td class="cr-measure">${measure}${container
                    ? `<div class="cr-container" title="the container the accounts name for this lot">in ${container}</div>` : ''}</td>
                <td class="cr-concept">${esc(concept.label || concept.key || '—')}
                    <div class="cr-ids">${ids}</div>${materials}</td>
            </tr>`;
        }).join('');

        return `<div class="cargo-record">
            ${frame ? `<div class="cr-frame">${frame}</div>` : ''}
            ${carriers(record.carriers)}
            ${rows ? `<table class="cr-rows"><thead><tr><th>goods</th><th>quantity</th><th>measure</th><th>concept</th></tr></thead><tbody>${rows}</tbody></table>`
                   : '<div class="cr-none">No commodity rows were read in this cargo.</div>'}
            <div class="cr-foot">read from the ${esc(record.from || 'published spans')}; a place on goods is recorded as
                <em>undecided</em> until a curator says whether it is the origin</div>
            ${accountNotes(cargo, footnotes, date)}
        </div>`;
    }

    return {forCargo, render, volumeOf, indexOf};
})();
