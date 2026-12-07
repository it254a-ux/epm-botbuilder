// Read-only test (nothing is saved or changed): did the signals that came with high futures volume do better than the others?
//   /api/signal-watch?route=volume-backtest&key=SIGNALS_SECRET
// For every finished US index signal it reads the 5-minute futures volume (ES, NQ, YM) just before the entry and compares it with the usual volume.
const { authorised } = require('../signals-auth');
const { getDb } = require('../db');

const FUT = { 'US 500': 'ES=F', 'US Tech 100': 'NQ=F', 'Wall Street 30': 'YM=F' };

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

/** Volume of the last 3 closed 5-minute candles before `entry`, divided by the usual volume (average of the 36 candles before those). */
function relVolume(list, entry) {
    let i = -1;
    for (let k = list.length - 1; k >= 0; k--) if (list[k].t + 300 <= entry) { i = k; break; }
    if (i < 40 || entry - list[i].t > 1800) return null;
    const now = (list[i].v + list[i - 1].v + list[i - 2].v) / 3;
    const base = list.slice(i - 38, i - 2).reduce((s, x) => s + x.v, 0) / 36;
    return base > 0 ? Math.round((now / base) * 100) / 100 : null;
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (!authorised(req)) { res.status(401).json({ error: 'Unauthorised' }); return; }
    try {
        const sql = getDb();
        const rows = await sql`SELECT symbol_name, side, entry_time, status, ladder_x FROM smc_trades WHERE symbol_name IN ('US 500','US Tech 100','Wall Street 30') ORDER BY entry_time`;
        const data = {};
        for (const [name, sym] of Object.entries(FUT)) data[name] = await candles(sym);
        const list = [];
        for (const r of rows) {
            if (r.status !== 'hit_tp' && r.status !== 'stopped') continue;
            const rel = relVolume(data[r.symbol_name] || [], Number(r.entry_time));
            list.push({ market: r.symbol_name, side: r.side, entry: new Date(Number(r.entry_time) * 1000).toISOString().slice(0, 16), result: r.status === 'hit_tp' ? 'hit' : 'stopped', ladder: r.ladder_x === null || r.ladder_x === undefined ? null : Number(r.ladder_x), relVolume: rel });
        }
        const groups = { 'high volume (1.2x usual or more)': [], 'normal (0.8x to 1.2x)': [], 'low (under 0.8x)': [], 'no volume reading': [] };
        for (const x of list) {
            const g = x.relVolume === null ? 'no volume reading' : x.relVolume >= 1.2 ? 'high volume (1.2x usual or more)' : x.relVolume >= 0.8 ? 'normal (0.8x to 1.2x)' : 'low (under 0.8x)';
            groups[g].push(x);
        }
        const summary = Object.fromEntries(Object.entries(groups).map(([g, a]) => [g, { signals: a.length, hit: a.filter(x => x.result === 'hit').length, stopped: a.filter(x => x.result === 'stopped').length, ladderTotal: Math.round(a.reduce((s, x) => s + (x.ladder === null ? (x.result === 'stopped' ? -1 : 0.35) : x.ladder), 0) * 100) / 100 }]));
        res.status(200).json({ signals: list.length, summary, list });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
};
