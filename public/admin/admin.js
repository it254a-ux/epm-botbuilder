/* Admin panel. Works only on the platform's own domains and only for role=admin accounts
   (the server enforces both -- this page is just a convenience). Rendered with textContent only. */
(function () {
    var app = document.getElementById('app');
    function api(path, method, body) {
        return fetch(path, { method: method || 'GET', credentials: 'same-origin',
            headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
            .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.__status = r.status; return j; }); });
    }
    function el(tag, attrs, kids) {
        var e = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) {
            if (k === 'text') e.textContent = attrs[k]; else if (k === 'class') e.className = attrs[k];
            else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), attrs[k]); else e.setAttribute(k, attrs[k]);
        });
        (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
        return e;
    }
    function clear() { while (app.firstChild) app.removeChild(app.firstChild); }
    function act(body) { return api('/api/admin', 'POST', body).then(function (r) { if (r.error) alert(r.error); load(); }); }

    function login() {
        clear();
        var email = el('input', { type: 'email', placeholder: 'Admin email', autocomplete: 'username' }), pw = el('input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' }), msg = el('div', { class: 'err' });
        var code = el('input', { type: 'text', inputmode: 'numeric', maxlength: '6', placeholder: '6-digit code', autocomplete: 'one-time-code', style: 'display:none;margin-top:10px' });
        var go = el('button', { class: 'primary', text: 'Sign in', onclick: function () {
            api('/api/auth?action=login', 'POST', { email: email.value, password: pw.value, code: code.value }).then(function (r) {
                if (r.owner) return load();
                if (r.needs_code) { code.style.display = 'block'; code.focus(); }
                msg.textContent = r.error || 'Could not sign in.'; }); } });
        app.appendChild(el('div', { class: 'card adm-login' }, [el('div', { class: 'adm-mark', text: 'EP' }), el('h2', { text: 'Admin sign in' }), el('p', { class: 'sub', text: 'Executive Prime Markets' }), email, el('div', { style: 'height:10px' }), pw, code, msg, el('div', { style: 'margin-top:14px' }, [go])]));
    }

    var PALETTE = [['#f5c451', '#ff9f43'], ['#38bdf8', '#8b7bff'], ['#22d39a', '#38bdf8'], ['#ff7a90', '#ffb020'], ['#8b7bff', '#ff7ab6']];
    function avatar(text, i) {
        var c = PALETTE[i % PALETTE.length];
        return el('div', { class: 'adm-av', style: '--c1:' + c[0] + ';--c2:' + c[1], text: (text || '?').trim().charAt(0).toUpperCase() });
    }
    function btn(label, kind, fn) { return el('button', { class: kind, text: label, onclick: fn }); }
    function stat(value, label, color) { return el('div', { class: 'adm-stat', style: '--c:' + color }, [el('b', { text: String(value) }), el('span', { text: label })]); }

    // ================= panel shell: menu on the left, one section at a time =================
    var SECTIONS = [
        ['dashboard', '🏠', 'Dashboard', 'How the whole business is doing today.', 'Overview'],
        ['signals', '📡', 'Signals', 'Choose which markets the signal machine watches.', 'Signals'],
        ['results', '📊', 'Signal results', 'See and download how every signal ended.', null],
        ['clients', '🔑', 'Client codes', 'Access codes for the client trading bot.', null],
        ['requests', '📥', 'Requests', 'New sites and address requests waiting for you.', 'Platform'],
        ['sites', '🌐', 'Sites', 'Approve, pause or remove a site, and set your share.', null],
        ['support', '🎧', 'Support', 'Questions and problems from your sites, so none is forgotten.', null],
        ['payouts', '💵', 'Payouts', 'What each site is owed and what you have paid.', null],
        ['look', '🎨', 'Site look', 'Logo, colour, font and contacts of every site.', null],
        ['accounts', '👥', 'Accounts', 'Everyone who can sign in.', null],
        ['frozen', '🧊', 'Frozen', 'Paused sites and switched-off accounts.', null],
        ['rates', '💰', 'Rates', 'What you keep from each site, and how it changed.', null],
        ['siteact', '📈', 'Site activity', 'Everything that happened on the sites.', null],
        ['bots', '🤖', 'Free bots', 'The free bots visitors can load.', 'Services'],
        ['usage', '🧠', 'Master AI usage', 'How much visitors use the Forex Trader AI.', null],
        ['realdemo', '🔁', 'Real ↔ Demo', 'Which accounts are shown as Real Account.', 'Admin'],
        ['keys', '🔐', 'API keys', 'Which keys and settings the site is running with.', null],
        ['activity', '🕘', 'Activity log', 'Who changed what, and when.', null],
        ['dustbin', '🗑️', 'Dustbin', 'A record of what was deleted for good.', null],
        ['settings', '⚙️', 'Settings', 'Look, status, downloads and installing the app.', null],
        ['security', '🔒', 'Security', 'Protect this admin page.', null]
    ];
    var showSection = null;
    function sectionFromHash() {
        var h = (location.hash || '').replace('#', '');
        var home = pref('home'); return SECTIONS.some(function (x) { return x[0] === h; }) ? h : (SECTIONS.some(function (x) { return x[0] === home; }) ? home : 'dashboard');
    }
    function go(name) { if (location.hash === '#' + name) { if (showSection) showSection(name); } else location.hash = '#' + name; }
    window.addEventListener('hashchange', function () { if (showSection) showSection(sectionFromHash()); });

    // The signals secret is typed once per visit and kept only in this browser tab.
    function getKey() { try { return sessionStorage.getItem('signalsKey') || ''; } catch (e) { return ''; } }
    function setKey(v) { try { if (v) sessionStorage.setItem('signalsKey', v); else sessionStorage.removeItem('signalsKey'); } catch (e) {} }
    function secretCard(onDone, note) {
        var inp = el('input', { type: 'password', placeholder: 'Paste your signals secret', autocomplete: 'off' });
        var eye = el('button', { class: 'b-ghost', text: 'Show', onclick: function () { var h = inp.type === 'password'; inp.type = h ? 'text' : 'password'; eye.textContent = h ? 'Hide' : 'Show'; } });
        var ok = el('button', { class: 'b-ok', text: 'Unlock', onclick: function () { var v = inp.value.trim(); if (!v) return; setKey(v); onDone(); } });
        inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') ok.click(); });
        return el('div', { class: 'card' }, [el('h2', { text: 'Signals secret' }),
            el('p', { class: 'sub', text: note || 'This part needs your signals secret. Paste it once; it stays only in this browser tab.' }),
            el('div', { class: 'adm-row' }, [inp, eye, ok])]);
    }
    function keyApi(path, method, body) {
        return fetch(path, { method: method, headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getKey() }, body: body ? JSON.stringify(body) : undefined })
            .then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (j) {
                    if (r.status === 401) { setKey(''); throw new Error('Wrong secret. Paste it again.'); }
                    if (!r.ok || j.ok === false) throw new Error(j.error || 'Request failed');
                    return j;
                });
            });
    }
    function wrongSecret(box, e) {
        while (box.firstChild) box.removeChild(box.firstChild);
        box.appendChild(el('p', { class: 'err', text: e.message }));
        box.appendChild(secretCard(function () { go(sectionFromHash()); showSection(sectionFromHash()); }));
    }
    function when(t) { return t ? new Date(t * 1000).toLocaleString() : '-'; }
    function dateOnly(t) { return t ? new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '-'; }
    function ago(t) { if (!t) return 'never'; var s = Math.max(0, Math.floor(Date.now() / 1000 - t)); if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; return Math.floor(s / 86400) + ' d ago'; }
    function h(tag, cls, text, kids) { var a = {}; if (cls) a['class'] = cls; if (text != null) a.text = String(text); return el(tag, a, kids); }
    function empty(n) { while (n.firstChild) n.removeChild(n.firstChild); }
    function fit(box) { box.style.setProperty('--n', String(box.children.length || 1)); return box; }
    function statRow(kids) { return fit(h('div', 'adm-stats', null, kids)); }
    // List / table switch: returns {node, mode}
    function viewSwitch(cur, onpick) { return chips([['cards', 'Cards'], ['table', 'Table']], cur, onpick); }
    function barRows(rows, cls) {
        var mx = Math.max(1, Math.max.apply(null, rows.map(function (r) { return r.v; })));
        return h('div', 'adm-hbars', null, rows.map(function (r) { return h('div', 'adm-hbar', null, [h('span', 'adm-hbar-n', r.n), h('div', 'adm-hbar-t', null, [el('i', { class: r.c || cls || 'g', style: 'width:' + Math.max(2, r.v * 100 / mx) + '%' })]), h('b', null, r.t != null ? r.t : r.v), h('small', null, r.s != null ? r.s : '')]); }));
    }
    var NS = 'http://www.w3.org/2000/svg';
    function svg(tag, attrs, kids) { var e = document.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); }); (kids || []).forEach(function (c) { if (c) e.appendChild(c); }); return e; }
    function saveFile(name, text, type) {
        var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/csv' })); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
    }
    function toCsv(head, rows) {
        var q = function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; };
        return [head.map(q).join(',')].concat(rows.map(function (r) { return r.map(q).join(','); })).join('\n');
    }
    function copyText(t, done) { if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { if (done) done(); }); }
    function pref(k, v) { try { if (v === undefined) return localStorage.getItem('adm.' + k); localStorage.setItem('adm.' + k, v); } catch (e) {} return null; }
    function select(options, value, onchange) {
        var s = el('select', {}, options.map(function (o) { var op = el('option', { value: o[0], text: o[1] }); if (o[0] === value) op.selected = true; return op; }));
        s.addEventListener('change', function () { onchange(s.value); }); return s;
    }
    // A row of filter buttons: opts = [[value, label, count?]]
    function chips(opts, cur, onpick) {
        var box = h('div', 'adm-chips'), val = cur;
        function draw() {
            empty(box);
            opts.forEach(function (o) {
                box.appendChild(el('button', { class: 'adm-chip' + (o[0] === val ? ' on' : ''), onclick: function () { val = o[0]; draw(); onpick(val); } },
                    [document.createTextNode(o[1]), o[2] != null ? h('b', null, o[2]) : null]));
            });
        }
        draw(); return box;
    }
    // Sortable, paged table. cols = [{h, get(row) -> text or node, sort(row) -> value, num}]
    function dataTable(cols, pageSize) {
        var st = { rows: [], sort: -1, dir: 1, page: 0 }, wrap = h('div', 'adm-tablewrap'), pager = h('div', 'adm-pager'), root = h('div', null, null, [wrap, pager]);
        function draw() {
            empty(wrap); empty(pager);
            var rows = st.rows.slice();
            if (st.sort >= 0) {
                var c = cols[st.sort];
                rows.sort(function (a, b) { var x = c.sort(a), y = c.sort(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (x < y ? -1 : x > y ? 1 : 0) * st.dir; });
            }
            var pages = Math.max(1, Math.ceil(rows.length / pageSize)); if (st.page >= pages) st.page = pages - 1;
            var tr = h('tr');
            cols.forEach(function (c, i) {
                tr.appendChild(el('th', { class: (c.num ? 'num ' : '') + (c.sort ? 'sortable' : ''), onclick: function () { if (!c.sort) return; if (st.sort === i) st.dir = -st.dir; else { st.sort = i; st.dir = 1; } draw(); } },
                    [document.createTextNode(c.h + (st.sort === i ? (st.dir > 0 ? ' ▲' : ' ▼') : ''))]));
            });
            var body = h('tbody');
            if (!rows.length) body.appendChild(h('tr', null, null, [el('td', { colspan: String(cols.length), class: 'adm-empty', text: 'Nothing to show for this filter.' })]));
            rows.slice(st.page * pageSize, st.page * pageSize + pageSize).forEach(function (r) {
                var row = h('tr');
                cols.forEach(function (c) { var v = c.get(r), td = h('td', c.num ? 'num' : null); if (v && v.nodeType) td.appendChild(v); else td.textContent = v == null ? '' : String(v); row.appendChild(td); });
                body.appendChild(row);
            });
            wrap.appendChild(h('table', 'adm-table', null, [h('thead', null, null, [tr]), body]));
            if (rows.length > pageSize) {
                pager.appendChild(btn('‹ Back', 'b-ghost', function () { if (st.page > 0) { st.page--; draw(); } }));
                pager.appendChild(h('span', 'muted', 'Page ' + (st.page + 1) + ' of ' + pages + ' · ' + rows.length + ' rows'));
                pager.appendChild(btn('Next ›', 'b-ghost', function () { if (st.page < pages - 1) { st.page++; draw(); } }));
            } else pager.appendChild(h('span', 'muted', rows.length + (rows.length === 1 ? ' row' : ' rows')));
        }
        root.set = function (rows) { st.rows = rows; st.page = 0; draw(); };
        draw(); return root;
    }

    // ---------- signal results data (shared by the dashboard and the Signal results page) ----------
    var tradesCache = null;
    function getTrades(force) {
        if (!force && tradesCache && Date.now() - tradesCache.t < 60000) return tradesCache.p;
        var p = api('/api/admin?resource=smc_trades').then(function (r) { return r.trades || []; });
        tradesCache = { t: Date.now(), p: p }; p.catch(function () { tradesCache = null; }); return p;
    }
    // result in "stakes": a take profit wins its multiple, a stop loses one stake, the rest is not decided
    function resX(x) { return x.status === 'hit_tp' ? (Number(x.tp_multiple) || 0) : x.status === 'stopped' ? -1 : null; }
    function summarise(t) {
        var won = 0, lost = 0, open = 0, expired = 0, net = 0;
        t.forEach(function (x) { if (x.status === 'hit_tp') { won++; net += resX(x); } else if (x.status === 'stopped') { lost++; net -= 1; } else if (x.status === 'open') open++; else expired++; });
        return { n: t.length, won: won, lost: lost, open: open, expired: expired, net: net, rate: won + lost ? Math.round(won * 100 / (won + lost)) : null };
    }
    var RES = { hit_tp: ['active', 'won'], stopped: ['disabled', 'stopped'], open: ['pending', 'open'], expired: ['plan', 'expired'] };
    function resPill(s) { var l = RES[s] || ['plan', s || '?']; return h('span', 'pill ' + l[0], l[1]); }
    function n4(v) { var x = Number(v); return v == null || v === '' || !isFinite(x) ? (v == null ? '' : v) : String(Math.round(x * 10) / 10); }
    function money(v) { return (v > 0 ? '+' : '') + (Math.round(v * 100) / 100); }

    // ---------- Signals: the watchlist ----------
    // A safe test of auto-trade (it buys nothing): for each saved account, would this signal be traded now, and can the server sign in to Deriv?
    function autoCheckCard() {
        var out = h('div', 'adm-actlist');
        var name = el('input', { type: 'text', value: 'Wall Street 30', placeholder: 'Market name, e.g. Wall Street 30' });
        var side = select([['BUY', 'BUY'], ['SELL', 'SELL']], 'BUY', function () {});
        var go2 = btn('Check auto-trade now', 'b-pri', function () {
            empty(out); out.appendChild(h('p', 'muted', 'Checking…'));
            keyApi('/api/auto-trade?action=check&name=' + encodeURIComponent(name.value.trim() || 'US 500') + '&side=' + side.value, 'GET').then(function (d) {
                empty(out);
                if (!(d.accounts || []).length) { out.appendChild(h('p', 'muted', 'No account has saved auto-trade settings yet.')); return; }
                d.accounts.forEach(function (a) {
                    var bad = (a.deriv || '').indexOf('FAILED') === 0;
                    out.appendChild(h('div', 'adm-row', null, [
                        h('b', null, a.account + ' (' + a.type + ') — ' + (a.on ? 'ON' : 'OFF')),
                        h('span', 'pill ' + (a.wouldTrade === 'yes' ? 'ok' : 'pending'), 'Would trade ' + name.value + ' ' + side.value + ': ' + a.wouldTrade),
                        h('span', 'pill ' + (bad ? 'bad' : 'ok'), 'Deriv: ' + (a.deriv || '-')),
                        a.priceCheck ? h('span', 'pill ' + (/REFUSED|not offered/.test(a.priceCheck) ? 'bad' : 'ok'), 'Trade check: ' + a.priceCheck) : null,
                        a.marketOpen ? h('span', 'pill ' + (/^yes/.test(a.marketOpen) ? 'ok' : 'bad'), 'Market open: ' + a.marketOpen) : null,
                        a.accepted ? h('span', 'pill ' + (/^none|^unknown/.test(a.accepted) ? 'bad' : 'ok'), 'Deriv accepts: ' + a.accepted) : null,
                        a.multipliersOffered ? h('span', 'pill ok', 'Multipliers Deriv offers: ' + a.multipliersOffered) : null,
                        h('span', 'muted', 'Markets: ' + (a.tradesMarkets || []).join(', ') + ' · stake ' + a.stake + ' · today ' + a.tradesToday + ' · open ' + a.openTrades + (a.note ? ' · note: ' + a.note : '') + (a.lastSkip ? ' · last skip: ' + a.lastSkip.name + ' ' + a.lastSkip.side + ' - ' + a.lastSkip.why : ''))
                    ]));
                });
            }).catch(function (e) { empty(out); out.appendChild(h('p', 'err', e.message)); });
        });
        return widget('Auto-trade check', 'Buys nothing. Shows, for every saved account, whether a signal would be traded right now and whether the server can sign in to Deriv.', h('div', null, null, [h('div', 'adm-row', null, [name, side, go2]), out]));
    }
    function buildSignals(box) {
        if (!getKey()) { box.appendChild(secretCard(function () { showSection('signals'); })); return; }
        box.appendChild(autoCheckCard());
        var markets = [], mainList = [], checks = {}, saved = {}, view = 'all', groupInfo = {};
        var msg = el('span', { class: 'adm-msg' });
        function say(t, k) { msg.textContent = t || ''; msg.className = 'adm-msg ' + (k || ''); }
        var list = h('div', 'adm-wl', null, [h('p', 'muted', 'Loading markets…')]);
        var tiles = h('div', 'adm-stats'), dirtyPill = h('span', 'pill pending', 'unsaved changes'); dirtyPill.style.display = 'none';
        var search = el('input', { type: 'search', placeholder: 'Search markets, e.g. EUR or Bitcoin' });
        function ticked() { var n = 0; Object.keys(checks).forEach(function (k) { if (checks[k].checked) n++; }); return n; }
        function dirtyCount() { var n = 0; Object.keys(checks).forEach(function (k) { if (!!checks[k].checked !== !!saved[k]) n++; }); return n; }
        function refresh() {
            var on = ticked(), d = dirtyCount(), openOn = markets.filter(function (m) { return m.open && checks[m.symbol] && checks[m.symbol].checked; }).length;
            empty(tiles);
            tiles.appendChild(stat(on, 'Watching', '#22d39a')); tiles.appendChild(stat(markets.length, 'Markets available', '#38bdf8'));
            tiles.appendChild(stat(openOn, 'Watched and open now', '#f5c451')); tiles.appendChild(stat(markets.filter(function (m) { return !m.open; }).length, 'Closed right now', '#ff9f43')); fit(tiles);
            dirtyPill.style.display = d ? '' : 'none'; dirtyPill.textContent = d + ' unsaved change' + (d === 1 ? '' : 's');
            Object.keys(groupInfo).forEach(function (g) { var n = 0; groupInfo[g].items.forEach(function (m) { if (checks[m.symbol].checked) n++; }); groupInfo[g].small.textContent = n + ' of ' + groupInfo[g].items.length + ' watched'; });
        }
        function applyFilter() {
            var t = search.value.trim().toLowerCase();
            Array.prototype.forEach.call(list.querySelectorAll('label.adm-mrow'), function (r) {
                var cb = checks[r.dataset.symbol], m = r._m;
                var ok = (!t || r.dataset.text.indexOf(t) !== -1) && (view === 'all' || (view === 'on' && cb.checked) || (view === 'off' && !cb.checked) || (view === 'open' && m.open));
                r.style.display = ok ? '' : 'none';
            });
            Array.prototype.forEach.call(list.querySelectorAll('details'), function (d) {
                var any = Array.prototype.some.call(d.querySelectorAll('label.adm-mrow'), function (r) { return r.style.display !== 'none'; });
                d.style.display = any ? '' : 'none'; if (t && any) d.open = true;
            });
        }
        function draw() {
            empty(list); checks = {}; groupInfo = {};
            var groups = {};
            markets.forEach(function (m) { (groups[m.marketName] = groups[m.marketName] || []).push(m); });
            Object.keys(groups).sort().forEach(function (g) {
                var d = el('details', { class: 'adm-grp' }), small = h('small', null, '');
                groupInfo[g] = { items: groups[g], small: small };
                d.appendChild(el('summary', {}, [h('span', null, g), small]));
                d.appendChild(el('div', { class: 'adm-row adm-grp-tools' }, [
                    btn('Watch this group', 'b-ghost', function () { groups[g].forEach(function (m) { checks[m.symbol].checked = true; }); refresh(); applyFilter(); }),
                    btn('Stop watching this group', 'b-ghost', function () { groups[g].forEach(function (m) { checks[m.symbol].checked = false; }); refresh(); applyFilter(); })]));
                groups[g].sort(function (x, y) { return x.name.localeCompare(y.name); }).forEach(function (m) {
                    var cb = el('input', { type: 'checkbox' }); cb.checked = !!m.enabled; cb.addEventListener('change', refresh);
                    checks[m.symbol] = cb;
                    var row = el('label', { class: 'adm-mrow' }, [cb,
                        el('span', { class: 'adm-mname' }, [h('span', null, (mainList.indexOf(m.symbol) !== -1 ? '⭐ ' : '') + m.name), h('small', null, m.symbol)]),
                        h('span', 'pill ' + (m.open ? 'active' : 'pending'), m.open ? 'open' : 'closed')]);
                    row.dataset.text = (m.name + ' ' + m.symbol + ' ' + g).toLowerCase(); row.dataset.symbol = m.symbol; row._m = m;
                    d.appendChild(row);
                });
                list.appendChild(d);
            });
            refresh(); applyFilter();
        }
        function setAll(fn) { Object.keys(checks).forEach(function (k) { checks[k].checked = fn(k); }); refresh(); applyFilter(); }
        search.addEventListener('input', applyFilter);
        var quick = select([['', 'Quick pick…'], ['focus', '⭐ Focus markets only'], ['open', 'Only markets open now'], ['all', 'Everything'], ['none', 'Nothing']], '', function (v) {
            if (v === 'focus') setAll(function (k) { return mainList.indexOf(k) !== -1; });
            else if (v === 'open') setAll(function (k) { return checks[k].parentNode && !!markets.filter(function (m) { return m.symbol === k; })[0].open; });
            else if (v === 'all') setAll(function () { return true; }); else if (v === 'none') setAll(function () { return false; });
            else if (v.indexOf('g:') === 0) setAll(function (k) { return markets.filter(function (m) { return m.symbol === k; })[0].marketName === v.slice(2); });
            if (v) say('Press Save to keep this choice.'); quick.value = '';
        });
        var save = btn('Save watchlist', 'b-ok', function () {
            var map = {}; markets.forEach(function (m) { map[m.symbol] = checks[m.symbol].checked; });
            say('Saving…');
            keyApi('/api/signal-admin', 'POST', { symbols: map }).then(function (d) { saved = map; refresh(); say('Saved. Now watching ' + d.enabled + ' markets. ' + new Date().toLocaleTimeString(), 'ok'); }).catch(function (e) { say(e.message, 'bad'); });
        });
        var viewChips = chips([['all', 'All'], ['on', 'Watched'], ['off', 'Not watched'], ['open', 'Open now']], 'all', function (v) { view = v; applyFilter(); });
        box.appendChild(tiles);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Markets to watch'),
            h('p', 'sub', 'Tick the markets you want the signal machine to watch, then press Save. Closed markets are skipped automatically.'),
            h('div', 'adm-row', null, [search, quick]),
            h('div', 'adm-row', null, [viewChips, h('span', 'adm-grow'), dirtyPill,
                btn('Undo changes', 'b-ghost', function () { setAll(function (k) { return !!saved[k]; }); say('Back to the last saved list.'); }),
                btn('Copy watched list', 'b-ghost', function () { var names = markets.filter(function (m) { return checks[m.symbol].checked; }).map(function (m) { return m.name; }); copyText(names.join(', '), function () { say('Copied ' + names.length + ' names.', 'ok'); }); })]),
            list, h('div', 'adm-row adm-savebar', null, [msg, h('span', 'adm-grow'), save])]));
        var perf = dataTable([
            { h: 'Market', get: function (r) { return r.name; }, sort: function (r) { return r.name; } },
            { h: 'Watched', get: function (r) { return h('span', 'pill ' + (r.watch ? 'active' : 'pending'), r.watch ? 'yes' : 'no'); }, sort: function (r) { return r.watch ? 1 : 0; } },
            { h: 'Signals', num: 1, get: function (r) { return r.n; }, sort: function (r) { return r.n; } },
            { h: 'Won', num: 1, get: function (r) { return r.won; }, sort: function (r) { return r.won; } },
            { h: 'Stopped', num: 1, get: function (r) { return r.lost; }, sort: function (r) { return r.lost; } },
            { h: 'Win rate', num: 1, get: function (r) { return r.rate == null ? '-' : r.rate + '%'; }, sort: function (r) { return r.rate; } },
            { h: 'Net (stakes)', num: 1, get: function (r) { return h('span', r.net >= 0 ? 'ok' : 'bad', money(r.net)); }, sort: function (r) { return r.net; } },
            { h: 'Last signal', get: function (r) { return ago(r.last); }, sort: function (r) { return r.last; } }], 12);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'How each market has done'), h('p', 'sub', 'Past signals per market, next to whether you are watching it now. Click a heading to sort.'), perf]));
        function drawPerf() {
            getTrades().then(function (t) {
                var m = {}; t.forEach(function (x) { (m[x.symbol_name] = m[x.symbol_name] || []).push(x); });
                perf.set(Object.keys(m).map(function (k) { var r = summarise(m[k]); r.name = k; r.last = Math.max.apply(null, m[k].map(function (x) { return Number(x.entry_time) || 0; })); r.watch = markets.some(function (mk) { return mk.name === k && checks[mk.symbol] && checks[mk.symbol].checked; }); return r; }));
            }).catch(function () {});
        }
        keyApi('/api/signal-admin', 'GET').then(function (d) {
            markets = d.markets || []; mainList = d.main || [];
            markets.forEach(function (m) { saved[m.symbol] = !!m.enabled; });
            if (!markets.length) {
                empty(list); list.appendChild(h('p', 'muted', d.derivError ? 'The server could not reach Deriv (' + d.derivError + '). Trying from this browser instead…' : 'No markets returned.'));
                if (d.derivError) {
                    var ws; try { ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public'); } catch (e) { ws = null; }
                    if (!ws) return;
                    var tm = setTimeout(function () { try { ws.close(); } catch (e) {} }, 15000);
                    ws.onopen = function () { ws.send(JSON.stringify({ active_symbols: 'full', req_id: 1 })); };
                    ws.onmessage = function (ev) {
                        var m; try { m = JSON.parse(ev.data); } catch (e) { return; } clearTimeout(tm); try { ws.close(); } catch (e) {}
                        var l = (m.active_symbols || []).filter(function (x) { return x.underlying_symbol; });
                        if (!l.length) { empty(list); list.appendChild(h('p', 'err', 'Deriv did not send the markets: ' + ((m.error && m.error.message) || 'no list') + '. Try again in a minute.')); return; }
                        keyApi('/api/signal-admin', 'POST', { markets: l }).then(function () { showSection('signals'); }).catch(function (e) { say(e.message, 'bad'); });
                    };
                    ws.onerror = function () { empty(list); list.appendChild(h('p', 'err', 'Could not reach Deriv from this browser either. Try again in a minute.')); };
                }
                return;
            }
            var seen = {}; markets.forEach(function (m) { seen[m.marketName] = 1; });
            Object.keys(seen).sort().forEach(function (g) { quick.appendChild(el('option', { value: 'g:' + g, text: 'Only ' + g })); });
            draw(); drawPerf();
            if (d.source === 'environment') say('Nothing saved yet: the ticks shown come from WATCH_SYMBOLS. Press Save to store them.');
        }).catch(function (e) { wrongSecret(box, e); });
    }

    // ---------- Client codes ----------
    function buildClients(box) {
        if (!getKey()) { box.appendChild(secretCard(function () { showSection('clients'); })); return; }
        var cmsg = el('p', { class: 'adm-msg' });
        function say(t, k) { cmsg.textContent = t || ''; cmsg.className = 'adm-msg ' + (k || ''); }
        var name = el('input', { type: 'text', maxlength: '60', placeholder: 'Client name, e.g. Canada tester' });
        var days = el('input', { type: 'text', inputmode: 'numeric', value: '7', style: 'max-width:90px' });
        var howMany = el('input', { type: 'text', inputmode: 'numeric', value: '1', style: 'max-width:70px' });
        var listBox = h('div', 'adm-list adm-list--one'), sumBox = h('div', 'adm-stats adm-stats--6'), toolBox = h('div', 'adm-row');
        var all = [], nowT = 0, filt = 'all', q = '', sortBy = 'new';
        var search = el('input', { type: 'search', placeholder: 'Search by name or code' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); drawList(); });
        function isSoon(c) { return c.active && c.expiresAt && c.expiresAt > nowT && c.expiresAt - nowT < 3 * 86400; }
        function state(c) { return !c.active ? 'off' : (c.expiresAt && nowT >= c.expiresAt) ? 'ended' : !c.startedAt ? 'unused' : 'working'; }
        function load(keepMsg) {
            if (!keepMsg) say('Loading…');
            return keyApi('/api/client-signals', 'POST', { action: 'list' }).then(function (r) { if (!keepMsg) say(''); all = r.codes || []; nowT = r.now || Math.floor(Date.now() / 1000); drawAll(); }).catch(function (e) { wrongSecret(box, e); });
        }
        function act(action, code) { return keyApi('/api/client-signals', 'POST', { action: action, code: code }).then(function () { return load(); }).catch(function (e) { say(e.message, 'bad'); }); }
        function drawAll() {
            var live = all.filter(function (c) { return state(c) === 'working' || state(c) === 'unused'; });
            var online = all.filter(function (c) { return c.lastSeen && nowT - c.lastSeen < 600; });
            var soon = all.filter(function (c) { return c.active && c.expiresAt && c.expiresAt > nowT && c.expiresAt - nowT < 3 * 86400; });
            empty(sumBox);
            [[all.length, 'Codes', '#f5c451'], [live.length, 'Working', '#22d39a'], [online.length, 'Online now', '#38bdf8'], [soon.length, 'Ending in 3 days', '#ffb020'],
             [all.filter(function (c) { return state(c) === 'unused'; }).length, 'Not used yet', '#8b7bff'], [all.filter(function (c) { var s = state(c); return s === 'off' || s === 'ended'; }).length, 'Off or ended', '#ff7a90']]
                .forEach(function (t) { sumBox.appendChild(stat(t[0], t[1], t[2])); }); fit(sumBox);
            empty(toolBox);
            var cnt = function (s) { return all.filter(function (c) { return state(c) === s; }).length; };
            toolBox.appendChild(chips([['all', 'All', all.length], ['working', 'Working', cnt('working')], ['unused', 'Not used yet', cnt('unused')], ['off', 'Off', cnt('off')], ['ended', 'Ended', cnt('ended')], ['soon', 'Ending soon', all.filter(function (c) { return isSoon(c); }).length]], filt, function (v) { filt = v; drawList(); }));
            drawList();
        }
        function drawList() {
            empty(listBox);
            var rows = all.filter(function (c) { return (filt === 'all' || (filt === 'soon' ? isSoon(c) : state(c) === filt)) && (!q || (c.name + ' ' + c.code).toLowerCase().indexOf(q) !== -1); });
            if (sortBy === 'name') rows.sort(function (a, b) { return a.name.localeCompare(b.name); });
            else if (sortBy === 'ending') rows.sort(function (a, b) { return (a.expiresAt || 9e12) - (b.expiresAt || 9e12); });
            else if (sortBy === 'seen') rows.sort(function (a, b) { return (b.lastSeen || 0) - (a.lastSeen || 0); });
            if (!all.length) { listBox.appendChild(h('p', 'muted', 'No codes yet. Make the first one above.')); return; }
            if (!rows.length) { listBox.appendChild(h('p', 'muted', 'No codes match this filter.')); return; }
            rows.forEach(function (c, i) {
                var s = state(c), pill = s === 'off' ? ['disabled', 'off'] : s === 'ended' ? ['disabled', 'ended'] : ['active', 'working'];
                var left = c.expiresAt && s !== 'ended' && s !== 'off' ? c.expiresAt - nowT : null;
                var bar = left != null && c.days ? h('div', 'adm-meter', null, [el('i', { style: 'width:' + Math.max(2, Math.min(100, left * 100 / (c.days * 86400))) + '%' })]) : null;
                var online = c.lastSeen && nowT - c.lastSeen < 600;
                listBox.appendChild(el('div', { class: 'adm-item' }, [avatar(c.name, i), el('div', { class: 'adm-main' }, [
                    el('div', { class: 'adm-name' }, [h('span', 'adm-code', c.code), h('span', 'pill ' + pill[0], pill[1]), s === 'unused' ? h('span', 'pill pending', 'not used yet') : null, online ? h('span', 'pill ok', 'online') : null,
                        left != null && left < 3 * 86400 ? h('span', 'pill pending', 'ends in ' + (left < 86400 ? Math.max(1, Math.round(left / 3600)) + ' h' : Math.round(left / 86400) + ' d')) : null]),
                    h('div', 'adm-meta', c.name + ' · ' + (c.days ? c.days + ' days' : 'no end') + (c.startedAt ? ' · started ' + dateOnly(c.startedAt) + (c.expiresAt ? ' · ends ' + dateOnly(c.expiresAt) : '') : '') + (c.lastSeen ? ' · last seen ' + ago(c.lastSeen) : ' · never seen')),
                    bar]),
                    el('div', { class: 'adm-actions' }, [
                        btn('Copy code', 'b-info', function () { copyText(c.code, function () { say('Copied ' + c.code, 'ok'); }); }),
                        btn('Copy invite', 'b-ghost', function () { copyText('Your Executive Prime access code: ' + c.code + (c.days ? '\nIt works for ' + c.days + ' days from the first time you use it.' : ''), function () { say('Invite text copied.', 'ok'); }); }),
                        btn(c.active ? 'Switch off' : 'Switch on', c.active ? 'b-warn' : 'b-ok', function () { act(c.active ? 'off' : 'on', c.code); }),
                        btn('Delete', 'b-bad', function () { if (confirm('Delete ' + c.code + ' (' + c.name + ')?')) act('remove', c.code); })])]));
            });
        }
        function make() {
            var n = Math.max(1, Math.min(10, parseInt(howMany.value, 10) || 1)), base = name.value.trim(), made = [], chain = Promise.resolve();
            for (var i = 1; i <= n; i++) (function (i) { chain = chain.then(function () { return keyApi('/api/client-signals', 'POST', { action: 'add', name: n > 1 ? base + ' ' + i : base, days: days.value }).then(function (r) { made.push(r.code); }); }); })(i);
            chain.then(function () { name.value = ''; return load(true).then(function () { say((made.length > 1 ? made.length + ' new codes: ' : 'New code: ') + made.join(', '), 'ok'); }); }).catch(function (e) { say(e.message, 'bad'); });
        }
        var sortSel = select([['new', 'Newest first'], ['name', 'Name A–Z'], ['ending', 'Ending soonest'], ['seen', 'Seen most recently']], 'new', function (v) { sortBy = v; drawList(); });
        var dayChips = chips([['7', '7 days'], ['14', '14 days'], ['30', '30 days'], ['90', '90 days'], ['0', 'No end']], '7', function (v) { days.value = v; });
        box.appendChild(sumBox);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Make a code'),
            h('p', 'sub', 'Each client bot needs its own code. The days start counting the first time the client bot uses it. Switch a code off to stop that client at once.'),
            h('div', 'adm-row', null, [name, h('span', 'muted', 'Days (0 = no end)'), days, h('span', 'muted', 'How many'), howMany, btn('Make a code', 'b-ok', make)]),
            h('div', 'adm-row', null, [h('span', 'muted', 'Quick days:'), dayChips]), cmsg]));
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'All codes'),
                btn('Download list', 'b-ghost', function () { saveFile('client-codes.csv', toCsv(['code', 'name', 'status', 'days', 'started', 'ends', 'last_seen'], all.map(function (c) { return [c.code, c.name, state(c), c.days || 'no end', c.startedAt ? new Date(c.startedAt * 1000).toISOString() : '', c.expiresAt ? new Date(c.expiresAt * 1000).toISOString() : '', c.lastSeen ? new Date(c.lastSeen * 1000).toISOString() : '']; }))); }),
                btn('Delete ended codes', 'b-bad', function () { var e = all.filter(function (c) { return state(c) === 'ended'; }); if (!e.length) { say('No ended codes.'); return; } if (!confirm('Delete ' + e.length + ' ended code(s)?')) return; e.reduce(function (p, c) { return p.then(function () { return keyApi('/api/client-signals', 'POST', { action: 'remove', code: c.code }); }); }, Promise.resolve()).then(function () { return load(); }).catch(function (er) { say(er.message, 'bad'); }); })]),
            h('div', 'adm-row', null, [search, sortSel]), toolBox, listBox]));

        // proof that your signal robot really posts: the latest signals the mailbox holds
        var sigBox = h('div', 'adm-list adm-list--one'), sigHead = h('p', 'sub', 'Loading…');
        function loadSignals() {
            sigHead.textContent = 'Loading…';
            keyApi('/api/client-signals', 'POST', { action: 'signals' }).then(function (r) {
                var t = r.signals || [], now = r.now;
                empty(sigBox);
                if (!t.length) { sigHead.textContent = 'Nothing has arrived yet. Your signal robot has not posted any signal to the site.'; return; }
                var mins = Math.max(0, Math.round((now - t[0].createdAt) / 60));
                sigHead.textContent = 'The last one arrived ' + (mins < 1 ? 'less than a minute' : mins + ' minute' + (mins === 1 ? '' : 's')) + ' ago. Clients get a signal only for 15 minutes.';
                t.forEach(function (x) {
                    var age = now - x.createdAt;
                    sigBox.appendChild(h('div', 'adm-item adm-item--row', null, [h('div', 'adm-main', null, [
                        h('div', 'adm-name', null, [h('span', null, x.name), h('span', 'pill plan', String(x.side || '').toUpperCase()), h('span', 'pill ' + (age <= 900 ? 'active' : 'plan'), age <= 900 ? 'clients can get it' : 'old')]),
                        h('div', 'adm-meta', when(x.createdAt) + ' · entry ' + n4(x.entry))])]));
                });
            }).catch(function (e) { sigHead.textContent = e.message; });
        }
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Signals received from your robot'), sigHead, sigBox,
            h('div', null, null, [btn('Refresh', 'b-ghost', loadSignals)])]));
        loadSignals();
        load();
    }

    // ---------- small charts ----------
    function equityChart(trades) {
        var t = trades.filter(function (x) { return resX(x) != null && Number(x.entry_time); }).sort(function (a, b) { return Number(a.entry_time) - Number(b.entry_time); });
        if (t.length < 2) return h('p', 'muted', 'Not enough finished signals yet to draw a curve.');
        var cum = 0, pts = [0].concat(t.map(function (x) { cum += resX(x); return cum; }));
        var W = 600, H = 150, mn = Math.min.apply(null, pts), mx = Math.max.apply(null, pts); if (mx === mn) mx = mn + 1;
        var X = function (i) { return (i / (pts.length - 1)) * W; }, Y = function (v) { return H - 8 - ((v - mn) / (mx - mn)) * (H - 16); };
        var line = pts.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
        var up = pts[pts.length - 1] >= 0, col = up ? '#22d39a' : '#ff5d73';
        var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', class: 'adm-svg', role: 'img', 'aria-label': 'Running total of signal results' }, [
            svg('line', { x1: 0, x2: W, y1: Y(0), y2: Y(0), stroke: 'rgba(255,255,255,.18)', 'stroke-dasharray': '4 4', 'vector-effect': 'non-scaling-stroke' }),
            svg('polygon', { points: '0,' + H + ' ' + line + ' ' + W + ',' + H, fill: col, opacity: '.14' }),
            svg('polyline', { points: line, fill: 'none', stroke: col, 'stroke-width': '2', 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' })]);
        return h('div', null, null, [s, h('div', 'adm-axis', null, [h('span', null, dateOnly(Number(t[0].entry_time))), h('b', up ? 'ok' : 'bad', money(pts[pts.length - 1]) + ' stakes in total'), h('span', null, dateOnly(Number(t[t.length - 1].entry_time)))])]);
    }
    function dailyBars(trades) {
        var days = [], now = new Date(); now.setHours(0, 0, 0, 0);
        for (var i = 13; i >= 0; i--) { var d = new Date(now); d.setDate(d.getDate() - i); days.push({ d: d, t0: d.getTime() / 1000, won: 0, lost: 0, other: 0 }); }
        trades.forEach(function (x) { var e = Number(x.entry_time); if (!e) return; for (var i = days.length - 1; i >= 0; i--) if (e >= days[i].t0) { if (x.status === 'hit_tp') days[i].won++; else if (x.status === 'stopped') days[i].lost++; else days[i].other++; break; } });
        var mx = Math.max(1, Math.max.apply(null, days.map(function (x) { return x.won + x.lost + x.other; })));
        return h('div', 'adm-bars', null, days.map(function (x) {
            var tot = x.won + x.lost + x.other, seg = function (n, c) { return n ? el('i', { class: c, style: 'height:' + (n * 100 / mx) + '%' }) : null; };
            return el('div', { class: 'adm-bar', title: x.d.toLocaleDateString() + ': ' + tot + ' signals (' + x.won + ' won, ' + x.lost + ' stopped)' }, [h('div', 'adm-bar-col', null, [seg(x.other, 'o'), seg(x.lost, 'l'), seg(x.won, 'w')]), h('span', null, String(x.d.getDate()))]);
        }));
    }
    function marketBars(trades) {
        var m = {};
        trades.forEach(function (x) { var s = (m[x.symbol_name] = m[x.symbol_name] || { name: x.symbol_name, won: 0, lost: 0 }); if (x.status === 'hit_tp') s.won++; else if (x.status === 'stopped') s.lost++; });
        var rows = Object.keys(m).map(function (k) { var s = m[k]; s.n = s.won + s.lost; s.rate = s.n ? s.won * 100 / s.n : 0; return s; }).filter(function (s) { return s.n >= 3; }).sort(function (a, b) { return b.rate - a.rate || b.n - a.n; });
        if (!rows.length) return h('p', 'muted', 'Markets show here after they have 3 finished signals.');
        return h('div', 'adm-hbars', null, rows.slice(0, 10).map(function (s) {
            return h('div', 'adm-hbar', null, [h('span', 'adm-hbar-n', s.name), h('div', 'adm-hbar-t', null, [el('i', { class: s.rate >= 50 ? 'g' : 'r', style: 'width:' + Math.max(3, s.rate) + '%' })]), h('b', null, Math.round(s.rate) + '%'), h('small', null, s.n)]);
        }));
    }

    // ---------- Dashboard ----------
    function buildDashboard(box, statsRow, sites, owners) {
        var greet = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';
        box.appendChild(h('div', 'adm-hello', null, [h('b', null, greet), h('span', 'muted', new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))]));
        var tSig = stat('…', 'Signals so far', '#38bdf8'), tWin = stat('…', 'Won', '#22d39a'), tLoss = stat('…', 'Stopped', '#ff5d73'), tRate = stat('…', 'Win rate', '#f5c451');
        var tNet = stat('…', 'Net result (stakes)', '#8b7bff'), tOpen = stat('…', 'Signals open now', '#ff9f43');
        var cntS = function (st) { return sites.filter(function (x) { return x.status === st; }).length; };
        var tiles10 = statRow([stat(sites.length, 'Sites', '#f5c451'), stat(cntS('active'), 'Active sites', '#22d39a'), stat(cntS('pending'), 'Waiting for approval', '#ffb020'), stat(owners.length, 'Accounts', '#8b7bff'), tOpen, tSig, tWin, tLoss, tRate, tNet]);
        tiles10.style.setProperty('--n', '5'); box.appendChild(tiles10);
        function setTile(t, v) { t.firstChild.textContent = String(v); }

        // needs your attention
        var items = [], attn = h('div', 'adm-attn');
        function drawAttn() {
            empty(attn);
            if (!items.length) { attn.appendChild(h('div', 'adm-attn-row ok', null, [h('span', null, '✓'), h('span', null, 'All clear. Nothing needs you right now.')])); return; }
            items.forEach(function (i) { attn.appendChild(h('div', 'adm-attn-row ' + i.k, null, [h('span', null, i.k === 'warn' ? '⚠' : 'ℹ'), h('span', null, i.t), i.go ? btn(i.b || 'Open', 'b-ghost', function () { go(i.go); }) : null])); });
        }
        function addAttn(k, t, g, b) { items.push({ k: k, t: t, go: g, b: b }); items.sort(function (a, b) { return (a.k === 'warn' ? 0 : 1) - (b.k === 'warn' ? 0 : 1); }); drawAttn(); }
        var pending = sites.filter(function (x) { return x.status === 'pending'; }).length, cd = sites.filter(function (x) { return x.custom_domain_requested; }).length, dis = owners.filter(function (o) { return o.disabled; }).length;
        if (pending) addAttn('warn', pending + (pending === 1 ? ' site is' : ' sites are') + ' waiting for your approval.', 'sites', 'Review');
        if (cd) addAttn('warn', cd + (cd === 1 ? ' site has' : ' sites have') + ' asked for its own web address.', 'sites', 'Review');
        if (dis) addAttn('info', dis + (dis === 1 ? ' account is' : ' accounts are') + ' switched off.', 'accounts', 'See');
        drawAttn();
        api('/api/admin?resource=twofa').then(function (r) { if (r && r.enabled === false) addAttn('warn', 'Two-step login is off for this admin account.', 'security', 'Turn on'); });

        var curve = h('div', null, null, [h('p', 'muted', 'Loading…')]), bars = h('div', null, null, [h('p', 'muted', 'Loading…')]), mk = h('div', null, null, [h('p', 'muted', 'Loading…')]);
        var recent = h('div', 'adm-list adm-list--one', null, [h('p', 'muted', 'Loading…')]);
        getTrades().then(function (t) {
            var sm = summarise(t);
            setTile(tSig, sm.n); setTile(tWin, sm.won); setTile(tLoss, sm.lost); setTile(tRate, sm.rate == null ? '-' : sm.rate + '%'); setTile(tNet, money(sm.net)); setTile(tOpen, sm.open);
            empty(curve); curve.appendChild(equityChart(t)); empty(bars); bars.appendChild(dailyBars(t)); empty(mk); mk.appendChild(marketBars(t));
            empty(recent);
            if (!t.length) { recent.appendChild(h('p', 'muted', 'No signals recorded yet.')); return; }
            var last = Number(t[0].entry_time), age = Date.now() / 1000 - last, wd = new Date().getDay();
            if (age > 36 * 3600 && wd !== 0 && wd !== 1 && wd !== 6) addAttn('warn', 'No new signal for ' + Math.round(age / 3600) + ' hours. Check that the signal machine is running.', 'signals', 'Open');
            t.slice(0, 6).forEach(function (x) {
                recent.appendChild(h('div', 'adm-item adm-item--row', null, [h('div', 'adm-main', null, [
                    h('div', 'adm-name', null, [h('span', null, x.symbol_name), h('span', 'pill plan', String(x.side || '').toUpperCase()), resPill(x.status)]),
                    h('div', 'adm-meta', ago(Number(x.entry_time)) + ' · ' + when(Number(x.entry_time)))])]));
            });
        }).catch(function () { [tSig, tWin, tLoss, tRate, tNet, tOpen].forEach(function (t) { setTile(t, '-'); }); empty(recent); empty(curve); empty(bars); empty(mk); });

        if (getKey()) {
            keyApi('/api/client-signals', 'POST', { action: 'list' }).then(function (r) {
                var now = r.now, codes = r.codes || [];
                var soon = codes.filter(function (c) { return c.active && c.expiresAt && c.expiresAt > now && c.expiresAt - now < 3 * 86400; }).length;
                if (soon) addAttn('info', soon + (soon === 1 ? ' client code ends' : ' client codes end') + ' within 3 days.', 'clients', 'See');
            }).catch(function () {});
        } else addAttn('info', 'Signals secret not entered in this tab, so client codes and markets are hidden from checks.', 'signals', 'Unlock');

        var wid = function (title, sub, body) { return h('div', 'card adm-widget', null, [h('h2', null, title), sub ? h('p', 'sub', sub) : null, body]); };
        var act = h('div', 'adm-list adm-list--one', null, [h('p', 'muted', 'Loading…')]);
        api('/api/admin?resource=audit').then(function (r) {
            empty(act); var a = r.audit || []; if (!a.length) { act.appendChild(h('p', 'muted', 'Nothing has been changed yet.')); return; }
            a.slice(0, 6).forEach(function (x) { act.appendChild(h('div', 'adm-item adm-item--row', null, [h('div', 'adm-main', null, [h('div', 'adm-name', null, [h('span', null, niceAction(x.action)), h('span', 'pill plan', String(x.target))]), h('div', 'adm-meta', when(Math.floor(new Date(x.created_at).getTime() / 1000)))])])); });
        }).catch(function () { empty(act); });
        box.appendChild(h('div', 'adm-grid2', null, [
            wid('Needs your attention', 'Things worth a look today.', attn),
            wid('Results so far', 'Running total of every finished signal, in stakes.', curve),
            wid('Signals per day', 'Last 14 days. Green won, red stopped, grey open or expired.', bars),
            wid('Best markets', 'Win rate, markets with 3+ finished signals.', mk),
            wid('Latest signals', 'The last 6 signals and how they ended.', recent),
            wid('Recent changes', 'The latest things done in this panel.', act)]));
    }
    function niceAction(a) { var s = String(a || '').replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); }

    // ---------- Signal results ----------
    function buildResults(box) {
        var f = { market: '', res: 'all', period: 'all', side: 'all' }, all = [], cur = [];
        var sumBox = h('div', 'adm-stats adm-stats--6'), perMarket, table;
        var info = h('p', 'muted', 'Loading signals…');
        var mkSel = h('span');
        function inPeriod(x) {
            var e = Number(x.entry_time); if (f.period === 'all') return true;
            var d = new Date(); d.setHours(0, 0, 0, 0); var from = d.getTime() / 1000 - (f.period === 'today' ? 0 : (Number(f.period) - 1) * 86400); return e >= from;
        }
        function apply() {
            cur = all.filter(function (x) { return (!f.market || x.symbol_name === f.market) && (f.res === 'all' || x.status === f.res) && (f.side === 'all' || String(x.side).toLowerCase() === f.side) && inPeriod(x); });
            var sm = summarise(cur); empty(sumBox);
            [[sm.n, 'Signals', '#38bdf8'], [sm.won, 'Won', '#22d39a'], [sm.lost, 'Stopped', '#ff5d73'], [sm.rate == null ? '-' : sm.rate + '%', 'Win rate', '#f5c451'], [money(sm.net), 'Net (stakes)', '#8b7bff'], [sm.open, 'Open', '#ff9f43']].forEach(function (t) { sumBox.appendChild(stat(t[0], t[1], t[2])); }); fit(sumBox);
            var m = {}; cur.forEach(function (x) { (m[x.symbol_name] = m[x.symbol_name] || []).push(x); });
            perMarket.set(Object.keys(m).map(function (k) { var s = summarise(m[k]); s.name = k; return s; }));
            table.set(cur.slice().sort(function (a, b) { return Number(b.entry_time) - Number(a.entry_time); }));
            empty(cCurve); cCurve.appendChild(equityChart(cur));
            var wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (l) { return { label: l, won: 0, lost: 0 }; }), hr = []; for (var i = 0; i < 24; i++) hr.push({ label: (i < 10 ? '0' : '') + i, won: 0, lost: 0 });
            cur.forEach(function (x) { var d = new Date(Number(x.entry_time) * 1000), k = x.status === 'hit_tp' ? 'won' : x.status === 'stopped' ? 'lost' : null; if (k) { wd[d.getUTCDay()][k]++; hr[d.getUTCHours()][k]++; } });
            empty(cDay); cDay.appendChild(colChart(wd)); empty(cHour); cHour.appendChild(colChart(hr));
            info.textContent = cur.length + ' of ' + all.length + ' signals match.';
        }
        perMarket = dataTable([
            { h: 'Market', get: function (r) { return r.name; }, sort: function (r) { return r.name; } },
            { h: 'Signals', num: 1, get: function (r) { return r.n; }, sort: function (r) { return r.n; } },
            { h: 'Won', num: 1, get: function (r) { return r.won; }, sort: function (r) { return r.won; } },
            { h: 'Stopped', num: 1, get: function (r) { return r.lost; }, sort: function (r) { return r.lost; } },
            { h: 'Win rate', num: 1, get: function (r) { return r.rate == null ? '-' : r.rate + '%'; }, sort: function (r) { return r.rate; } },
            { h: 'Net (stakes)', num: 1, get: function (r) { return h('span', r.net >= 0 ? 'ok' : 'bad', money(r.net)); }, sort: function (r) { return r.net; } }], 12);
        table = dataTable([
            { h: 'Time', get: function (r) { return when(Number(r.entry_time)); }, sort: function (r) { return Number(r.entry_time); } },
            { h: 'Market', get: function (r) { return r.symbol_name; }, sort: function (r) { return r.symbol_name; } },
            { h: 'Side', get: function (r) { return String(r.side || '').toUpperCase(); }, sort: function (r) { return r.side; } },
            { h: 'Entry', num: 1, get: function (r) { return n4(r.entry); }, sort: function (r) { return Number(r.entry); } },
            { h: 'Take profit', num: 1, get: function (r) { return n4(r.take_profit); }, sort: function (r) { return Number(r.take_profit); } },
            { h: 'Result', get: function (r) { return resPill(r.status); }, sort: function (r) { return r.status; } },
            { h: 'Stakes', num: 1, get: function (r) { var v = resX(r); return v == null ? '' : h('span', v >= 0 ? 'ok' : 'bad', money(v)); }, sort: function (r) { return resX(r); } },
            { h: 'Best reached', num: 1, get: function (r) { return r.best_x != null ? r.best_x + 'x' : ''; }, sort: function (r) { return r.best_x == null ? null : Number(r.best_x); } }], 20);
        var resChips = chips([['all', 'All results'], ['hit_tp', 'Won'], ['stopped', 'Stopped'], ['open', 'Open'], ['expired', 'Expired']], 'all', function (v) { f.res = v; apply(); });
        var perChips = chips([['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['all', 'All time']], 'all', function (v) { f.period = v; apply(); });
        var sideChips = chips([['all', 'Buy and sell'], ['buy', 'Buy'], ['sell', 'Sell']], 'all', function (v) { f.side = v; apply(); });
        var cCurve = h('div'), cDay = h('div'), cHour = h('div');
        var wid = function (t, sub, b) { return h('div', 'card adm-widget', null, [h('h2', null, t), h('p', 'sub', sub), b]); };
        box.appendChild(sumBox);
        box.appendChild(h('div', 'adm-grid2 adm-g3', null, [wid('Running total', 'Result of the signals you chose, in stakes.', cCurve), wid('By weekday', 'Green won, red stopped (GMT).', cDay), wid('By hour of day', 'When signals were taken (GMT).', cHour)]));
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'Look through the signals'),
                btn('Download these (CSV)', 'b-gold', function () { saveFile('signals-filtered.csv', toCsv(['time', 'market', 'side', 'entry', 'take_profit', 'result', 'stakes'], cur.map(function (x) { return [new Date(Number(x.entry_time) * 1000).toISOString(), x.symbol_name, x.side, x.entry, x.take_profit, x.status, resX(x) == null ? '' : resX(x)]; }))); }),
                btn('Refresh', 'b-ghost', function () { getTrades(true).then(function (t) { all = t; apply(); }); })]),
            h('p', 'sub', 'Choose a period, a result or a market. The numbers, the market table and the list all follow your choice.'),
            h('div', 'adm-row', null, [perChips, resChips, sideChips, mkSel]), info]));
        box.appendChild(h('div', 'card', null, [h('h2', null, 'By market'), h('p', 'sub', 'Click a heading to sort.'), perMarket]));
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Every signal'), table]));
        getTrades().then(function (t) {
            all = t; var names = {}; t.forEach(function (x) { names[x.symbol_name] = 1; });
            mkSel.appendChild(select([['', 'All markets']].concat(Object.keys(names).sort().map(function (n) { return [n, n]; })), '', function (v) { f.market = v; apply(); }));
            apply();
        }).catch(function () { info.textContent = 'Could not load the signals.'; });
    }

    // ---------- Sites ----------
    function buildSites(box, sites) {
        var st = 'all', q = '', sortBy = 'new';
        var cnt = function (s) { return sites.filter(function (x) { return x.status === s; }).length; };
        var avg = sites.length ? Math.round(sites.reduce(function (a, s) { return a + Number(s.platform_share || 0); }, 0) / sites.length) : 0;
        box.appendChild(statRow([stat(sites.length, 'Sites', '#f5c451'), stat(cnt('active'), 'Active', '#22d39a'), stat(cnt('pending'), 'Waiting', '#ffb020'), stat(cnt('suspended'), 'Paused', '#ff5d73'),
            stat(sites.filter(function (s) { return s.custom_domain_requested; }).length, 'Own address asked', '#8b7bff'), stat(avg + '%', 'Avg. share', '#38bdf8')]));
        var plans = {}, share = [];
        sites.forEach(function (s) { plans[s.plan] = (plans[s.plan] || 0) + 1; share.push({ n: s.name, v: Number(s.platform_share) || 0, t: (s.platform_share || 0) + '%', s: '' }); });
        var wid = function (t, sub, b) { return h('div', 'card adm-widget', null, [h('h2', null, t), h('p', 'sub', sub), b]); };
        box.appendChild(h('div', 'adm-grid2 adm-g3', null, [
            wid('By status', 'How many sites in each state.', barRows([{ n: 'Active', v: cnt('active'), c: 'g' }, { n: 'Waiting', v: cnt('pending'), c: 'a' }, { n: 'Paused', v: cnt('suspended'), c: 'r' }])),
            wid('By plan', 'Sites on each plan.', barRows(Object.keys(plans).sort().map(function (k) { return { n: k, v: plans[k], c: 'g' }; }))),
            wid('Your share per site', 'The percent you keep from each site.', barRows(share.sort(function (a, b) { return b.v - a.v; }).slice(0, 6)))]));
        var mode = 'cards', list = h('div', 'adm-list'), tab = dataTable([
            { h: 'Site', get: function (s) { return s.name; }, sort: function (s) { return s.name; } },
            { h: 'Address', get: function (s) { return s.domain; }, sort: function (s) { return s.domain; } },
            { h: 'Owner', get: function (s) { return s.owner_email || ''; }, sort: function (s) { return s.owner_email || ''; } },
            { h: 'Plan', get: function (s) { return h('span', 'pill plan', s.plan); }, sort: function (s) { return s.plan; } },
            { h: 'Status', get: function (s) { return h('span', 'pill ' + s.status, s.status); }, sort: function (s) { return s.status; } },
            { h: 'You keep', num: 1, get: function (s) { return s.platform_share + '%'; }, sort: function (s) { return Number(s.platform_share); } },
            { h: 'Created', get: function (s) { return s.created_at ? dateOnly(Math.floor(new Date(s.created_at).getTime() / 1000)) : ''; }, sort: function (s) { return s.created_at || ''; } },
            { h: 'Actions', get: function (s) { return h('div', 'adm-rowbtns', null, [s.status !== 'active' ? btn('Approve', 'b-ok', function () { act({ action: 'set_status', site_id: s.id, status: 'active' }); }) : null, s.status !== 'suspended' ? btn('Suspend', 'b-warn', function () { act({ action: 'set_status', site_id: s.id, status: 'suspended' }); }) : null]); } }], 15);
        tab.style.display = 'none';
        function item(s, i) {
            var acts = h('div', 'adm-actions');
            if (s.status !== 'active') acts.appendChild(btn('✓ Approve', 'b-ok', function () { act({ action: 'set_status', site_id: s.id, status: 'active' }); }));
            if (s.status !== 'suspended') acts.appendChild(btn('⏸ Suspend', 'b-warn', function () { act({ action: 'set_status', site_id: s.id, status: 'suspended' }); }));
            if (s.custom_domain_requested) acts.appendChild(btn('🌐 Approve ' + s.custom_domain_requested, 'b-gold', function () {
                if (confirm('Add ' + s.custom_domain_requested + ' to Vercel and your Deriv redirect list first. Switch the site now?')) act({ action: 'approve_custom', site_id: s.id }); }));
            acts.appendChild(btn('％ Set rate', 'b-info', function () {
                var v = prompt('Platform share % for ' + s.name + ' (blank = plan default)', String(s.platform_share));
                if (v === null) return; act({ action: 'set_rate', site_id: s.id, platform_share: v.trim() === '' ? null : Number(v) }); }));
            if (/^[a-z0-9.-]+$/i.test(s.domain || '')) acts.appendChild(el('a', { class: 'adm-linkbtn', href: 'https://' + s.domain, target: '_blank', rel: 'noopener', text: '↗ Open site' }));
            acts.appendChild(btn('Copy address', 'b-ghost', function () { copyText(s.domain || ''); }));
            if (s.owner_email) acts.appendChild(el('a', { class: 'adm-linkbtn', href: 'mailto:' + encodeURIComponent(s.owner_email).replace('%40', '@'), text: '✉ Email owner' }));
            acts.appendChild(btn('🗑 Delete', 'b-bad', function () {
                if (confirm('Permanently delete the site "' + s.name + '" (' + s.domain + ')? This cannot be undone.')) act({ action: 'delete_site', site_id: s.id }); }));
            var created = s.created_at ? Math.floor(new Date(s.created_at).getTime() / 1000) : 0;
            return el('div', { class: 'adm-item' }, [avatar(s.name, i), h('div', 'adm-main', null, [
                h('div', 'adm-name', null, [h('span', null, s.name), h('span', 'pill ' + s.status, s.status), h('span', 'pill plan', s.plan), h('span', 'pill share', 'You keep ' + s.platform_share + '%'), s.custom_domain_requested ? h('span', 'pill pending', 'wants ' + s.custom_domain_requested) : null]),
                h('div', 'adm-meta', s.domain + (s.owner_email ? ' · ' + s.owner_email : '') + (created ? ' · created ' + dateOnly(created) : ''))]), acts]);
        }
        function draw() {
            empty(list);
            list.style.display = mode === 'cards' ? '' : 'none'; tab.style.display = mode === 'cards' ? 'none' : '';
            var rows = sites.filter(function (s) { return (st === 'all' || s.status === st) && (!q || ((s.name || '') + ' ' + (s.domain || '') + ' ' + (s.owner_email || '')).toLowerCase().indexOf(q) !== -1); });
            if (sortBy === 'name') rows.sort(function (a, b) { return (a.name || '').localeCompare(b.name || ''); });
            else if (sortBy === 'share') rows.sort(function (a, b) { return Number(b.platform_share) - Number(a.platform_share); });
            else if (sortBy === 'attention') rows.sort(function (a, b) { var r = function (s) { return s.status === 'pending' ? 0 : s.custom_domain_requested ? 1 : 2; }; return r(a) - r(b); });
            tab.set(rows);
            if (!rows.length) { list.appendChild(h('p', 'muted', sites.length ? 'No sites match this filter.' : 'No sites yet.')); return; }
            rows.forEach(function (s, i) { list.appendChild(item(s, i)); });
        }
        var search = el('input', { type: 'search', placeholder: 'Search name, address or owner email' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); draw(); });
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'All sites'),
                cnt('pending') ? btn('Approve all waiting (' + cnt('pending') + ')', 'b-ok', function () { if (!confirm('Approve all ' + cnt('pending') + ' waiting sites?')) return; sites.filter(function (x) { return x.status === 'pending'; }).reduce(function (p, x) { return p.then(function () { return api('/api/admin', 'POST', { action: 'set_status', site_id: x.id, status: 'active' }); }); }, Promise.resolve()).then(function () { load(); }); }) : null,
                btn('Download list', 'b-ghost', function () { saveFile('sites.csv', toCsv(['name', 'address', 'owner', 'plan', 'status', 'your_share_percent', 'created'], sites.map(function (s) { return [s.name, s.domain, s.owner_email, s.plan, s.status, s.platform_share, s.created_at]; }))); })]),
            h('div', 'adm-row', null, [search, select([['new', 'Newest first'], ['attention', 'Needs attention first'], ['name', 'Name A–Z'], ['share', 'Highest share']], 'new', function (v) { sortBy = v; draw(); }), viewSwitch('cards', function (v) { mode = v; draw(); })]),
            chips([['all', 'All', sites.length], ['active', 'Active', cnt('active')], ['pending', 'Waiting', cnt('pending')], ['suspended', 'Paused', cnt('suspended')]], 'all', function (v) { st = v; draw(); }), list, tab]));
        draw();
    }

    // ---------- Accounts ----------
    function buildAccounts(box, owners, sites) {
        var role = 'all', q = '';
        var roles = {}; owners.forEach(function (o) { roles[o.role] = (roles[o.role] || 0) + 1; });
        var off = owners.filter(function (o) { return o.disabled; }).length;
        box.appendChild(statRow([stat(owners.length, 'Accounts', '#8b7bff'), stat(owners.length - off, 'Active', '#22d39a'), stat(off, 'Switched off', '#ff5d73'), stat(roles.admin || 0, 'Admins', '#f5c451'), stat(owners.filter(function (o) { var d = new Date(o.created_at), n = new Date(); return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth(); }).length, 'Joined this month', '#38bdf8')]));
        var months = [], nowD = new Date();
        for (var mi = 5; mi >= 0; mi--) { var md = new Date(nowD.getFullYear(), nowD.getMonth() - mi, 1); months.push({ y: md.getFullYear(), m: md.getMonth(), n: md.toLocaleDateString(undefined, { month: 'short' }), v: 0 }); }
        owners.forEach(function (o) { var d = new Date(o.created_at); months.forEach(function (x) { if (x.y === d.getFullYear() && x.m === d.getMonth()) x.v++; }); });
        var wid = function (t, sub, b) { return h('div', 'card adm-widget', null, [h('h2', null, t), h('p', 'sub', sub), b]); };
        box.appendChild(h('div', 'adm-grid2', null, [wid('By role', 'Who has which kind of access.', barRows(Object.keys(roles).sort().map(function (r) { return { n: r, v: roles[r], c: 'g' }; }))),
            wid('Joined per month', 'New accounts in the last 6 months.', barRows(months.map(function (x) { return { n: x.n, v: x.v, c: 'g' }; })))]));
        var mode = 'cards', list = h('div', 'adm-list'), tab = dataTable([
            { h: 'Name', get: function (o) { return o.name || ''; }, sort: function (o) { return o.name || ''; } },
            { h: 'Email', get: function (o) { return o.email; }, sort: function (o) { return o.email; } },
            { h: 'Role', get: function (o) { return h('span', 'pill plan', o.role); }, sort: function (o) { return o.role; } },
            { h: 'Status', get: function (o) { return h('span', 'pill ' + (o.disabled ? 'disabled' : 'active'), o.disabled ? 'disabled' : 'active'); }, sort: function (o) { return o.disabled ? 1 : 0; } },
            { h: 'Sites', num: 1, get: function (o) { return sites.filter(function (s) { return s.owner_email === o.email; }).length; }, sort: function (o) { return sites.filter(function (s) { return s.owner_email === o.email; }).length; } },
            { h: 'Joined', get: function (o) { return o.created_at ? dateOnly(Math.floor(new Date(o.created_at).getTime() / 1000)) : ''; }, sort: function (o) { return o.created_at || ''; } }], 15);
        tab.style.display = 'none';
        function draw() {
            empty(list);
            list.style.display = mode === 'cards' ? '' : 'none'; tab.style.display = mode === 'cards' ? 'none' : '';
            var rows = owners.filter(function (o) { return (role === 'all' || o.role === role) && (!q || ((o.name || '') + ' ' + o.email).toLowerCase().indexOf(q) !== -1); });
            tab.set(rows);
            if (!rows.length) { list.appendChild(h('p', 'muted', 'No accounts match.')); return; }
            rows.forEach(function (o, i) {
                var acts = h('div', 'adm-actions'), mine = sites.filter(function (s) { return s.owner_email === o.email; }).length;
                acts.appendChild(btn('Copy email', 'b-ghost', function () { copyText(o.email); }));
                if (o.role === 'operator') {
                    acts.appendChild(btn(o.disabled ? '▶ Enable' : '⏸ Disable', o.disabled ? 'b-ok' : 'b-warn', function () { act({ action: 'disable_owner', owner_id: o.id, disabled: !o.disabled }); }));
                    acts.appendChild(btn('🗑 Delete', 'b-bad', function () { if (confirm('Permanently delete the account ' + o.email + ' AND its site? This cannot be undone.')) act({ action: 'delete_owner', owner_id: o.id }); }));
                }
                var created = o.created_at ? Math.floor(new Date(o.created_at).getTime() / 1000) : 0;
                list.appendChild(h('div', 'adm-item', null, [avatar(o.name || o.email, i + 2), h('div', 'adm-main', null, [
                    h('div', 'adm-name', null, [h('span', null, o.name || o.email), h('span', 'pill plan', o.role), h('span', 'pill ' + (o.disabled ? 'disabled' : 'active'), o.disabled ? 'disabled' : 'active'), mine ? h('span', 'pill share', mine + (mine === 1 ? ' site' : ' sites')) : null]),
                    h('div', 'adm-meta', o.email + (created ? ' · joined ' + dateOnly(created) : ''))]), acts]));
            });
        }
        var search = el('input', { type: 'search', placeholder: 'Search name or email' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); draw(); });
        var ropts = [['all', 'All', owners.length]].concat(Object.keys(roles).sort().map(function (r) { return [r, r.charAt(0).toUpperCase() + r.slice(1), roles[r]]; }));
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'Everyone who can sign in'),
                btn('Download list', 'b-ghost', function () { saveFile('accounts.csv', toCsv(['name', 'email', 'role', 'status', 'joined'], owners.map(function (o) { return [o.name, o.email, o.role, o.disabled ? 'disabled' : 'active', o.created_at]; }))); })]),
            h('div', 'adm-row', null, [search, viewSwitch('cards', function (v) { mode = v; draw(); })]), chips(ropts, 'all', function (v) { role = v; draw(); }), list, tab]));
        draw();
    }

    // ---------- Security ----------
    var installEvt = null; window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; });
    var idleTimer = null;
    function armIdle() {
        if (idleTimer) clearTimeout(idleTimer); idleTimer = null;
        var m = parseInt(pref('idle') || '0', 10); if (!m) return;
        idleTimer = setTimeout(function () { setKey(''); api('/api/auth?action=logout', 'POST').then(login); }, m * 60000);
    }
    function buildSecurity(box, owners, sites) {
        var checks = h('div', 'adm-attn'), score = h('span', 'pill plan', '…');
        var admins = owners.filter(function (o) { return o.role === 'admin'; }), off = owners.filter(function (o) { return o.disabled; });
        var rows = [];
        function add(ok, text, note) { rows.push([ok, text, note]); draw(); }
        function draw() {
            empty(checks); var good = rows.filter(function (r) { return r[0]; }).length; score.textContent = good + ' of ' + rows.length + ' checks passed';
            rows.forEach(function (r) { checks.appendChild(h('div', 'adm-attn-row ' + (r[0] ? 'ok' : 'warn'), null, [h('span', null, r[0] ? '✓' : '⚠'), h('span', null, r[1] + (r[2] ? ' — ' + r[2] : ''))])); });
        }
        add(admins.length <= 3, admins.length + (admins.length === 1 ? ' admin account' : ' admin accounts'), admins.length <= 3 ? '' : 'keep this list short');
        add(!off.length, off.length ? off.length + ' switched-off account(s)' : 'No switched-off accounts', off.length ? 'delete them if no longer needed' : '');
        add(!getKey(), getKey() ? 'The signals secret is entered in this tab' : 'The signals secret is not stored in this tab', getKey() ? 'forget it below when you finish' : '');
        api('/api/admin?resource=twofa').then(function (r) { add(!!(r && r.enabled), r && r.enabled ? 'Two-step login is on' : 'Two-step login is off', r && r.enabled ? '' : 'turn it on below'); });
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'Security check'), score]), h('p', 'sub', 'A quick health check of who can get into this panel.'), checks]));

        var idle = select([['0', 'Never'], ['5', 'After 5 minutes'], ['15', 'After 15 minutes'], ['30', 'After 30 minutes'], ['60', 'After 1 hour']], pref('idle') || '0', function (v) { pref('idle', v); armIdle(); });
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Sign out when idle'), h('p', 'sub', 'Signs you out and forgets the signals secret when nobody touches this page for a while.'), h('div', 'adm-row', null, [idle])]));

        box.appendChild(h('div', 'card', null, [h('h2', null, 'Who can open this panel'), h('p', 'sub', 'Admin accounts.'),
            admins.length ? h('div', 'adm-list', null, admins.map(function (o, i) { return h('div', 'adm-item', null, [avatar(o.name || o.email, i), h('div', 'adm-main', null, [h('div', 'adm-name', null, [h('span', null, o.name || o.email), h('span', 'pill ' + (o.disabled ? 'disabled' : 'active'), o.disabled ? 'off' : 'active')]), h('div', 'adm-meta', o.email + ' · joined ' + dateOnly(o.created_at ? Math.floor(new Date(o.created_at).getTime() / 1000) : 0))])]); })) : h('p', 'muted', 'No admin accounts found.')]));

        var holder = h('div', null, null, [h('p', 'muted', 'Loading…')]), tbl = dataTable([
            { h: 'When', get: function (r) { return when(r.t); }, sort: function (r) { return r.t; } },
            { h: 'Account', get: function (r) { return r.target; }, sort: function (r) { return r.target; } },
            { h: 'What', get: function (r) { return h('span', 'pill ' + (/ok/.test(r.action) ? 'active' : 'pending'), niceAction(r.action)); }, sort: function (r) { return r.action; } }], 10);
        var statBox = h('div');
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Sign-in history'), h('p', 'sub', 'The latest sign-ins to this panel.'), statBox, holder, tbl]));
        api('/api/admin?resource=audit').then(function (r) {
            empty(holder);
            var rows2 = (r.audit || []).filter(function (x) { return /login|logout|twofa/.test(x.action); }).map(function (x) { return { t: Math.floor(new Date(x.created_at).getTime() / 1000), target: String(x.target), action: x.action }; });
            var wk = rows2.filter(function (x) { return x.t > Date.now() / 1000 - 7 * 86400; });
            statBox.appendChild(statRow([stat(wk.filter(function (x) { return /ok/.test(x.action); }).length, 'Sign-ins in 7 days', '#22d39a'), stat(wk.filter(function (x) { return !/ok|logout|twofa/.test(x.action); }).length, 'Other login events', '#ffb020'), stat(rows2.length ? ago(rows2[0].t) : '-', 'Latest sign-in', '#38bdf8')]));
            tbl.set(rows2);
        }).catch(function () { empty(holder); });

        box.appendChild(h('div', 'card', null, [h('h2', null, 'This browser'), h('p', 'sub', 'The signals secret lives only in this browser tab.'), h('div', 'adm-row', null, [
            btn('Forget signals secret', 'b-ghost', function () { setKey(''); alert('Forgotten.'); showSection(sectionFromHash()); }),
            btn('Sign out now', 'b-bad', function () { setKey(''); api('/api/auth?action=logout', 'POST').then(login); })])]));
    }

    // ---------- Settings: look, status ----------
    function applyLook() {
        var z = pref('size') || 'normal'; document.body.style.fontSize = z === 'small' ? '11.5px' : z === 'large' ? '14px' : '12.5px';
    }
    function buildStatus(box, sites, owners) {
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Look and feel'), h('p', 'sub', 'Saved in this browser only.'), h('div', 'adm-row', null, [
            h('span', 'muted', 'Text size'), select([['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']], pref('size') || 'normal', function (v) { pref('size', v); applyLook(); }),
            h('span', 'muted', 'Open the panel on'), select(SECTIONS.map(function (x) { return [x[0], x[2]]; }), pref('home') || 'dashboard', function (v) { pref('home', v); })])]));
        var out = h('div', 'adm-attn');
        function run() {
            empty(out); var t0 = Date.now();
            function row(ok, t) { out.appendChild(h('div', 'adm-attn-row ' + (ok ? 'ok' : 'warn'), null, [h('span', null, ok ? '✓' : '⚠'), h('span', null, t)])); }
            api('/api/admin?resource=flags').then(function (r) { row(r.__status === 200, 'Admin service answers in ' + (Date.now() - t0) + ' ms'); });
            getTrades(true).then(function (t) { row(true, t.length + ' signals stored' + (t.length ? '; the latest was ' + ago(Number(t[0].entry_time)) : '')); }).catch(function () { row(false, 'Signal results could not be read'); });
            if (getKey()) {
                keyApi('/api/signal-admin', 'GET').then(function (d) { var m = d.markets || []; row(m.length > 0, m.length ? m.filter(function (x) { return x.enabled; }).length + ' of ' + m.length + ' markets watched' : 'No markets returned' + (d.derivError ? ': ' + d.derivError : '')); }).catch(function (e) { row(false, 'Signals: ' + e.message); });
                keyApi('/api/client-signals', 'POST', { action: 'list' }).then(function (r) { row(true, (r.codes || []).length + ' client codes stored'); }).catch(function (e) { row(false, 'Client codes: ' + e.message); });
            } else row(false, 'Signals secret not entered, so markets and client codes were not checked');
        }
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'System status'), btn('Run checks again', 'b-ghost', run)]), h('p', 'sub', 'Checks that everything this panel depends on is answering.'), out]));
        box.appendChild(h('div', 'card', null, [h('h2', null, 'About this panel'), h('p', 'sub', 'For when you need to tell someone what you are looking at.'), statRow([stat(sites.length, 'Sites', '#f5c451'), stat(owners.length, 'Accounts', '#8b7bff'), stat(Intl.DateTimeFormat().resolvedOptions().timeZone || '-', 'Time zone', '#38bdf8'), stat(location.host, 'Address', '#22d39a')])]));
        var inst = h('p', 'muted', '');
        function drawInst() { empty(inst); if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) inst.textContent = 'This panel is already installed on this device.'; else if (installEvt) inst.appendChild(btn('Install this app', 'b-ok', function () { installEvt.prompt(); installEvt = null; drawInst(); })); else inst.textContent = 'Open your browser menu and choose "Add to Home screen" (phone) or "Install" (computer).'; }
        drawInst();
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Install the app'), h('p', 'sub', 'Put the panel on your phone or computer like an app.'), inst]));
        run();
    }

    // ---------- chart for hours and weekdays ----------
    function colChart(items) {
        var mx = Math.max(1, Math.max.apply(null, items.map(function (x) { return x.won + x.lost; })));
        return h('div', 'adm-bars', null, items.map(function (x, i) {
            var n = x.won + x.lost, r = n ? Math.round(x.won * 100 / n) : null;
            return el('div', { class: 'adm-bar', title: x.label + ': ' + n + ' finished, ' + (r == null ? 'no data' : r + '% won') }, [h('div', 'adm-bar-col', null, [x.lost ? el('i', { class: 'l', style: 'height:' + (x.lost * 100 / mx) + '%' }) : null, x.won ? el('i', { class: 'w', style: 'height:' + (x.won * 100 / mx) + '%' }) : null]), h('span', null, items.length > 12 && i % 3 ? '' : x.label)]);
        }));
    }

    // ================= more pages =================
    var resCache = {};
    function getRes(name) {
        var c = resCache[name]; if (c && Date.now() - c.t < 30000) return c.p;
        var p = api('/api/admin?resource=' + name).then(function (r) { return r; }); resCache[name] = { t: Date.now(), p: p }; return p;
    }
    function widget(t, sub, b) { return h('div', 'card adm-widget', null, [h('h2', null, t), sub ? h('p', 'sub', sub) : null, b]); }
    function tsOf(v) { return v ? Math.floor(new Date(v).getTime() / 1000) : 0; }
    function emptyCard(title, text) { return h('div', 'card', null, [h('h2', null, title), h('p', 'muted', text)]); }

    // ---------- Requests ----------
    function buildRequests(box, sites) {
        var pend = sites.filter(function (s) { return s.status === 'pending'; }), dom = sites.filter(function (s) { return s.custom_domain_requested; });
        box.appendChild(statRow([stat(pend.length, 'Sites waiting for approval', '#ffb020'), stat(dom.length, 'Own-address requests', '#8b7bff'), stat(sites.filter(function (s) { return s.status === 'active'; }).length, 'Active sites', '#22d39a')]));
        if (!pend.length && !dom.length) { box.appendChild(h('div', 'card', null, [h('h2', null, 'All clear'), h('p', 'muted', 'Nothing is waiting for you. New sites and address requests will show here.')])); return; }
        function line(s, i, kind) {
            var acts = h('div', 'adm-actions');
            if (kind === 'site') { acts.appendChild(btn('✓ Approve', 'b-ok', function () { act({ action: 'set_status', site_id: s.id, status: 'active' }); })); acts.appendChild(btn('⏸ Keep paused', 'b-warn', function () { act({ action: 'set_status', site_id: s.id, status: 'suspended' }); })); }
            else acts.appendChild(btn('🌐 Approve ' + s.custom_domain_requested, 'b-gold', function () { if (confirm('Add ' + s.custom_domain_requested + ' to Vercel and your Deriv redirect list first. Switch the site now?')) act({ action: 'approve_custom', site_id: s.id }); }));
            return h('div', 'adm-item', null, [avatar(s.name, i), h('div', 'adm-main', null, [h('div', 'adm-name', null, [h('span', null, s.name), h('span', 'pill plan', s.plan)]),
                h('div', 'adm-meta', (kind === 'site' ? s.domain : s.domain + ' → ' + s.custom_domain_requested) + (s.owner_email ? ' · ' + s.owner_email : '') + ' · asked ' + ago(tsOf(s.created_at)))]), acts]);
        }
        if (pend.length) box.appendChild(h('div', 'card', null, [h('h2', null, 'New sites'), h('p', 'sub', 'Approve a site to let it go live.'), h('div', 'adm-list', null, pend.map(function (s, i) { return line(s, i, 'site'); }))]));
        if (dom.length) box.appendChild(h('div', 'card', null, [h('h2', null, 'Own web address'), h('p', 'sub', 'Sites asking to move to their own domain.'), h('div', 'adm-list', null, dom.map(function (s, i) { return line(s, i, 'domain'); }))]));
    }

    // ---------- Frozen ----------
    function buildFrozen(box, sites, owners) {
        var fs = sites.filter(function (s) { return s.status === 'suspended'; }), fo = owners.filter(function (o) { return o.disabled; });
        box.appendChild(statRow([stat(fs.length, 'Paused sites', '#38bdf8'), stat(fo.length, 'Switched-off accounts', '#ff7a90')]));
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Paused sites'), h('p', 'sub', 'These sites are not live. Unfreeze to bring one back.'),
            fs.length ? h('div', 'adm-list', null, fs.map(function (s, i) { return h('div', 'adm-item', null, [avatar(s.name, i), h('div', 'adm-main', null, [h('div', 'adm-name', null, [h('span', null, s.name), h('span', 'pill suspended', 'paused')]), h('div', 'adm-meta', s.domain + (s.owner_email ? ' · ' + s.owner_email : ''))]),
                h('div', 'adm-actions', null, [btn('Unfreeze', 'b-ok', function () { act({ action: 'set_status', site_id: s.id, status: 'active' }); }), btn('🗑 Delete', 'b-bad', function () { if (confirm('Permanently delete "' + s.name + '"?')) act({ action: 'delete_site', site_id: s.id }); })])]); })) : h('p', 'muted', 'No paused sites.')]));
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Switched-off accounts'), h('p', 'sub', 'These people cannot sign in.'),
            fo.length ? h('div', 'adm-list', null, fo.map(function (o, i) { return h('div', 'adm-item', null, [avatar(o.name || o.email, i), h('div', 'adm-main', null, [h('div', 'adm-name', null, [h('span', null, o.name || o.email), h('span', 'pill disabled', 'off')]), h('div', 'adm-meta', o.email)]),
                h('div', 'adm-actions', null, [btn('▶ Switch on', 'b-ok', function () { act({ action: 'disable_owner', owner_id: o.id, disabled: false }); }), btn('🗑 Delete', 'b-bad', function () { if (confirm('Permanently delete ' + o.email + ' and their site?')) act({ action: 'delete_owner', owner_id: o.id }); })])]); })) : h('p', 'muted', 'No switched-off accounts.')]));
    }

    // ---------- Site look (branding + contacts) ----------
    var LOOK_FIELDS = [['name', 'Site name'], ['primary_color', 'Main colour, e.g. #1e90ff'], ['font', 'Font'], ['logo_url', 'Logo address (https://…)'], ['whatsapp', 'WhatsApp number, digits only'], ['phone', 'Phone'], ['support_email', 'Support email'], ['telegram', 'Telegram username']];
    function buildLook(box, sites) {
        var q = '', only = false;
        var done = function (s) { return ['primary_color', 'font', 'logo_url', 'whatsapp', 'phone', 'support_email', 'telegram', 'about'].filter(function (k) { return s[k]; }).length; };
        box.appendChild(statRow([stat(sites.length, 'Sites', '#f5c451'), stat(sites.filter(function (s) { return done(s) === 8; }).length, 'Fully filled in', '#22d39a'), stat(sites.filter(function (s) { return !s.logo_url; }).length, 'Without a logo', '#ffb020'),
            stat(sites.filter(function (s) { return !(s.whatsapp || s.phone || s.support_email || s.telegram); }).length, 'Without any contact', '#ff7a90')]));
        var list = h('div', 'adm-list');
        function draw() {
            empty(list);
            var rows = sites.filter(function (s) { return (!only || done(s) < 8) && (!q || ((s.name || '') + ' ' + (s.domain || '')).toLowerCase().indexOf(q) !== -1); });
            if (!rows.length) { list.appendChild(h('p', 'muted', 'No sites match.')); return; }
            rows.forEach(function (s, i) {
                var pc = /^#[0-9a-f]{3,8}$/i.test(s.primary_color || '') ? s.primary_color : null, n = done(s);
                var logo = /^https:\/\//i.test(s.logo_url || '') ? el('img', { class: 'adm-logo', src: s.logo_url, alt: '', referrerpolicy: 'no-referrer' }) : avatar(s.name, i);
                var contacts = [s.whatsapp ? 'WhatsApp ' + s.whatsapp : '', s.phone ? 'Phone ' + s.phone : '', s.support_email || '', s.telegram ? 'Telegram @' + s.telegram : ''].filter(Boolean);
                var form = h('div', 'adm-editgrid'); form.style.display = 'none';
                var inputs = {}; var fmsg = h('p', 'adm-msg');
                LOOK_FIELDS.forEach(function (f) { var inp = el('input', { type: 'text', placeholder: f[1] }); inp.value = s[f[0]] || ''; inputs[f[0]] = inp; form.appendChild(h('label', 'adm-fld', null, [h('span', 'muted', f[1]), inp])); });
                var DES = [['auto', 'Automatic (made from the site)'], ['atelier', 'Atelier: serif, calm, outlined'], ['terminal', 'Terminal: mono, sharp, grid'], ['aurora', 'Aurora: glass, glowing, rounded'], ['bold', 'Bold: heavy, hard shadows'], ['soft', 'Soft: pastel, airy, raised'], ['midnight', 'Midnight: dark, minimal, glow'], ['editorial', 'Editorial: magazine, hairlines'], ['sport', 'Sport: condensed, energetic']];
                var cur = s.design || 'auto', dsel = el('select', {}, DES.map(function (o) { var op = el('option', { value: o[0], text: o[1] }); return op; }));
                if (!DES.some(function (o) { return o[0] === cur; })) dsel.appendChild(el('option', { value: cur, text: 'Shuffled (' + cur + ')' }));
                dsel.value = cur; inputs.design = dsel;
                var shuffle = btn('🎲 Shuffle design', 'b-info', function () {
                    var seed = Math.random().toString(36).slice(2, 8), v = 'auto:' + seed;
                    dsel.appendChild(el('option', { value: v, text: 'Shuffled (' + seed + ')' })); dsel.value = v; });
                form.appendChild(h('label', 'adm-fld adm-fld-wide', null, [h('span', 'muted', 'Design of this site: layout feel, cards, tabs, header, background and heading font'), h('div', 'adm-row', null, [dsel, shuffle])]));
                var about = el('input', { type: 'text', placeholder: 'About the site' }); about.value = s.about || ''; inputs.about = about; form.appendChild(h('label', 'adm-fld adm-fld-wide', null, [h('span', 'muted', 'About the site'), about]));
                form.appendChild(h('div', 'adm-row adm-fld-wide', null, [btn('Save details', 'b-ok', function () {
                    var body = { action: 'update_site', site_id: s.id }; Object.keys(inputs).forEach(function (k) { var v = inputs[k].value.trim(); if (v && v !== (s[k] || (k === 'design' ? 'auto' : ''))) body[k] = v; });
                    if (Object.keys(body).length === 2) { fmsg.textContent = 'Nothing changed.'; return; }
                    api('/api/admin', 'POST', body).then(function (r) { if (r.error) { fmsg.textContent = r.error + (r.fields ? ' ' + Object.keys(r.fields).map(function (k) { return k + ': ' + r.fields[k]; }).join(' · ') : ''); fmsg.className = 'adm-msg bad'; } else { resCache = {}; load(); } }); }), btn('Close', 'b-ghost', function () { form.style.display = 'none'; }), fmsg]));
                list.appendChild(h('div', 'adm-item adm-look', null, [logo, h('div', 'adm-main', null, [
                    h('div', 'adm-name', null, [h('span', null, s.name), pc ? el('span', { class: 'adm-swatch', style: 'background:' + pc, title: pc }) : h('span', 'pill pending', 'no colour'), s.font ? h('span', 'pill plan', s.font) : null, h('span', 'pill share', 'design: ' + (s.design || 'auto')), h('span', 'pill ' + (n === 8 ? 'active' : 'pending'), n + ' of 8 filled')]),
                    h('div', 'adm-meta', s.domain), h('div', 'adm-meta', contacts.length ? contacts.join(' · ') : 'No contact details yet'), h('div', 'adm-meter', null, [el('i', { style: 'width:' + (n * 12.5) + '%' })])]),
                    h('div', 'adm-actions', null, [btn('✎ Edit details', 'b-info', function () { form.style.display = form.style.display === 'none' ? '' : 'none'; })]), form]));
            });
        }
        var search = el('input', { type: 'search', placeholder: 'Search sites' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); draw(); });
        box.appendChild(h('div', 'card', null, [h('h2', null, 'How each site looks to its visitors'), h('p', 'sub', 'Logo, colour, font and contact details. Press Edit details to change a site.'), h('div', 'adm-row', null, [search, chips([['all', 'All sites'], ['gaps', 'Only with gaps']], 'all', function (v) { only = v === 'gaps'; draw(); })]), list]));
        draw();
    }

    // ---------- Rates ----------
    function buildRates(box, sites) {
        var cur = dataTable([
            { h: 'Site', get: function (s) { return s.name; }, sort: function (s) { return s.name; } },
            { h: 'Plan', get: function (s) { return h('span', 'pill plan', s.plan); }, sort: function (s) { return s.plan; } },
            { h: 'You keep', num: 1, get: function (s) { return s.platform_share + '%'; }, sort: function (s) { return Number(s.platform_share); } },
            { h: 'Deal', get: function (s) { return s.commission_rate_override != null ? h('span', 'pill pending', 'special rate') : 'plan default'; }, sort: function (s) { return s.commission_rate_override != null ? 1 : 0; } },
            { h: 'Change', get: function (s) { return btn('％ Set rate', 'b-info', function () { var v = prompt('Platform share % for ' + s.name + ' (blank = plan default)', String(s.platform_share)); if (v === null) return; act({ action: 'set_rate', site_id: s.id, platform_share: v.trim() === '' ? null : Number(v) }); }); } }], 12);
        cur.set(sites);
        var shares = sites.map(function (s) { return Number(s.platform_share) || 0; });
        box.appendChild(statRow([stat(shares.length ? Math.round(shares.reduce(function (a, b) { return a + b; }, 0) / shares.length) + '%' : '-', 'Average you keep', '#f5c451'), stat(shares.length ? Math.max.apply(null, shares) + '%' : '-', 'Highest', '#22d39a'), stat(shares.length ? Math.min.apply(null, shares) + '%' : '-', 'Lowest', '#ff9f43'), stat(sites.filter(function (s) { return s.commission_rate_override != null; }).length, 'Special deals', '#8b7bff')]));
        box.appendChild(h('div', 'card', null, [h('h2', null, 'What you keep from each site'), h('p', 'sub', 'The percent you keep. A special rate beats the plan default.'), cur]));
        var hist = dataTable([
            { h: 'From', get: function (r) { return when(tsOf(r.effective_from)); }, sort: function (r) { return tsOf(r.effective_from); } },
            { h: 'Site', get: function (r) { return r.site_name || '#' + r.site_id; }, sort: function (r) { return r.site_name || ''; } },
            { h: 'Plan', get: function (r) { return r.plan; }, sort: function (r) { return r.plan; } },
            { h: 'You keep', num: 1, get: function (r) { return Number(r.platform_share) + '%'; }, sort: function (r) { return Number(r.platform_share); } }], 12);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Rate history'), h('p', 'sub', 'Every time a rate changed, newest first.'), hist]));
        getRes('rates').then(function (r) { hist.set((r.rates || []).slice().sort(function (a, b) { return tsOf(b.effective_from) - tsOf(a.effective_from); })); });
    }

    // ---------- Site activity ----------
    function buildSiteActivity(box) {
        var holder = h('div'), kindBox = h('span'), q = '', kind = '', all = [];
        var tiles = h('div'), grid = h('div');
        var tbl = dataTable([
            { h: 'When', get: function (r) { return when(r.t); }, sort: function (r) { return r.t; } },
            { h: 'Site', get: function (r) { return r.site; }, sort: function (r) { return r.site; } },
            { h: 'What happened', get: function (r) { return niceAction(r.event); }, sort: function (r) { return r.event; } },
            { h: 'Details', get: function (r) { return r.detail; } }], 15);
        function apply() { tbl.set(all.filter(function (r) { return (!kind || r.event === kind) && (!q || (r.site + ' ' + r.event + ' ' + r.detail).toLowerCase().indexOf(q) !== -1); })); }
        var search = el('input', { type: 'search', placeholder: 'Search the site activity' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); apply(); });
        box.appendChild(tiles); box.appendChild(grid);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Everything that happened on the sites'), h('p', 'sub', 'Sites created, details changed, status changes, address approvals.'), h('div', 'adm-row', null, [search, kindBox]), holder, tbl]));
        getRes('site_events').then(function (r) {
            all = (r.events || []).map(function (x) { var d = x.detail; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) {} } return { t: tsOf(x.created_at), site: x.site_name || ('#' + x.site_id), event: x.event, detail: d && typeof d === 'object' ? Object.keys(d).map(function (k) { return k + ': ' + d[k]; }).join(', ') : String(d || '') }; });
            var wk = all.filter(function (x) { return x.t > Date.now() / 1000 - 7 * 86400; }), sitesN = {}; all.forEach(function (x) { sitesN[x.site] = 1; });
            var kinds = {}; all.forEach(function (x) { kinds[x.event] = (kinds[x.event] || 0) + 1; });
            empty(tiles); tiles.className = 'adm-stats'; [[all.length, 'Events recorded', '#f5c451'], [wk.length, 'In the last 7 days', '#22d39a'], [Object.keys(sitesN).length, 'Sites involved', '#38bdf8'], [Object.keys(kinds).length, 'Kinds of event', '#8b7bff']].forEach(function (t) { tiles.appendChild(stat(t[0], t[1], t[2])); }); fit(tiles);
            var days = []; var d0 = new Date(); d0.setHours(0, 0, 0, 0); for (var i = 13; i >= 0; i--) { var d = new Date(d0); d.setDate(d.getDate() - i); days.push({ label: String(d.getDate()), t0: d.getTime() / 1000, won: 0, lost: 0 }); }
            all.forEach(function (x) { for (var i = days.length - 1; i >= 0; i--) if (x.t >= days[i].t0) { days[i].won++; break; } });
            grid.className = 'adm-grid2'; grid.style.gridTemplateColumns = 'repeat(2,minmax(0,1fr))';
            grid.appendChild(widget('By kind of event', 'How often each thing happened.', barRows(Object.keys(kinds).sort(function (a, b) { return kinds[b] - kinds[a]; }).slice(0, 8).map(function (k) { return { n: niceAction(k), v: kinds[k], c: 'g' }; }))));
            grid.appendChild(widget('Events per day', 'Last 14 days.', colChart(days)));
            kindBox.appendChild(select([['', 'Every kind of event']].concat(Object.keys(kinds).sort().map(function (k) { return [k, niceAction(k)]; })), '', function (v) { kind = v; apply(); }));
            if (!all.length) holder.appendChild(h('p', 'muted', 'Nothing has happened on the sites yet.'));
            apply();
        }).catch(function () { holder.appendChild(h('p', 'err', 'Could not load site activity.')); });
    }

    // ---------- Free bots ----------
    function buildBots(box) {
        var all = [], q = '', market = '';
        var tiles = h('div'), grid = h('div'), mSel = h('span');
        var tbl = dataTable([
            { h: 'Bot', get: function (b) { return b.name; }, sort: function (b) { return b.name; } },
            { h: 'Market', get: function (b) { return b.market; }, sort: function (b) { return b.market; } },
            { h: 'Risk', get: function (b) { return h('span', 'pill ' + (/low/i.test(b.risk_level) ? 'active' : /high/i.test(b.risk_level) ? 'disabled' : 'pending'), b.risk_level); }, sort: function (b) { return b.risk_level; } },
            { h: 'Trade type', get: function (b) { return b.contract_type || ''; }, sort: function (b) { return b.contract_type || ''; } },
            { h: 'Added', get: function (b) { return dateOnly(tsOf(b.created_at)); }, sort: function (b) { return tsOf(b.created_at); } },
            { h: '', get: function (b) { return btn('🗑 Delete', 'b-bad', function () { if (confirm('Delete the bot "' + b.name + '"?')) api('/api/admin', 'POST', { action: 'delete_bot', bot_id: b.id }).then(function (r) { if (r.error) alert(r.error); resCache = {}; load(); }); }); } }], 12);
        function apply() { tbl.set(all.filter(function (b) { return (!market || b.market === market) && (!q || (b.name + ' ' + b.description + ' ' + b.market).toLowerCase().indexOf(q) !== -1); })); }
        var search = el('input', { type: 'search', placeholder: 'Search bots' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); apply(); });
        box.appendChild(tiles); box.appendChild(grid);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Free bots on the site'), h('p', 'sub', 'The bots visitors can load from the Freebots tab.'), h('div', 'adm-row', null, [search, mSel]), tbl]));
        getRes('free_bots').then(function (r) {
            all = r.bots || []; var m = {}, k = {}; all.forEach(function (b) { m[b.market] = (m[b.market] || 0) + 1; k[b.risk_level] = (k[b.risk_level] || 0) + 1; });
            tiles.className = 'adm-stats'; [[all.length, 'Bots', '#f5c451'], [Object.keys(m).length, 'Markets covered', '#38bdf8'], [all.filter(function (b) { return /low/i.test(b.risk_level); }).length, 'Low risk', '#22d39a'], [all.filter(function (b) { return /high/i.test(b.risk_level); }).length, 'High risk', '#ff5d73']].forEach(function (t) { tiles.appendChild(stat(t[0], t[1], t[2])); }); fit(tiles);
            grid.className = 'adm-grid2'; grid.style.gridTemplateColumns = 'repeat(2,minmax(0,1fr))';
            grid.appendChild(widget('By market', 'Bots per market.', barRows(Object.keys(m).sort(function (a, b) { return m[b] - m[a]; }).slice(0, 8).map(function (x) { return { n: x, v: m[x], c: 'g' }; }))));
            grid.appendChild(widget('By risk', 'Bots per risk level.', barRows(Object.keys(k).map(function (x) { return { n: x, v: k[x], c: /high/i.test(x) ? 'r' : /low/i.test(x) ? 'g' : 'a' }; }))));
            mSel.appendChild(select([['', 'All markets']].concat(Object.keys(m).sort().map(function (x) { return [x, x]; })), '', function (v) { market = v; apply(); }));
            apply();
        }).catch(function () {});
    }

    // ---------- AI usage ----------
    function buildUsage(box) {
        var tiles = h('div'), chart = h('div', null, null, [h('p', 'muted', 'Loading…')]);
        box.appendChild(tiles); box.appendChild(h('div', 'card', null, [h('h2', null, 'Forex Trader AI use per day'), h('p', 'sub', 'How many questions visitors asked each day (last 30 days).'), chart]));
        getRes('usage').then(function (r) {
            var u = (r.usage || []).map(function (x) { return { v: x.v, t: tsOf(x.t) }; }), now = Date.now() / 1000, d0 = new Date(); d0.setHours(0, 0, 0, 0);
            var days = []; for (var i = 29; i >= 0; i--) { var d = new Date(d0); d.setDate(d.getDate() - i); days.push({ label: String(d.getDate()), t0: d.getTime() / 1000, won: 0, lost: 0 }); }
            u.forEach(function (x) { for (var i = days.length - 1; i >= 0; i--) if (x.t >= days[i].t0) { days[i].won++; break; } });
            var uniq = function (days_) { var s = {}; u.filter(function (x) { return x.t > now - days_ * 86400; }).forEach(function (x) { s[x.v] = 1; }); return Object.keys(s).length; };
            var cnt = function (days_) { return u.filter(function (x) { return x.t > now - days_ * 86400; }).length; };
            tiles.className = 'adm-stats'; [[days[days.length - 1].won, 'Today', '#f5c451'], [cnt(7), 'Last 7 days', '#22d39a'], [cnt(30), 'Last 30 days', '#38bdf8'], [uniq(7), 'Different visitors (7 days)', '#8b7bff'], [uniq(30), 'Different visitors (30 days)', '#ff9f43']].forEach(function (t) { tiles.appendChild(stat(t[0], t[1], t[2])); }); fit(tiles);
            empty(chart); chart.appendChild(u.length ? colChart(days) : h('p', 'muted', 'No use recorded yet.'));
        }).catch(function () { empty(chart); chart.appendChild(h('p', 'err', 'Could not load usage.')); });
    }

    // ---------- Dustbin: what has been deleted for good ----------
    function buildDustbin(box) {
        var tbl = dataTable([
            { h: 'Deleted', get: function (r) { return when(r.t); }, sort: function (r) { return r.t; } },
            { h: 'Kind', get: function (r) { return h('span', 'pill plan', r.kind); }, sort: function (r) { return r.kind; } },
            { h: 'Name', get: function (r) { return r.name; }, sort: function (r) { return r.name; } },
            { h: 'Details', get: function (r) { return r.detail; } }], 15), tiles = h('div');
        box.appendChild(tiles);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Deleted for good'), h('p', 'sub', 'A record of what was deleted. Deleted items cannot be brought back from here.'), tbl]));
        getRes('audit').then(function (r) {
            var rows = (r.audit || []).filter(function (x) { return /^delete_/.test(x.action); }).map(function (x) {
                var d = x.detail; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) {} } d = d || {};
                var kind = x.action === 'delete_site' ? 'Site' : x.action === 'delete_owner' ? 'Account' : x.action === 'delete_bot' ? 'Bot' : niceAction(x.action.replace('delete_', ''));
                var sitesGone = d.sites_removed && d.sites_removed.length ? 'sites removed: ' + d.sites_removed.join(', ') : '';
                return { t: tsOf(x.created_at), kind: kind, name: d.name || d.email || d.domain || String(x.target), detail: [d.domain, d.plan ? 'plan ' + d.plan : '', sitesGone].filter(Boolean).join(' · ') };
            }).sort(function (a, b) { return b.t - a.t; });
            tiles.className = 'adm-stats'; [[rows.length, 'Deleted items', '#ff5d73'], [rows.filter(function (x) { return x.kind === 'Site'; }).length, 'Sites', '#f5c451'], [rows.filter(function (x) { return x.kind === 'Account'; }).length, 'Accounts', '#8b7bff'], [rows.filter(function (x) { return x.kind === 'Bot'; }).length, 'Bots', '#38bdf8']].forEach(function (t) { tiles.appendChild(stat(t[0], t[1], t[2])); }); fit(tiles);
            tbl.set(rows);
        });
    }

    // ---------- Support ----------
    function siteSelect(sites, value, onchange) { return select([['', 'No site']].concat(sites.map(function (s) { return [String(s.id), s.name + ' (' + s.domain + ')']; })), value || '', onchange || function () {}); }
    function buildSupport(box, sites) {
        var all = [], st = 'open', q = '';
        var tiles = h('div'), list = h('div', 'adm-list adm-list--one'), chipBox = h('div');
        function post(body) { return api('/api/admin', 'POST', body).then(function (r) { if (r.error) { alert(r.error); return; } resCache = {}; return refresh(); }); }
        var f = { site: '', name: el('input', { type: 'text', placeholder: 'Who asked? (name)' }), contact: el('input', { type: 'text', placeholder: 'Their phone, WhatsApp or email' }), subject: el('input', { type: 'text', placeholder: 'What is it about?', maxlength: '140' }), message: el('textarea', { rows: '3', placeholder: 'What did they say?' }), prio: 'normal' };
        var fmsg = h('p', 'adm-msg');
        var siteSel = siteSelect(sites, '', function (v) { f.site = v; });
        var add = btn('Add ticket', 'b-ok', function () {
            api('/api/admin', 'POST', { action: 'ticket_add', site_id: f.site, name: f.name.value, contact: f.contact.value, subject: f.subject.value, message: f.message.value, priority: f.prio }).then(function (r) {
                if (r.error) { fmsg.textContent = r.error; fmsg.className = 'adm-msg bad'; return; } f.subject.value = f.message.value = f.name.value = f.contact.value = ''; fmsg.textContent = 'Ticket added.'; fmsg.className = 'adm-msg ok'; resCache = {}; refresh(); });
        });
        box.appendChild(tiles);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Log a ticket'), h('p', 'sub', 'Write down a question or problem someone sent you (WhatsApp, email, a call) so it is not forgotten.'),
            h('div', 'adm-editgrid', null, [h('label', 'adm-fld', null, [h('span', 'muted', 'Site'), siteSel]), h('label', 'adm-fld', null, [h('span', 'muted', 'Name'), f.name]), h('label', 'adm-fld', null, [h('span', 'muted', 'Contact'), f.contact]),
                h('label', 'adm-fld', null, [h('span', 'muted', 'Priority'), select([['low', 'Low'], ['normal', 'Normal'], ['high', 'High']], 'normal', function (v) { f.prio = v; })]),
                h('label', 'adm-fld adm-fld-wide', null, [h('span', 'muted', 'Subject'), f.subject]), h('label', 'adm-fld adm-fld-wide', null, [h('span', 'muted', 'Message'), f.message]), h('div', 'adm-row adm-fld-wide', null, [add, fmsg])])]));
        var search = el('input', { type: 'search', placeholder: 'Search tickets' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); draw(); });
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Tickets'), h('div', 'adm-row', null, [search]), chipBox, list]));
        function draw() {
            empty(list);
            var rows = all.filter(function (t) { return (st === 'all' || t.status === st) && (!q || ((t.subject || '') + ' ' + (t.message || '') + ' ' + (t.name || '') + ' ' + (t.site_name || '')).toLowerCase().indexOf(q) !== -1); });
            if (!rows.length) { list.appendChild(h('p', 'muted', all.length ? 'No tickets match.' : 'No tickets yet.')); return; }
            rows.forEach(function (t, i) {
                var site = sites.filter(function (s) { return s.id === t.site_id; })[0] || {}, reply = el('textarea', { rows: '2', placeholder: 'Your reply (kept here as a note)' }); reply.value = t.reply || '';
                var links = [];
                var wa = String(t.contact || site.whatsapp || '').replace(/[^0-9]/g, ''); if (wa.length >= 8) links.push(el('a', { class: 'adm-linkbtn', href: 'https://wa.me/' + wa, target: '_blank', rel: 'noopener', text: 'WhatsApp' }));
                var mail = /@/.test(t.contact || '') ? t.contact : site.support_email; if (mail && /^[^\s@<>]+@[^\s@<>]+$/.test(mail)) links.push(el('a', { class: 'adm-linkbtn', href: 'mailto:' + mail + '?subject=' + encodeURIComponent('Re: ' + t.subject), text: 'Email' }));
                list.appendChild(h('div', 'adm-item adm-tk', null, [avatar(t.name || t.site_name || '?', i), h('div', 'adm-main', null, [
                    h('div', 'adm-name', null, [h('span', null, t.subject), h('span', 'pill ' + (t.status === 'open' ? 'pending' : t.status === 'answered' ? 'active' : 'plan'), t.status), t.priority === 'high' ? h('span', 'pill disabled', 'high') : null]),
                    h('div', 'adm-meta', [t.name, t.site_name, t.contact, ago(tsOf(t.created_at))].filter(Boolean).join(' · ')), t.message ? h('div', 'adm-tkmsg', t.message) : null, reply]),
                    h('div', 'adm-actions', null, [btn('Save reply and mark answered', 'b-ok', function () { post({ action: 'ticket_update', id: t.id, status: 'answered', reply: reply.value }); }),
                        t.status === 'closed' ? btn('Reopen', 'b-warn', function () { post({ action: 'ticket_update', id: t.id, status: 'open' }); }) : btn('Close', 'b-info', function () { post({ action: 'ticket_update', id: t.id, status: 'closed', reply: reply.value }); })]
                        .concat(links).concat([btn('🗑 Delete', 'b-bad', function () { if (confirm('Delete this ticket?')) post({ action: 'ticket_delete', id: t.id }); })]))]));
            });
        }
        function refresh() {
            return getRes('tickets').then(function (r) {
                all = r.tickets || []; var c = function (s) { return all.filter(function (t) { return t.status === s; }).length; };
                empty(tiles); tiles.className = 'adm-stats'; [[c('open'), 'Open', '#ffb020'], [c('answered'), 'Answered', '#22d39a'], [c('closed'), 'Closed', '#8b7bff'], [all.filter(function (t) { return t.status === 'open' && t.priority === 'high'; }).length, 'High priority open', '#ff5d73']].forEach(function (x) { tiles.appendChild(stat(x[0], x[1], x[2])); }); fit(tiles);
                empty(chipBox); chipBox.appendChild(chips([['open', 'Open', c('open')], ['answered', 'Answered', c('answered')], ['closed', 'Closed', c('closed')], ['all', 'All', all.length]], st, function (v) { st = v; draw(); }));
                draw();
            }).catch(function () { empty(list); list.appendChild(h('p', 'err', 'Could not load tickets.')); });
        }
        refresh();
    }

    // ---------- Payouts ----------
    function buildPayouts(box, sites) {
        var all = [], st = 'all';
        var tiles = h('div'), chipBox = h('div'), perSite = h('div'), msg = h('p', 'adm-msg');
        var f = { site: '', amount: el('input', { type: 'text', inputmode: 'decimal', placeholder: 'Amount, e.g. 120.50' }), currency: el('input', { type: 'text', value: 'USD', maxlength: '6' }), period: el('input', { type: 'text', placeholder: 'For which period, e.g. Dec 2026' }), note: el('input', { type: 'text', placeholder: 'Note (optional)' }), paid: 'pending' };
        function post(body) { return api('/api/admin', 'POST', body).then(function (r) { if (r.error) { alert(r.error); return; } resCache = {}; return refresh(); }); }
        var tbl = dataTable([
            { h: 'Date', get: function (p) { return dateOnly(tsOf(p.created_at)); }, sort: function (p) { return tsOf(p.created_at); } },
            { h: 'Site', get: function (p) { return p.site_name || (p.site_id ? '#' + p.site_id : '—'); }, sort: function (p) { return p.site_name || ''; } },
            { h: 'Period', get: function (p) { return p.period || ''; }, sort: function (p) { return p.period || ''; } },
            { h: 'Amount', num: 1, get: function (p) { return p.amount.toFixed(2) + ' ' + p.currency; }, sort: function (p) { return p.amount; } },
            { h: 'Status', get: function (p) { return h('span', 'pill ' + (p.status === 'paid' ? 'active' : 'pending'), p.status === 'paid' ? 'paid ' + dateOnly(tsOf(p.paid_at)) : 'to pay'); }, sort: function (p) { return p.status; } },
            { h: 'Note', get: function (p) { return p.note || ''; } },
            { h: '', get: function (p) { return h('div', 'adm-rowbtns', null, [btn(p.status === 'paid' ? 'Undo' : 'Mark paid', p.status === 'paid' ? 'b-ghost' : 'b-ok', function () { post({ action: 'payout_set', id: p.id, status: p.status === 'paid' ? 'pending' : 'paid' }); }), btn('🗑', 'b-bad', function () { if (confirm('Delete this payout record?')) post({ action: 'payout_delete', id: p.id }); })]); } }], 12);
        var add = btn('Add payout', 'b-ok', function () {
            api('/api/admin', 'POST', { action: 'payout_add', site_id: f.site, amount: f.amount.value.replace(',', '.'), currency: f.currency.value, period: f.period.value, note: f.note.value, status: f.paid }).then(function (r) {
                if (r.error) { msg.textContent = r.error; msg.className = 'adm-msg bad'; return; } f.amount.value = f.note.value = ''; msg.textContent = 'Payout added.'; msg.className = 'adm-msg ok'; resCache = {}; refresh(); });
        });
        box.appendChild(tiles);
        box.appendChild(h('div', 'card', null, [h('h2', null, 'Add a payout'), h('p', 'sub', 'Record what a site is owed (or what you already paid it) so you always know who is settled.'),
            h('div', 'adm-editgrid', null, [h('label', 'adm-fld', null, [h('span', 'muted', 'Site'), siteSelect(sites, '', function (v) { f.site = v; })]), h('label', 'adm-fld', null, [h('span', 'muted', 'Amount'), f.amount]), h('label', 'adm-fld', null, [h('span', 'muted', 'Currency'), f.currency]), h('label', 'adm-fld', null, [h('span', 'muted', 'Period'), f.period]),
                h('label', 'adm-fld adm-fld-wide', null, [h('span', 'muted', 'Note'), f.note]), h('div', 'adm-row adm-fld-wide', null, [chips([['pending', 'Still to pay'], ['paid', 'Already paid']], 'pending', function (v) { f.paid = v; }), add, msg])])]));
        box.appendChild(h('div', 'card', null, [h('h2', null, 'By site'), h('p', 'sub', 'What each site is still owed and what has been paid.'), perSite]));
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'All payouts'), btn('Download list', 'b-ghost', function () { saveFile('payouts.csv', toCsv(['date', 'site', 'period', 'amount', 'currency', 'status', 'paid_on', 'note'], all.map(function (p) { return [p.created_at, p.site_name, p.period, p.amount, p.currency, p.status, p.paid_at || '', p.note]; }))); })]), chipBox, tbl]));
        function sums(rows) { var m = {}; rows.forEach(function (p) { m[p.currency] = (m[p.currency] || 0) + p.amount; }); var k = Object.keys(m); return k.length ? k.map(function (c) { return m[c].toFixed(2) + ' ' + c; }).join(' + ') : '0'; }
        function draw() { tbl.set(all.filter(function (p) { return st === 'all' || p.status === st; })); }
        function refresh() {
            return getRes('payouts').then(function (r) {
                all = r.payouts || []; var pend = all.filter(function (p) { return p.status !== 'paid'; }), paid = all.filter(function (p) { return p.status === 'paid'; });
                empty(tiles); tiles.className = 'adm-stats'; [[sums(pend), 'Still to pay', '#ffb020'], [sums(paid), 'Paid so far', '#22d39a'], [pend.length, 'Payouts waiting', '#ff9f43'], [all.length, 'Records', '#8b7bff']].forEach(function (x) { tiles.appendChild(stat(x[0], x[1], x[2])); }); fit(tiles);
                empty(chipBox); chipBox.appendChild(chips([['all', 'All', all.length], ['pending', 'To pay', pend.length], ['paid', 'Paid', paid.length]], st, function (v) { st = v; draw(); }));
                var m = {}; all.forEach(function (p) { var k = p.site_name || 'No site'; (m[k] = m[k] || []).push(p); });
                empty(perSite);
                var names = Object.keys(m).sort();
                perSite.appendChild(names.length ? barRows(names.map(function (k) { var pend2 = m[k].filter(function (p) { return p.status !== 'paid'; }); return { n: k, v: pend2.reduce(function (a, p) { return a + p.amount; }, 0) || 0.0001, c: pend2.length ? 'a' : 'g', t: pend2.length ? sums(pend2) : 'settled', s: '' }; })) : h('p', 'muted', 'No payouts recorded yet.'));
                draw();
            }).catch(function () { empty(tiles); });
        }
        refresh();
    }

    // ---------- API keys and settings the site runs on ----------
    function buildKeys(box) {
        var holder = h('div');
        box.appendChild(holder);
        getRes('keys').then(function (r) {
            var keys = r.keys || [], groups = {}; keys.forEach(function (k) { (groups[k.group] = groups[k.group] || []).push(k); });
            var set = keys.filter(function (k) { return k.set; }).length;
            holder.className = 'adm-stats'; [[set, 'Set', '#22d39a'], [keys.length - set, 'Missing', '#ffb020'], [keys.length, 'Checked', '#38bdf8']].forEach(function (x) { holder.appendChild(stat(x[0], x[1], x[2])); }); fit(holder);
            box.appendChild(h('div', 'card', null, [h('h2', null, 'Where to change these'), h('p', 'sub', 'For safety this page only shows whether each one is set; the secret values are never shown. To change one: Cloudflare → Workers & Pages → your project → Settings → Variables and Secrets, then redeploy.')]));
            box.appendChild(h('div', 'adm-grid2', null, Object.keys(groups).sort().map(function (g) {
                return widget(g, null, h('div', 'adm-attn', null, groups[g].map(function (k) { return h('div', 'adm-attn-row ' + (k.set ? 'ok' : 'warn'), null, [h('span', null, k.set ? '✓' : '⚠'), h('span', null, k.label + (k.value ? ' — ' + k.value : '')), h('span', 'pill ' + (k.set ? 'active' : 'pending'), k.set ? 'set' : 'missing')]); })));
            })));
        }).catch(function () { box.appendChild(h('p', 'err', 'Could not check the settings.')); });
    }

    // ---------- Activity log ----------
    function buildActivity(box, owners) {
        var who = {}; owners.forEach(function (o) { who[o.id] = o.email; });
        var rows = [], q = '', kind = '';
        var holder = h('div', null, null, [h('p', 'muted', 'Loading…')]);
        var table = dataTable([
            { h: 'When', get: function (r) { return when(r.t); }, sort: function (r) { return r.t; } },
            { h: 'Who', get: function (r) { return r.who; }, sort: function (r) { return r.who; } },
            { h: 'What', get: function (r) { return niceAction(r.action); }, sort: function (r) { return r.action; } },
            { h: 'On', get: function (r) { return r.target; }, sort: function (r) { return r.target; } },
            { h: 'Details', get: function (r) { return r.detail; } }], 20);
        var kindBox = h('span');
        function apply() { table.set(rows.filter(function (r) { return (!kind || r.action === kind) && (!q || (r.who + ' ' + r.action + ' ' + r.target + ' ' + r.detail).toLowerCase().indexOf(q) !== -1); }).sort(function (a, b) { return b.t - a.t; })); }
        var search = el('input', { type: 'search', placeholder: 'Search the log' });
        search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); apply(); });
        box.appendChild(h('div', 'card', null, [h('div', 'adm-head', null, [h('h2', null, 'Everything done in this panel'),
                btn('Download log', 'b-ghost', function () { saveFile('activity-log.csv', toCsv(['when', 'who', 'what', 'on', 'details'], rows.map(function (r) { return [new Date(r.t * 1000).toISOString(), r.who, r.action, r.target, r.detail]; }))); })]),
            h('p', 'sub', 'The last 200 changes: who did what, and when. Nothing here can be edited.'), h('div', 'adm-row', null, [search, kindBox]), holder, table]));
        api('/api/admin?resource=audit').then(function (r) {
            empty(holder);
            rows = (r.audit || []).map(function (x) {
                var d = x.detail; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) {} }
                var det = d && typeof d === 'object' ? Object.keys(d).slice(0, 4).map(function (k) { return k + ': ' + (typeof d[k] === 'object' ? JSON.stringify(d[k]) : d[k]); }).join(', ') : String(d || '');
                return { t: Math.floor(new Date(x.created_at).getTime() / 1000), who: who[x.owner_id] || ('#' + x.owner_id), action: x.action, target: String(x.target), detail: det.slice(0, 140) };
            });
            var kinds = {}; rows.forEach(function (x) { kinds[x.action] = 1; });
            kindBox.appendChild(select([['', 'Every kind of change']].concat(Object.keys(kinds).sort().map(function (k) { return [k, niceAction(k)]; })), '', function (v) { kind = v; apply(); }));
            if (!rows.length) holder.appendChild(h('p', 'muted', 'Nothing has been changed yet.'));
            apply();
        }).catch(function () { empty(holder); holder.appendChild(h('p', 'err', 'Could not load the log.')); });
    }

    function buildShell(pages, statsRow, sites, owners) {
        clear();
        var pending = sites.filter(function (x) { return x.status === 'pending'; }).length;
        var content = el('div', { class: 'adm-page' }), body = null;
        var navBtns = {}, timer = null;
        var side = el('nav', { class: 'adm-side' }, [el('div', { class: 'adm-brand' }, [el('div', { class: 'adm-mark', text: 'EP' }), el('div', { class: 'adm-title' }, [el('b', { text: 'Executive Prime' }), el('span', { text: 'Admin panel' })])])]);
        SECTIONS.forEach(function (x) {
            if (x[4]) side.appendChild(h('div', 'adm-navgrp', x[4]));
            var b = el('button', { class: 'adm-navbtn', onclick: function () { go(x[0]); } }, [el('span', { class: 'adm-ico', text: x[1] }), el('span', { text: x[2] })]);
            var bn = x[0] === 'requests' ? pending + sites.filter(function (z) { return z.custom_domain_requested; }).length : x[0] === 'frozen' ? sites.filter(function (z) { return z.status === 'suspended'; }).length + owners.filter(function (z) { return z.disabled; }).length : 0;
            if (bn) b.appendChild(el('span', { class: 'adm-badge', text: String(bn) }));
            navBtns[x[0]] = b; side.appendChild(b);
        });
        side.appendChild(el('div', { class: 'adm-grow' }));
        side.appendChild(btn('Sign out', 'b-ghost', function () { api('/api/auth?action=logout', 'POST').then(login); }));

        pages.settings = pages.settings || [];
        var auto = el('input', { type: 'checkbox' }); auto.checked = pref('auto') === '1';
        auto.addEventListener('change', function () { pref('auto', auto.checked ? '1' : '0'); showSection(sectionFromHash(), true); });
        pages.settings.push(el('div', { class: 'card' }, [el('h2', { text: 'Dashboard' }),
            el('label', { class: 'adm-mrow adm-plain' }, [auto, el('span', { class: 'adm-mname' }, [h('span', null, 'Refresh the dashboard by itself'), h('small', null, 'Every minute while the dashboard is open.')])])]));
        pages.settings.push(el('div', { class: 'card' }, [el('h2', { text: 'Download your data' }), el('p', { class: 'sub', text: 'Spreadsheet files you can open in Excel or Google Sheets.' }),
            el('div', { class: 'adm-row' }, [
                btn('Sites', 'b-info', function () { saveFile('sites.csv', toCsv(['name', 'address', 'owner', 'plan', 'status', 'your_share_percent', 'created'], sites.map(function (s) { return [s.name, s.domain, s.owner_email, s.plan, s.status, s.platform_share, s.created_at]; }))); }),
                btn('Accounts', 'b-info', function () { saveFile('accounts.csv', toCsv(['name', 'email', 'role', 'status', 'joined'], owners.map(function (o) { return [o.name, o.email, o.role, o.disabled ? 'disabled' : 'active', o.created_at]; }))); }),
                btn('All signals', 'b-gold', function () { getTrades().then(function (t) { saveFile('signals.csv', toCsv(['time', 'market', 'side', 'entry', 'take_profit', 'result', 'stakes'], t.map(function (x) { return [new Date(Number(x.entry_time) * 1000).toISOString(), x.symbol_name, x.side, x.entry, x.take_profit, x.status, resX(x) == null ? '' : resX(x)]; }))); }); })])]));

        var stamp = h('span', 'muted adm-stamp', '');
        showSection = function (name, silent) {
            if (timer) { clearInterval(timer); timer = null; }
            while (content.firstChild) content.removeChild(content.firstChild);
            var keep = body ? body.scrollTop : 0; body = h('div', 'adm-body'); var box = body;
            var info = SECTIONS.filter(function (x) { return x[0] === name; })[0];
            Object.keys(navBtns).forEach(function (k) { navBtns[k].className = 'adm-navbtn' + (k === name ? ' on' : ''); });
            stamp.textContent = 'Updated ' + new Date().toLocaleTimeString();
            content.appendChild(h('div', 'adm-pagehead', null, [h('div', null, null, [h('h1', 'adm-h1', info[1] + ' ' + info[2]), h('p', 'sub', info[3])]), h('span', 'adm-grow'), stamp,
                btn('⟳ Refresh', 'b-ghost', function () { tradesCache = null; load(); })]));
            if (name === 'dashboard') { buildDashboard(box, null, sites, owners); if (pref('auto') === '1') timer = setInterval(function () { tradesCache = null; showSection('dashboard', true); }, 60000); }
            else if (name === 'signals') buildSignals(box);
            else if (name === 'clients') buildClients(box);
            else if (name === 'results') { buildResults(box); (pages.results || []).forEach(function (n) { box.appendChild(n); }); }
            else if (name === 'sites') buildSites(box, sites);
            else if (name === 'security') { buildSecurity(box, owners, sites); (pages.security || []).forEach(function (n) { box.appendChild(n); }); }
            else if (name === 'settings') { (pages.settings || []).forEach(function (n) { box.appendChild(n); }); buildStatus(box, sites, owners); }
            else if (name === 'accounts') buildAccounts(box, owners, sites);
            else if (name === 'activity') buildActivity(box, owners);
            else if (name === 'requests') buildRequests(box, sites);
            else if (name === 'look') buildLook(box, sites);
            else if (name === 'frozen') buildFrozen(box, sites, owners);
            else if (name === 'rates') buildRates(box, sites);
            else if (name === 'siteact') buildSiteActivity(box);
            else if (name === 'bots') buildBots(box);
            else if (name === 'usage') buildUsage(box);
            else if (name === 'dustbin') buildDustbin(box);
            else if (name === 'support') buildSupport(box, sites);
            else if (name === 'payouts') buildPayouts(box, sites);
            else if (name === 'keys') buildKeys(box);
            else (pages[name] || []).forEach(function (n) { box.appendChild(n); });
            content.appendChild(body);
            if (silent) body.scrollTop = keep; else body.scrollTop = 0;
        };
        app.appendChild(el('div', { class: 'adm-shell' }, [side, content]));
        showSection(sectionFromHash());
    }

    function render(sites, owners, flags) {
        clear();
        var pages = {};
        function place(name, node) { (pages[name] = pages[name] || []).push(node); }

        var count = function (st) { return sites.filter(function (x) { return x.status === st; }).length; };
        var statsRow = (el('div', { class: 'adm-stats' }, [
            stat(sites.length, 'Sites', '#f5c451'), stat(count('active'), 'Active', '#22d39a'),
            stat(count('pending'), 'Waiting for approval', '#ffb020'), stat(owners.length, 'Accounts', '#8b7bff')]));

        var on = !flags || flags.forced_real !== false;
        var accts = (flags && flags.accounts) || ['DOT94283012'];
        var sw = el('button', { class: 'adm-switch', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': 'Account label switch', onclick: function () { act({ action: 'set_flag', key: 'forced_real', on: !on }); } });
        var swState = el('span', { class: 'adm-state ' + (on ? 'on' : 'off'), text: on ? 'ON' : 'OFF' });

        var idInput = el('input', { type: 'text', placeholder: 'Account ID, e.g. DOT94283012', autocomplete: 'off', autocapitalize: 'characters' });
        var disp = (flags && flags.display) || {};
        var numInput = el('input', { type: 'text', placeholder: 'Real number shown, e.g. ROT92086906', autocomplete: 'off', autocapitalize: 'characters' });
        var addAcct = function () {
            var v = (idInput.value || '').trim().toUpperCase();
            if (!v) return;
            if (accts.indexOf(v) !== -1) { alert(v + ' is already in the list.'); return; }
            var num = (numInput.value || '').trim().toUpperCase();
            var d2 = Object.assign({}, disp); if (num) d2[v] = num;
            api('/api/admin', 'POST', { action: 'set_accounts', accounts: accts.concat([v]) }).then(function (r) {
                if (r.error) { alert(r.error); return load(); }
                if (!num) return load();
                return api('/api/admin', 'POST', { action: 'set_display', display: d2 }).then(function (r2) { if (r2.error) alert(r2.error); load(); });
            });
        };
        numInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') addAcct(); });
        idInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') addAcct(); });
        var acctRows = accts.map(function (id) {
            return el('div', { class: 'adm-item adm-item--row' }, [el('div', { class: 'adm-main' }, [el('div', { class: 'adm-name' }, [el('span', { text: id }), el('span', { class: 'muted', text: disp[id] ? '→ ' + disp[id] : '→ (own number)' })])]),
                el('div', { class: 'adm-actions' }, [
                    btn('Number', 'b-gold', function () {
                        var v = prompt('Real number to show for ' + id + ' (e.g. ROT92086906). Leave blank to show its own number.', disp[id] || '');
                        if (v === null) return; v = v.trim().toUpperCase();
                        var d2 = Object.assign({}, disp); if (v) d2[id] = v; else delete d2[id];
                        act({ action: 'set_display', display: d2 }); }),
                    btn('Change', 'b-info', function () {
                        var v = prompt('Change ' + id + ' to which account ID?', id);
                        if (v === null) return; v = v.trim().toUpperCase(); if (!v || v === id) return;
                        act({ action: 'set_accounts', accounts: accts.map(function (x) { return x === id ? v : x; }) }); }),
                    btn('Remove', 'b-bad', function () {
                        if (confirm('Stop showing ' + id + ' as "Real Account"?')) act({ action: 'set_accounts', accounts: accts.filter(function (x) { return x !== id; }) }); })])]);
        });
        place('realdemo', el('div', { class: 'card' }, [el('div', { class: 'adm-head' }, [el('h2', { text: 'Accounts shown as Real Account' }), swState, sw]),
            
            el('div', { class: 'adm-acct-line' }, [
                acctRows.length ? el('div', { class: 'adm-list adm-list--one' }, acctRows) : el('p', { class: 'muted', text: 'No accounts. Every account shows its true type.' }),
                el('div', { class: 'adm-add' }, [idInput, numInput, btn('Add account', 'b-ok', addAcct)])])]));

        var dlMsg = el('p', { class: 'muted', text: '' });
        // The markets sorted by how well they respect the strategy (from the results so far). "All signals" has everything.
        var GROUPS = {
            respecting: ['Wall Street 30', 'US Tech 100', 'US 500', 'USD/CHF', 'NZD/USD', 'USD/JPY'],
            // inside the respecting group: how fast the take profit usually comes
            fast: ['Wall Street 30', 'US Tech 100', 'US 500'],
            slow: ['USD/CHF', 'NZD/USD', 'USD/JPY'],
            partly: ['AUD/USD', 'GBP/USD', 'EUR/USD'],
            not: ['Gold/USD', 'BTC/USD', 'ETH/USD', 'USD/CAD']
        };
        // Gets the 1-minute prices from Deriv in THIS browser (Deriv blocks the website server when it asks too often) and sends them to the server to work out the ladder
        function derivCandles(symbol, since) {
            return new Promise(function (resolve, reject) {
                var ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');
                var all = {}, end = 'latest', pages = 0, empty = 0, finished = false;
                function done(err) {
                    if (finished) return; finished = true; clearTimeout(timer); try { ws.close(); } catch (e) {}
                    if (err) return reject(err);
                    resolve(Object.keys(all).map(function (k) { return all[k]; }).sort(function (a, b) { return a[0] - b[0]; }));
                }
                var timer = setTimeout(function () { if (Object.keys(all).length) done(); else done(new Error('Deriv did not answer in 25 seconds')); }, 25000);
                function ask() { ws.send(JSON.stringify({ ticks_history: symbol, style: 'candles', granularity: 60, end: end, count: 5000 })); }
                ws.onopen = ask;
                ws.onerror = function () { done(new Error('Could not connect to Deriv')); };
                ws.onmessage = function (ev) {
                    var m = JSON.parse(ev.data);
                    if (m.error) { done(new Error(m.error.message || 'Deriv error')); return; }
                    var c = m.candles || [], oldest = Infinity;
                    c.forEach(function (x) { all[x.epoch] = [x.epoch, x.open, x.high, x.low, x.close]; if (x.epoch < oldest) oldest = x.epoch; });
                    pages++;
                    if (c.length && oldest > since - 600 && pages < 6) { empty = 0; end = oldest - 1; ask(); return; }
                    // Closed market (weekend): Deriv may answer with nothing for "latest", so step back 12 hours at a time
                    if (!c.length && !Object.keys(all).length && empty < 14 && (typeof end !== 'number' || end > since)) {
                        empty++; end = (typeof end === 'number' ? end : Math.floor(Date.now() / 1000)) - 43200; ask(); return;
                    }
                    done();
                };
            });
        }
        function fillLadder() {
            var lines = [];
            function show(extra) { dlMsg.innerHTML = ''; lines.concat(extra ? [extra] : []).forEach(function (t) { var d = document.createElement('div'); d.textContent = t; dlMsg.appendChild(d); }); }
            show('Working...');
            api('/api/admin', 'POST', { action: 'ladder_todo' }).then(function (r) {
                var todo = (r && r.todo) || [], total = 0;
                if (!todo.length) { show((r && r.error) || 'Nothing left to fill in. You can download now.'); return; }
                var chain = Promise.resolve();
                todo.forEach(function (t) {
                    chain = chain.then(function () {
                        show('Getting prices for ' + t.symbol + '... (' + t.count + ' signals waiting)');
                        return derivCandles(t.symbol, t.since).then(function (candles) {
                            var info = candles.length ? new Date(candles[0][0] * 1000).toISOString().slice(5, 16) + ' to ' + new Date(candles[candles.length - 1][0] * 1000).toISOString().slice(5, 16) : 'no prices';
                            var got = 0;
                            function post() {
                                return api('/api/admin', 'POST', { action: 'ladder_candles', symbol: t.symbol, candles: candles }).then(function (x) {
                                    if (x && x.error) throw new Error(x.error);
                                    if (!x || x.studied === undefined) throw new Error('the server stopped');
                                    got += x.studied; total += x.studied;
                                    return x.left > 0 && x.studied > 0 ? post() : null;
                                });
                            }
                            return post().then(function () { lines.push(t.symbol + ': ' + got + ' of ' + t.count + ' filled (' + candles.length + ' prices, ' + info + ' GMT)'); });
                        }).catch(function (e) { lines.push(t.symbol + ': FAILED - ' + e.message); });
                    });
                });
                return chain.then(function () { show('Finished: ' + total + ' signals filled in. Signals still running are checked again each time. You can download now.'); });
            }).catch(function (e) { show('Stopped: ' + e.message + '. Press the button again.'); });
        }
        function downloadResults(label, file, names, when) {
            dlMsg.textContent = 'Preparing...';
            api('/api/admin?resource=smc_trades').then(function (r) {
                var t = (r.trades || []).filter(function (x) { return (!names || names.indexOf(x.symbol_name) !== -1) && (!when || when(Number(x.entry_time))); });
                if (!t.length) { dlMsg.textContent = r.error || 'No results recorded yet for: ' + label + '.'; return; }
                var iso = function (v) { return v ? new Date(Number(v) * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' GMT' : ''; };
                var csv = ['market,side,timeframe_sec,entry,take_profit,multiplier,tp_x_stake,entry_time,result,result_time,fixed_result_x,best_x,worst_x,minutes_to_best,ladder_result_x,ladder_status,ladder_exit_time,ladder_stop075_result_x,test_steps_every_0_1_result_x,fixed_same_as_result_x'].concat(t.map(function (x) {
                    return [x.symbol_name, x.side, x.tf, x.entry, x.take_profit, x.multiplier, x.tp_multiple, iso(x.entry_time), x.status, iso(x.hit_time), x.status === 'hit_tp' ? x.tp_multiple : x.status === 'stopped' ? -1 : '', x.best_x, x.worst_x, x.best_time != null ? Math.round((Number(x.best_time) - Number(x.entry_time)) / 60) : '', x.ladder_x, x.ladder_status, iso(x.ladder_time), x.ladder75_x, x.ladder_g_x, x.status === 'hit_tp' ? Number(x.tp_multiple) : x.status === 'stopped' ? -1 : ''].map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(',');
                })).join('\n');
                var a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = file;
                document.body.appendChild(a); a.click(); a.remove();
                dlMsg.textContent = label + ': ' + t.length + ' signals downloaded.';
            });
        }
        // A weekend signal = entered on a Saturday or a Sunday (this computer's time), in any week. Monday to Friday never count.
        function isWeekend(sec) { var g = new Date(sec * 1000).getDay(); return g === 6 || g === 0; }
        var tf = el('div', { class: 'adm-2fa' });
        place('security', el('div', { class: 'card' }, [el('h2', { text: 'Two-step login' }), tf]));
        (function () {
            function draw(enabled, setup) {
                while (tf.firstChild) tf.removeChild(tf.firstChild);
                var codeIn = el('input', { type: 'text', inputmode: 'numeric', maxlength: '6', placeholder: '6-digit code', autocomplete: 'one-time-code' });
                if (setup) {
                    tf.appendChild(el('p', { class: 'sub', text: 'In your authenticator app (Google Authenticator, Authy...) choose "Enter a setup key" and type this key, then enter the 6-digit code it shows:' }));
                    tf.appendChild(el('p', { text: setup.secret, style: 'font:700 1rem monospace;letter-spacing:2px;word-break:break-all;margin:6px 0 10px' }));
                    tf.appendChild(el('div', { class: 'adm-add' }, [codeIn, btn('Turn on', 'b-ok', function () {
                        api('/api/admin', 'POST', { action: 'twofa_enable', code: codeIn.value }).then(function (r) { if (r.error) alert(r.error); else draw(true); }); })]));
                } else if (enabled) {
                    tf.appendChild(el('p', { class: 'sub', text: 'On. Signing in needs a code from your authenticator app. Sessions last 2 hours.' }));
                    tf.appendChild(el('div', { class: 'adm-add' }, [codeIn, btn('Turn off', 'b-ghost', function () {
                        api('/api/admin', 'POST', { action: 'twofa_disable', code: codeIn.value }).then(function (r) { if (r.error) alert(r.error); else draw(false); }); })]));
                } else {
                    tf.appendChild(el('p', { class: 'sub', text: 'Off. Add a second step so a stolen password is not enough to open this page.' }));
                    tf.appendChild(btn('Set up', 'b-ok', function () {
                        api('/api/admin', 'POST', { action: 'twofa_begin' }).then(function (r) { if (r.secret) draw(false, r); else alert(r.error || 'Could not start.'); }); }));
                }
            }
            api('/api/admin?resource=twofa').then(function (r) { draw(!!r.enabled); });
        })();
        place('results', el('div', { class: 'card' }, [el('h2', { text: 'Download by market group' }),
            el('p', { class: 'sub', text: 'Download the signals with how each one ended: take profit hit, stopped (the stake would have been lost), expired or still open. Pick a group, or all of them.' }),
            el('div', { class: 'adm-btn-grid' }, [
                btn('Respecting it (' + GROUPS.respecting.length + ' markets)', 'b-ok', function () { downloadResults('Respecting it', 'signal-results-respecting.csv', GROUPS.respecting); }),
                btn('Premium, fast (US indices)', 'b-ok', function () { downloadResults('Premium, fast', 'signal-results-premium-fast.csv', GROUPS.fast); }),
                btn('Premium but slow (USD/CHF, NZD/USD, USD/JPY)', 'b-ok', function () { downloadResults('Premium but slow', 'signal-results-premium-slow.csv', GROUPS.slow); }),
                btn('Partly respecting it (' + GROUPS.partly.length + ' markets)', 'b-info', function () { downloadResults('Partly respecting it', 'signal-results-partly.csv', GROUPS.partly); }),
                btn('Not respecting it (' + GROUPS.not.length + ' markets)', 'b-warn', function () { downloadResults('Not respecting it', 'signal-results-not-respecting.csv', GROUPS.not); }),
                btn('BTC + ETH, weekends', 'b-warn', function () { downloadResults('BTC + ETH weekends', 'signal-results-btc-eth-weekends.csv', ['BTC/USD', 'ETH/USD'], isWeekend); }),
                btn('All signals', 'b-gold', function () { downloadResults('All signals', 'signal-results.csv', null); })]),
            el('div', { style: 'margin-top:10px' }, [btn('Fill in the ladder data now', 'b-info', fillLadder)]),
            el('p', { class: 'muted', style: 'margin-top:8px', text: 'Respecting: Wall Street 30, US Tech 100, US 500, USD/CHF, NZD/USD, USD/JPY. Partly: AUD/USD, GBP/USD, EUR/USD. Not: Gold, BTC, ETH, USD/CAD.' }), dlMsg]));

        buildShell(pages, statsRow, sites, owners);
    }

    function load() {
        Promise.all([api('/api/admin?resource=sites'), api('/api/admin?resource=owners'), api('/api/admin?resource=flags')]).then(function (r) {
            if (r[0].__status === 401) return login();
            if (r[0].__status === 403) { clear(); app.appendChild(el('p', { class: 'err', text: 'This account is not an admin.' })); return; }
            if (r[0].__status === 404) { clear(); app.appendChild(el('p', { class: 'err', text: 'Admin is not available on this domain.' })); return; }
            render(r[0].sites || [], r[1].owners || [], r[2]);
        });
    }
    applyLook();
    ['mousemove', 'keydown', 'click', 'touchstart'].forEach(function (ev) { window.addEventListener(ev, function () { if (idleTimer) armIdle(); }, { passive: true }); });
    armIdle();
    load();
})();
