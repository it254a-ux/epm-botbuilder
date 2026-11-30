// Picture for the "TAKE PROFIT HIT" message: the 1-minute candles from just before the entry to the take profit,
// with the entry price, the take profit price and a marker on the candle where the take profit was reached.
const { svgToPng } = require('./signal-chart');
const { px } = require('./engine');

const W = 862;
const H = 560;
const PLOT = { x0: 20, x1: 735, y0: 80, y1: 500 };
const C = { bg: '#151a24', grid: '#1f2634', text: '#d1d4dc', dim: '#8a8f9c', up: '#2ebd6b', down: '#ef5350', entry: '#3b82f6', tp: '#22c55e' };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pad2 = n => String(n).padStart(2, '0');
const hhmm = t => `${pad2(new Date(t * 1000).getUTCHours())}:${pad2(new Date(t * 1000).getUTCMinutes())}`;

/** @param {{candles:Array, trade:object, hitTime:number}} input  trade: { symbolName, side, entry, takeProfit, tpMultiple, entryTime } */
function buildTpHitSvg({ candles, trade: t, hitTime }) {
    const before = candles.filter(c => c.time <= t.entryTime).slice(-8);
    const after = candles.filter(c => c.time > t.entryTime && c.time <= hitTime + 120).slice(-110);
    const shown = [...before, ...after];
    if (!shown.length) throw new Error('No candles to draw');
    const N = shown.length;
    const slot = (PLOT.x1 - PLOT.x0) / Math.max(N, 20);
    const body = Math.max(2, Math.min(9, slot * 0.6));
    let lo = Math.min(...shown.map(c => c.low), t.entry, t.takeProfit);
    let hi = Math.max(...shown.map(c => c.high), t.entry, t.takeProfit);
    const span = hi - lo || 1;
    hi += span * 0.1; lo -= span * 0.1;
    const y = p => PLOT.y0 + ((hi - p) / (hi - lo)) * (PLOT.y1 - PLOT.y0);
    const x = i => PLOT.x0 + slot * (i + 0.5);
    const dec = Math.min(6, Math.max(2, (px(t.entry).split('.')[1] || '').length));
    const pr = p => Number(p).toFixed(dec);
    const sell = t.side !== 'BUY';
    const o = [];
    o.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
    o.push(`<rect width="${W}" height="${H}" fill="${C.bg}"/>`);
    o.push(`<text x="20" y="34" font-size="22" font-weight="bold" fill="${C.tp}">TAKE PROFIT HIT</text>`);
    o.push(`<text x="20" y="62" font-size="16" fill="${C.text}">${esc(t.symbolName)} · ${sell ? 'SELL' : 'BUY'} · ${t.tpMultiple}× stake · 1-minute candles</text>`);
    for (let k = 0; k <= 4; k++) {
        const p = lo + ((hi - lo) * k) / 4;
        o.push(`<line x1="${PLOT.x0}" x2="${PLOT.x1}" y1="${y(p)}" y2="${y(p)}" stroke="${C.grid}"/>`);
        o.push(`<text x="${PLOT.x1 + 8}" y="${y(p) + 4}" font-size="12" fill="${C.dim}">${pr(p)}</text>`);
    }
    shown.forEach((c, i) => {
        const col = c.close >= c.open ? C.up : C.down;
        const top = y(Math.max(c.open, c.close));
        const h = Math.max(1, Math.abs(y(c.open) - y(c.close)));
        o.push(`<line x1="${x(i)}" x2="${x(i)}" y1="${y(c.high)}" y2="${y(c.low)}" stroke="${col}" stroke-width="1"/>`);
        o.push(`<rect x="${x(i) - body / 2}" y="${top}" width="${body}" height="${h}" fill="${col}"/>`);
    });
    o.push(`<line x1="${PLOT.x0}" x2="${PLOT.x1}" y1="${y(t.entry)}" y2="${y(t.entry)}" stroke="${C.entry}" stroke-width="1.5" stroke-dasharray="6 4"/>`);
    o.push(`<text x="${PLOT.x1 + 8}" y="${y(t.entry) - 6}" font-size="13" font-weight="bold" fill="${C.entry}">ENTRY</text>`);
    o.push(`<text x="${PLOT.x1 + 8}" y="${y(t.entry) + 10}" font-size="12" fill="${C.entry}">${pr(t.entry)}</text>`);
    o.push(`<line x1="${PLOT.x0}" x2="${PLOT.x1}" y1="${y(t.takeProfit)}" y2="${y(t.takeProfit)}" stroke="${C.tp}" stroke-width="1.5"/>`);
    o.push(`<text x="${PLOT.x1 + 8}" y="${y(t.takeProfit) - 6}" font-size="13" font-weight="bold" fill="${C.tp}">TAKE PROFIT</text>`);
    o.push(`<text x="${PLOT.x1 + 8}" y="${y(t.takeProfit) + 10}" font-size="12" fill="${C.tp}">${pr(t.takeProfit)}</text>`);
    // marker on the candle where the take profit was reached
    let hi_i = shown.findIndex(c => c.time >= hitTime);
    if (hi_i < 0) hi_i = N - 1;
    const hx = x(hi_i), hy = y(t.takeProfit);
    o.push(`<circle cx="${hx}" cy="${hy}" r="11" fill="none" stroke="#fff" stroke-width="2.5"/>`);
    o.push(`<text x="${Math.min(hx, PLOT.x1 - 70)}" y="${hy + (sell ? -20 : 32)}" font-size="14" font-weight="bold" fill="#fff" text-anchor="middle">TP HIT ${hhmm(hitTime)}</text>`);
    const ei = shown.findIndex(c => c.time > t.entryTime);
    if (ei >= 0) o.push(`<text x="${x(Math.max(0, ei - 1))}" y="${PLOT.y1 + 24}" font-size="12" fill="${C.entry}" text-anchor="middle">entry ${hhmm(t.entryTime)}</text>`);
    o.push(`<text x="18" y="${H - 12}" font-size="12" fill="${C.dim}">Times in GMT · Signals only, not financial advice</text>`);
    o.push(`<text x="${W - 18}" y="${H - 12}" font-size="12" fill="${C.dim}" text-anchor="end">Executive Prime Markets</text>`);
    o.push('</svg>');
    return o.join('\n');
}

function renderTpHitPng(input) {
    return svgToPng(buildTpHitSvg(input));
}

module.exports = { buildTpHitSvg, renderTpHitPng };
