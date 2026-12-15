// GET /api/signal-waiting
// The Smart Money setups the site is watching right now (market, chart, side, entry, stop, target, zone).
// Read by the MT5 signal robot (EpmSmartMoneySignals2) so it can match its own signals against the site's.
// PROTECTED: needs the same key as the other signal endpoints (SIGNALS_SECRET); without it the answer is 401 and nothing is shown.
const { getDb } = require('../db');
const store = require('../signals-store');
const { authorised } = require('../signals-auth');

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') {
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
        const now = Math.floor(Date.now() / 1000);
        const rows = await store.listSmcWaiting(sql, now, 15 * 60);
        res.status(200).json({
            now,
            setups: rows.map(r => ({
                name: r.symbol_name, tf: Number(r.timeframe), side: r.side,
                entry: Number(r.entry), stop: Number(r.stop_loss), target: Number(r.take_profit),
                zoneTop: r.zone_top == null ? null : Number(r.zone_top), zoneBottom: r.zone_bottom == null ? null : Number(r.zone_bottom),
                stage: r.stage, updated: Number(r.updated_at),
            })),
        });
    } catch (err) {
        console.error('signal-waiting error:', err);
        res.status(500).json({ error: 'Could not load the setups' });
    }
};
