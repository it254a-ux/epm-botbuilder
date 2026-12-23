// Admin API for the watchlist (used by /signals-admin.html). Protected by SIGNALS_SECRET.
//
//   GET   -> every market Deriv offers, with open/closed and whether it is switched on
//   POST  -> body { "symbols": { "frxEURUSD": true, "frxGBPUSD": false, ... } } saves the switches
const { getDb } = require('../db');
const deriv = require('../deriv');
const core = require('../signals-core');
const store = require('../signals-store');
const { authorised } = require('../signals-auth');

const SYMBOL_OK = /^[A-Za-z0-9_]{1,40}$/;
const MAX_ENTRIES = 500;

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'POST') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }
    if (!authorised(req)) {
        res.status(401).json({ error: 'Unauthorised' });
        return;
    }

    try {
        const sql = getDb();
        await store.ensureTables(sql);

        if (req.method === 'POST') {
            let body = req.body;
            if (typeof body === 'string') {
                try { body = JSON.parse(body); } catch (e) { body = null; }
            }
            // The admin page can hand over the market list it fetched itself (when the server's own request is refused by Deriv).
            if (body && Array.isArray(body.markets)) {
                const slim = body.markets.filter(x => x && typeof x.underlying_symbol === 'string' && SYMBOL_OK.test(x.underlying_symbol)).slice(0, 1500).map(x => ({
                    underlying_symbol: x.underlying_symbol, underlying_symbol_name: String(x.underlying_symbol_name || '').slice(0, 80), market: String(x.market || '').slice(0, 40),
                    market_display_name: String(x.market_display_name || '').slice(0, 60), submarket_display_name: String(x.submarket_display_name || '').slice(0, 60),
                    exchange_is_open: x.exchange_is_open === 0 ? 0 : 1, is_trading_suspended: x.is_trading_suspended === 1 ? 1 : 0,
                }));
                if (!slim.length) { res.status(400).json({ error: 'No markets in the list' }); return; }
                await sql`CREATE TABLE IF NOT EXISTS app_cache (key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
                const v = JSON.stringify(slim);
                await sql`INSERT INTO app_cache (key, value) VALUES ('active_symbols', ${v}) ON CONFLICT (key) DO UPDATE SET value = ${v}, updated_at = now()`;
                res.status(200).json({ ok: true, saved: slim.length });
                return;
            }
            const map = body && body.symbols;
            if (!map || typeof map !== 'object' || Array.isArray(map)) {
                res.status(400).json({ error: 'Send {"symbols": {"frxEURUSD": true, ...}}' });
                return;
            }
            const entries = Object.entries(map);
            if (entries.length === 0 || entries.length > MAX_ENTRIES || entries.some(([s, v]) => !SYMBOL_OK.test(s) || typeof v !== 'boolean')) {
                res.status(400).json({ error: `Between 1 and ${MAX_ENTRIES} markets, each true or false` });
                return;
            }
            await store.setWatchlist(sql, entries);
            const rows = await store.getWatchlist(sql);
            res.status(200).json({ ok: true, saved: entries.length, enabled: rows.filter(r => r.enabled).length });
            return;
        }

        // GET
        const rows = await store.getWatchlist(sql);
        const fromEnv = rows.length === 0;
        const on = new Set(fromEnv ? core.readConfig().symbols : rows.filter(r => r.enabled).map(r => r.symbol));

        // The market list is kept in the database for 6 hours (Deriv answers 429 "too many requests" when it is asked too often,
        // and a fresh server copy has no memory). Deriv is only asked when that copy is old, and an old copy is used if Deriv refuses.
        let active = [];
        let derivError = null;
        let cached = null;
        try {
            await sql`CREATE TABLE IF NOT EXISTS app_cache (key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
            const r = (await sql`SELECT value, updated_at FROM app_cache WHERE key = 'active_symbols' LIMIT 1`)[0];
            if (r) cached = { list: JSON.parse(r.value), at: new Date(r.updated_at).getTime() };
        } catch (e) { cached = null; }
        if (cached && cached.list.length && Date.now() - cached.at < 6 * 3600 * 1000) {
            active = cached.list;
        } else {
            for (let attempt = 0; attempt < 3 && !active.length; attempt++) {
                if (attempt) await new Promise(r => setTimeout(r, attempt * 1200));
                let client = null;
                try {
                    client = await deriv.connect();
                    active = await deriv.getActiveSymbols(client);
                    derivError = null;
                } catch (err) {
                    derivError = err.message;
                    if (!/429|Too Many|rate/i.test(String(err.message))) break;
                } finally {
                    if (client) client.close();
                }
            }
            if (active.length) {
                const slim = active.map(x => ({ underlying_symbol: x.underlying_symbol, underlying_symbol_name: x.underlying_symbol_name, market: x.market, market_display_name: x.market_display_name, submarket_display_name: x.submarket_display_name, exchange_is_open: x.exchange_is_open, is_trading_suspended: x.is_trading_suspended }));
                try { await sql`INSERT INTO app_cache (key, value) VALUES ('active_symbols', ${JSON.stringify(slim)}) ON CONFLICT (key) DO UPDATE SET value = ${JSON.stringify(slim)}, updated_at = now()`; } catch (e) { /* ignore */ }
            } else if (cached && cached.list.length) {
                active = cached.list; derivError = null;
            }
        }

        const markets = active.map(s => ({
            symbol: s.underlying_symbol,
            name: s.underlying_symbol_name,
            market: s.market,
            marketName: s.market_display_name || s.market,
            submarket: s.submarket_display_name || '',
            open: s.exchange_is_open !== 0 && s.is_trading_suspended !== 1,
            enabled: on.has(s.underlying_symbol),
        }));
        res.status(200).json({ source: fromEnv ? 'environment' : 'database', enabled: on.size, main: core.readConfig().priority, markets, derivError });
    } catch (err) {
        console.error('signal-admin error:', err.message);
        res.status(500).json({ error: 'Could not complete the request' });
    }
};
