const { getDb } = require('./_lib/db');
const { authorised } = require('./_lib/signals-auth');
const AT = require('./_lib/auto-trade');

const send = (res, code, body) => res.status(code).json(body);

// Auto-trade on priority signals.
//   POST /api/auto-trade { action: 'status' | 'save' | 'disable', accessToken, refreshToken, expiresAt, clientId, accountId, enabled, settings }
//        (the page sends the Deriv login of the account it uses; the server asks Deriv to confirm it belongs to that account)
//   GET/POST /api/auto-trade?action=tick&key=<SIGNALS_SECRET>   called every minute by the cron service: watches the open trades
// when the signal was saved, in seconds. Works whether the database gives a Date, a number or text (text without a zone is UTC).
function savedAtSeconds(v) {
    if (v == null) return 0;
    if (v instanceof Date) return Math.floor(v.getTime() / 1000);
    if (typeof v === 'number') return v > 1e12 ? Math.floor(v / 1000) : v;
    let str = String(v).trim();
    if (!str) return 0;
    if (/^\d+(\.\d+)?$/.test(str)) { const n = Number(str); return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n); }
    if (!/[zZ]|[+-]\d\d:?\d\d$/.test(str)) str = str.replace(' ', 'T') + 'Z';
    const ms = Date.parse(str);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const b = req.body && typeof req.body === 'object' ? req.body : {};
        const action = String((req.query && req.query.action) || b.action || '');
        const sql = getDb();

        if (action === 'tick') {
            if (!authorised(req)) return send(res, 401, { error: 'Not allowed.' });
            let notify;
            try { const { sendTelegram } = require('./_lib/telegram'); notify = m => sendTelegram(m); } catch { /* no Telegram */ }
            return send(res, 200, { ok: true, report: await AT.monitor(sql, { notify, windowMs: Number(req.query && req.query.window) || 40000 }) });
        }

        // The feed for the MT5 robot (read only, it changes nothing):
        //   /api/auto-trade?action=mt5&key=<SIGNALS_SECRET>[&minutes=30][&markets=US 500,US Tech 100]
        // Newest signals that went out, with how many seconds ago, plus the ladder steps the robot must use.
        if (action === 'mt5') {
            if (!authorised(req)) return send(res, 401, { error: 'Not allowed.' });
            const minutes = Math.min(720, Math.max(1, Number(req.query && req.query.minutes) || 30));
            const names = String((req.query && req.query.markets) || '').split(',').map(x => x.trim()).filter(Boolean);
            const rows = await sql`SELECT key, symbol_name, side, tf, entry, take_profit, entry_time, status, created_at FROM smc_trades ORDER BY entry_time DESC LIMIT 60`;
            const nowSec = Math.floor(Date.now() / 1000);
            const signals = [];
            for (const r of rows || []) {
                // how old the signal is = time since the alert was saved (the entry time is when price touched, which can be minutes earlier)
                let t = savedAtSeconds(r.created_at) || Number(r.entry_time);
                if (t > 1e12) t = Math.floor(t / 1000);
                const age = nowSec - t;
                if (age > minutes * 60 || age < -60) continue;
                if (names.length && !names.includes(r.symbol_name)) continue;
                signals.push({ id: r.key, name: r.symbol_name, side: r.side, entry: Number(r.entry), takeProfit: Number(r.take_profit), ageSeconds: Math.max(0, age), status: r.status });
            }
            return send(res, 200, { now: nowSec, levels: AT.LEVELS, stop: 1, signals });
        }

        // A safe check (it buys nothing): for every saved account, would a signal be traded right now, and can the server sign in to Deriv?
        //   /api/auto-trade?action=check&key=<SIGNALS_SECRET>&name=US%20500&side=BUY
        if (action === 'check') {
            if (!authorised(req)) return send(res, 401, { error: 'Not allowed.' });
            const name = String((req.query && req.query.name) || 'US 500');
            const side = String((req.query && req.query.side) || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
            const now = Date.now();
            const accounts = [];
            for (const id of await AT.listAccountIds(sql)) {
                const rec = await AT.loadRecord(sql, id);
                if (!rec) continue;
                const row = { account: id, type: rec.accountType, on: !!rec.enabled, groups: (rec.settings && rec.settings.groups) || '(older save: indices)', tradesMarkets: AT.marketsOf(rec), allDay: !!(rec.settings && rec.settings.allDay), stake: rec.settings && rec.settings.stake, tradesToday: rec.tradesToday || 0, openTrades: AT.openTrades(rec).length, note: rec.note || '', lastSkip: rec.lastSkip || null };
                row.wouldTrade = AT.blockReason(rec, { symbol: 'check', side, name }, now) || 'yes';
                if (!rec.enabled) { row.deriv = 'not tested (the account is off)'; accounts.push(row); continue; }
                try {
                    const client = await AT.openSession(rec, now);
                    try {
                        row.deriv = 'sign-in works';
                        // a price check for the same trade (buys nothing): shows whether Deriv accepts the market, the stake and the multiplier
                        const symbol = AT.symbolOfName(name);
                        if (symbol) {
                            const p = AT.buyRequest(rec, { symbol, side }).parameters;
                            try {
                                const pr = await client.send({ proposal: 1, ...p });
                                row.priceCheck = pr && pr.proposal ? 'Deriv accepts it' : 'no answer';
                            } catch (e) {
                                row.priceCheck = `REFUSED: ${e.message}`;
                                // why: is the market open right now, and which multipliers does Deriv offer for it? (buys nothing)
                                try {
                                    const sy = await client.send({ active_symbols: 'brief' });
                                    const m = (sy.active_symbols || []).find(x => (x.underlying_symbol || x.symbol) === symbol);
                                    row.marketOpen = m ? (Number(m.exchange_is_open) === 1 ? 'yes' : 'NO, closed right now') : 'not in the list';
                                } catch (e2) { row.marketOpen = `unknown (${e2.message})`; }
                                // try other multipliers, with and without the stop loss (each is only a price request, nothing is bought)
                                try {
                                    const base = AT.buyRequest(rec, { symbol, side }).parameters;
                                    const ok = [];
                                    for (const mx of [10, 20, 50, 100, 200, 300, 400, 500]) {
                                        for (const withSl of [true, false]) {
                                            const q = { ...base, multiplier: mx };
                                            if (!withSl) delete q.limit_order;
                                            else if (!base.limit_order) continue;
                                            try { const r2 = await client.send({ proposal: 1, ...q }); if (r2 && r2.proposal) ok.push(`x${mx}${withSl ? '+stop' : ''}`); } catch (e4) { /* refused */ }
                                        }
                                    }
                                    row.accepted = ok.length ? ok.join(', ') : 'none of x10..x500 (with or without stop loss)';
                                } catch (e5) { row.accepted = `unknown (${e5.message})`; }
                                try {
                                    const cf = await client.send({ contracts_for: symbol });
                                    const mult = ((cf.contracts_for && cf.contracts_for.available) || []).filter(c => c.contract_category === 'multiplier');
                                    row.multipliersOffered = mult.length ? mult.map(c => `${c.contract_type}: ${JSON.stringify(c.multiplier_range)}`).slice(0, 2).join(' | ') : 'none (Deriv offers no multipliers on this market now)';
                                } catch (e3) { row.multipliersOffered = `unknown (${e3.message})`; }
                            }
                        } else row.priceCheck = 'market not offered by Deriv';
                    } finally { try { client.close(); } catch (e) { /* ignore */ } }
                } catch (e) { row.deriv = `FAILED: ${e.message}`; }
                accounts.push(row);
            }
            return send(res, 200, { name, side, checkedAt: new Date(now).toISOString(), accounts });
        }

        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
        const accountId = String(b.accountId || '').trim();
        const accessToken = String(b.accessToken || '');
        const clientId = String(b.clientId || '');
        if (!accountId || !accessToken || !clientId) return send(res, 400, { error: 'Sign in on the site first.' });

        let acc;
        try { acc = await AT.verifyAccount(accessToken, clientId, accountId); } catch (e) { return send(res, 401, { error: e.message }); }
        const existing = await AT.loadRecord(sql, accountId);

        if (action === 'status') return send(res, 200, AT.publicView(existing));

        if (action === 'login') {
            // the page sends the newest login whenever it is open, so a new monthly sign-in reaches the server by itself
            if (existing && existing.enabled) {
                existing.login = AT.encrypt({ access_token: accessToken, refresh_token: b.refreshToken ? String(b.refreshToken) : '', expires_at: Number(b.expiresAt) || 0 });
                await AT.saveRecord(sql, existing);
            }
            return send(res, 200, AT.publicView(existing));
        }

        if (action === 'disable') {
            if (existing) { existing.enabled = false; existing.note = 'Turned off.'; await AT.saveRecord(sql, existing); }
            return send(res, 200, AT.publicView(existing));
        }

        if (action === 'save') {
            if (!AT.FREE_FOR_NOW) return send(res, 402, { error: 'This feature needs a subscription.' });
            if (process.env.AUTO_TRADE_OFF === 'on') return send(res, 503, { error: 'Auto-trade is switched off by the admin.' });
            const rec = existing || { accountId: String(acc.account_id).toUpperCase(), trades: [], tradesToday: 0, lossStreak: 0 };
            rec.accountType = acc.account_type;
            rec.currency = acc.currency;
            rec.clientId = clientId;
            rec.settings = AT.cleanSettings(b.settings || rec.settings || {});
            // always keep the newest login the page sends (a refresh token is stored only when Deriv gave one)
            rec.login = AT.encrypt({ access_token: accessToken, refresh_token: b.refreshToken ? String(b.refreshToken) : '', expires_at: Number(b.expiresAt) || 0 });
            rec.enabled = !!b.enabled;
            if (rec.enabled) { rec.lossStreak = 0; rec.note = ''; }
            await AT.saveRecord(sql, rec);
            return send(res, 200, AT.publicView(rec));
        }

        return send(res, 400, { error: 'Unknown action.' });
    } catch (err) {
        console.error('auto-trade:', err.message);
        return send(res, 500, { error: 'Something went wrong. Try again.' });
    }
};
