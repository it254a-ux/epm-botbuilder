// A quick check (nothing is saved or changed): can this site's server read real index volume from Yahoo Finance?
//   /api/signal-watch?route=volume-check&key=SIGNALS_SECRET
// Reads 5-minute candles of the index futures (ES, NQ, YM) and the ETFs (SPY, QQQ, DIA) and says what came back.
const { authorised } = require('../signals-auth');

const ITEMS = [
    ['US 500', 'ES=F', 'futures'], ['US Tech 100', 'NQ=F', 'futures'], ['Wall Street 30', 'YM=F', 'futures'],
    ['US 500', 'SPY', 'ETF'], ['US Tech 100', 'QQQ', 'ETF'], ['Wall Street 30', 'DIA', 'ETF'],
];

async function one([market, symbol, kind]) {
    const out = { market, symbol, kind };
    for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
        try {
            const r = await fetch(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=5d`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (!r.ok) { out.error = `HTTP ${r.status}`; continue; }
            const j = await r.json();
            const res = j && j.chart && j.chart.result && j.chart.result[0];
            if (!res) { out.error = 'no data'; continue; }
            const ts = res.timestamp || [];
            const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
            const vol = q.volume || [];
            const rows = ts.map((t, i) => ({ t, close: q.close && q.close[i], volume: vol[i] })).filter(x => x.volume !== null && x.volume !== undefined);
            const last = rows.slice(-3).map(x => `${new Date(x.t * 1000).toISOString().slice(5, 16)} close ${x.close && Number(x.close).toFixed(2)} volume ${x.volume}`);
            return { ...out, error: undefined, candles: ts.length, withVolume: rows.length, firstTime: ts[0] && new Date(ts[0] * 1000).toISOString(), lastTime: ts.length && new Date(ts[ts.length - 1] * 1000).toISOString(), last };
        } catch (e) { out.error = e.message; }
    }
    return out;
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (!authorised(req)) { res.status(401).json({ error: 'Unauthorised' }); return; }
    res.status(200).json({ checked: await Promise.all(ITEMS.map(one)) });
};
