// Read-only test (nothing is saved or changed): did the signals that came with high futures volume do better than the others?
//   /api/signal-watch?route=volume-backtest&key=SIGNALS_SECRET
// For every finished US index signal it reads the 5-minute futures volume (ES, NQ, YM) just before the entry and compares it with the usual volume.
const { authorised } = require('../signals-auth');
const { getDb } = require('../db');
const { relVolume: rel5 } = require('../volume-note');

const FUT = { 'US 500': 'ES=F', 'US Tech 100': 'NQ=F', 'Wall Street 30': 'YM=F', 'Gold/USD': 'GC=F', 'AUD/USD': '6A=F', 'GBP/USD': '6B=F', 'EUR/USD': '6E=F' };
// ?group=indices (default) | partly (AUD/USD, GBP/USD, EUR/USD) | gold
const GROUPS = { indices: ['US 500', 'US Tech 100', 'Wall Street 30'], partly: ['AUD/USD', 'GBP/USD', 'EUR/USD'], gold: ['Gold/USD'] };

async function candles(symbol) {
    for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
        try {
            const r = await fetch(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1mo`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (!r.ok) continue;
            const j = await r.json();
            const res = j.chart.result[0];
            const q = res.indicators.quote[0];
            return res.timestamp.map((t, i) => ({ t, v: q.volume[i] || 0 }));
        } catch (e) { /* try the next host */ }
    }
    return [];
}

const relVolume = rel5;

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (!authorised(req)) { res.status(401).json({ error: 'Unauthorised' }); return; }
    try {
        const sql = getDb();
        // signals saved from now on carry their own volume reading (rel_volume); older index signals are worked out from the futures candles
        const names = GROUPS[(req.query || {}).group] || GROUPS.indices;
        const [n1, n2 = n1, n3 = n1] = names;
        let rows;
        try { rows = await sql`SELECT symbol_name, side, entry_time, status, ladder_x, tp_multiple, rel_volume FROM smc_trades WHERE symbol_name IN (${n1}, ${n2}, ${n3}) ORDER BY entry_time`; } catch (e) {
            rows = await sql`SELECT symbol_name, side, entry_time, status, ladder_x, tp_multiple FROM smc_trades WHERE symbol_name IN (${n1}, ${n2}, ${n3}) ORDER BY entry_time`;
        }
        const data = {};
        for (const name of names) data[name] = await candles(FUT[name]);
        const list = [];
        for (const r of rows) {
            if (!['hit_tp', 'stopped', 'expired'].includes(r.status)) continue;
            const rel = r.rel_volume !== null && r.rel_volume !== undefined ? Number(r.rel_volume) : relVolume(data[r.symbol_name] || [], Number(r.entry_time));
            const fixed = r.status === 'hit_tp' ? Number(r.tp_multiple) : r.status === 'stopped' ? -1 : 0;
            list.push({ market: r.symbol_name, side: r.side, entry: new Date(Number(r.entry_time) * 1000).toISOString().slice(0, 16), result: r.status === 'hit_tp' ? 'hit' : r.status, fixed, ladder: r.ladder_x === null || r.ladder_x === undefined ? null : Number(r.ladder_x), relVolume: rel });
        }
        const groups = { 'high volume (1.2x usual or more)': [], 'normal (0.8x to 1.2x)': [], 'low (under 0.8x)': [], 'no volume reading': [] };
        for (const x of list) {
            const g = x.relVolume === null ? 'no volume reading' : x.relVolume >= 1.2 ? 'high volume (1.2x usual or more)' : x.relVolume >= 0.8 ? 'normal (0.8x to 1.2x)' : 'low (under 0.8x)';
            groups[g].push(x);
        }
        const summary = Object.fromEntries(Object.entries(groups).map(([g, a]) => [g, { signals: a.length, hit: a.filter(x => x.result === 'hit').length, stopped: a.filter(x => x.result === 'stopped').length, expired: a.filter(x => x.result === 'expired').length, fixedTotal: Math.round(a.reduce((s, x) => s + x.fixed, 0) * 100) / 100, ladderTotal: Math.round(a.reduce((s, x) => s + (x.ladder === null ? x.fixed : x.ladder), 0) * 100) / 100 }]));
        res.status(200).json({ signals: list.length, summary, list });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
};
