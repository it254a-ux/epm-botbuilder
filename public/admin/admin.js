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

    function render(sites, owners, flags) {
        clear();
        app.appendChild(el('div', { class: 'adm-top' }, [
            el('div', { class: 'adm-mark', text: 'EP' }),
            el('div', { class: 'adm-title' }, [el('b', { text: 'Executive Prime Markets' }), el('span', { text: 'Admin' })]),
            el('div', { class: 'adm-grow' }),
            btn('Sign out', 'b-ghost', function () { api('/api/auth?action=logout', 'POST').then(login); })]));

        var count = function (st) { return sites.filter(function (x) { return x.status === st; }).length; };
        app.appendChild(el('div', { class: 'adm-stats' }, [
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
        app.appendChild(el('div', { class: 'card' }, [el('div', { class: 'adm-head' }, [el('h2', { text: 'Accounts shown as Real Account' }), swState, sw]),
            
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
        app.appendChild(el('div', { class: 'card' }, [el('h2', { text: 'Two-step login' }), tf]));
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
        app.appendChild(el('div', { class: 'card' }, [el('h2', { text: 'Signal results' }),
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

        var siteItems = sites.map(function (s, i) {
            var acts = el('div', { class: 'adm-actions' });
            if (s.status !== 'active') acts.appendChild(btn('✓ Approve', 'b-ok', function () { act({ action: 'set_status', site_id: s.id, status: 'active' }); }));
            if (s.status !== 'suspended') acts.appendChild(btn('⏸ Suspend', 'b-warn', function () { act({ action: 'set_status', site_id: s.id, status: 'suspended' }); }));
            if (s.custom_domain_requested) acts.appendChild(btn('🌐 Approve ' + s.custom_domain_requested, 'b-gold', function () {
                if (confirm('Add ' + s.custom_domain_requested + ' to Vercel and your Deriv redirect list first. Switch the site now?')) act({ action: 'approve_custom', site_id: s.id }); }));
            acts.appendChild(btn('％ Set rate', 'b-info', function () {
                var v = prompt('Platform share % for ' + s.name + ' (blank = plan default)', String(s.platform_share));
                if (v === null) return; act({ action: 'set_rate', site_id: s.id, platform_share: v.trim() === '' ? null : Number(v) }); }));
            acts.appendChild(btn('🗑 Delete', 'b-bad', function () {
                if (confirm('Permanently delete the site "' + s.name + '" (' + s.domain + ')? This cannot be undone.')) act({ action: 'delete_site', site_id: s.id }); }));
            return el('div', { class: 'adm-item' }, [avatar(s.name, i), el('div', { class: 'adm-main' }, [
                el('div', { class: 'adm-name' }, [el('span', { text: s.name }), el('span', { class: 'pill ' + s.status, text: s.status }), el('span', { class: 'pill plan', text: s.plan }), el('span', { class: 'pill share', text: 'You keep ' + s.platform_share + '%' })]),
                el('div', { class: 'adm-meta', text: s.domain + (s.owner_email ? ' · ' + s.owner_email : '') })]), acts]);
        });
        app.appendChild(el('div', { class: 'card' }, [el('h2', { text: 'Sites' }), el('p', { class: 'sub', text: 'Approve, pause or remove a site, and set your share.' }),
            siteItems.length ? el('div', { class: 'adm-list' }, siteItems) : el('p', { class: 'muted', text: 'No sites yet.' })]));

        var ownerItems = owners.map(function (o, i) {
            var acts = el('div', { class: 'adm-actions' });
            if (o.role === 'operator') {
                acts.appendChild(btn(o.disabled ? '▶ Enable' : '⏸ Disable', o.disabled ? 'b-ok' : 'b-warn', function () { act({ action: 'disable_owner', owner_id: o.id, disabled: !o.disabled }); }));
                acts.appendChild(btn('🗑 Delete', 'b-bad', function () {
                    if (confirm('Permanently delete the account ' + o.email + ' AND its site? This cannot be undone.')) act({ action: 'delete_owner', owner_id: o.id }); }));
            }
            var kids = [avatar(o.name || o.email, i + 2), el('div', { class: 'adm-main' }, [
                el('div', { class: 'adm-name' }, [el('span', { text: o.name || o.email }), el('span', { class: 'pill plan', text: o.role }), el('span', { class: 'pill ' + (o.disabled ? 'disabled' : 'active'), text: o.disabled ? 'disabled' : 'active' })]),
                el('div', { class: 'adm-meta', text: o.email })])];
            if (acts.childNodes.length) kids.push(acts);
            return el('div', { class: 'adm-item' }, kids);
        });
        app.appendChild(el('div', { class: 'card' }, [el('h2', { text: 'Accounts' }), el('p', { class: 'sub', text: 'Everyone who can sign in.' }),
            ownerItems.length ? el('div', { class: 'adm-list' }, ownerItems) : el('p', { class: 'muted', text: 'No accounts yet.' })]));
    }

    function load() {
        Promise.all([api('/api/admin?resource=sites'), api('/api/admin?resource=owners'), api('/api/admin?resource=flags')]).then(function (r) {
            if (r[0].__status === 401) return login();
            if (r[0].__status === 403) { clear(); app.appendChild(el('p', { class: 'err', text: 'This account is not an admin.' })); return; }
            if (r[0].__status === 404) { clear(); app.appendChild(el('p', { class: 'err', text: 'Admin is not available on this domain.' })); return; }
            render(r[0].sites || [], r[1].owners || [], r[2]);
        });
    }
    load();
})();
