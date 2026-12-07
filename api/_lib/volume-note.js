// Saves how busy the market was when a signal came (volume vs usual), only to LOOK AT later. Nothing reads it to decide anything:
// it never changes, delays or blocks a signal or an auto-trade. Any failure is ignored.
//   US indices, gold and AUD/GBP/EUR: futures volume from Yahoo (ES, NQ, YM, GC, 6A, 6B, 6E).  BTC / ETH: real traded volume from Binance.
const FUTURES = { 'US 500': 'ES=F', 'US Tech 100': 'NQ=F', 'Wall Street 30': 'YM=F', 'Gold/USD': 'GC=F', 'AUD/USD': '6A=F', 'GBP/USD': '6B=F', 'EUR/USD': '6E=F' };
const BINANCE = { 'BTC/USD': 'BTCUSDT', 'ETH/USD': 'ETHUSDT' };

/** Volume of the last 3 closed 5-minute candles before `entry`, divided by the usual volume (average of the 36 candles before those). */
function relVolume(list, entry) {
    let i = -1;
    for (let k = list.length - 1; k >= 0; k--) if (list[k].t + 300 <= entry) { i = k; break; }
    if (i < 40 || entry - list[i].t > 1800) return null;
    const now = (list[i].v + list[i - 1].v + list[i - 2].v) / 3;
    const base = list.slice(i - 38, i - 2).reduce((s, x) => s + x.v, 0) / 36;
    return base > 0 ? Math.round((now / base) * 100) / 100 : null;
}

async function yahoo(symbol) {
    for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
        try {
            const r = await fetch(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=2d`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (!r.ok) continue;
            const res = (await r.json()).chart.result[0];
            const q = res.indicators.quote[0];
            return res.timestamp.map((t, i) => ({ t, v: q.volume[i] || 0 }));
        } catch (e) { /* next host */ }
    }
    return [];
}

async function binance(symbol) {
    for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
        try {
            const r = await fetch(`${host}/api/v3/klines?symbol=${symbol}&interval=5m&limit=80`);
            if (!r.ok) continue;
            return (await r.json()).map(k => ({ t: Math.floor(Number(k[0]) / 1000), v: Number(k[5]) }));
        } catch (e) { /* next host */ }
    }
    return [];
}

/** The volume reading for a signal, or null. */
async function readVolume(symbolName, entryTime) {
    const list = FUTURES[symbolName] ? await yahoo(FUTURES[symbolName]) : BINANCE[symbolName] ? await binance(BINANCE[symbolName]) : null;
    return list ? relVolume(list, Number(entryTime)) : null;
}

/** Saves the reading on the trade row. Never throws; gives up after 5 seconds. */
async function saveVolume(sql, key, symbolName, entryTime) {
    try {
        if (!FUTURES[symbolName] && !BINANCE[symbolName]) return null;
        const rel = await Promise.race([readVolume(symbolName, entryTime), new Promise(resolve => setTimeout(() => resolve(null), 5000))]);
        if (rel === null || rel === undefined) return null;
        await sql`UPDATE smc_trades SET rel_volume = ${rel} WHERE key = ${key}`;
        return rel;
    } catch (e) {
        console.error('volume-note: not saved:', e.message);
        return null;
    }
}

module.exports = { relVolume, readVolume, saveVolume };
