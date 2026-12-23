// Chart pictures for the signals of your MT5 robot (EpmSmartMoneySignals2).
// The robot sends the candles itself (the site has no price feed for those markets), so nothing is downloaded here.
//   candles: [[time_gmt, open, high, low, close], ...] oldest first
// buildMt5Svg() is pure (data in, SVG text out); renderMt5Png() turns it into a PNG with the shared renderer.
const { svgToPng } = require('./signal-chart');
const { px } = require('./engine');

const W = 862;
const H = 560;
const PLOT = { x0: 20, x1: 740, y0: 92, y1: 520 };
const C = {
    bg: '#151a24', grid: '#1f2634', text: '#d1d4dc', dim: '#8a8f9c', up: '#2ebd6b', down: '#ef5350',
    zone: '#f0883e', entry: '#3b82f6', sl: '#ef4444', tp: '#22c55e', bos: '#22d3ee', gold: '#fbbf24',
};
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pad2 = n => String(n).padStart(2, '0');
const hhmm = t => `${pad2(new Date(t * 1000).getUTCHours())}:${pad2(new Date(t * 1000).getUTCMinutes())}`;
const TF = { 60: 'M1', 300: 'M5', 900: 'M15', 1800: 'M30', 3600: 'H1', 14400: 'H4' };

/**
 * @param {object} a
 * @param {Array}  a.candles
 * @param {object} a.sig    { name, side, entry, stop, target, tf }
 * @param {object} [a.plan] { zoneTop, zoneBottom, zoneStart, bosLevel, bosFrom, bosTo, liq, sweep, sweepTime }  (0 = none)
 * @param {object} [a.event] { title, color, price, time, lockPrice }  a result: marker on the candle, lock line
 * @param {number} [a.signalTime] GMT seconds: the candle where the signal started (marked with a thin line)
 */
function buildMt5Svg({ candles, sig, plan = {}, event = null, signalTime = 0 }) {
    const shown = (candles || []).filter(c => Array.isArray(c) && c.length >= 5).slice(-110);
    if (!shown.length) throw new Error('No candles to draw');
    const N = shown.length;
    const slot = (PLOT.x1 - PLOT.x0) / Math.max(N, 30);
    const body = Math.max(2, Math.min(10, slot * 0.62));
    const buy = sig.side === 'BUY';
    const levels = [sig.entry, sig.stop, sig.target];
    if (event && event.lockPrice) levels.push(event.lockPrice);
    if (plan.zoneTop && plan.zoneBottom) levels.push(plan.zoneTop, plan.zoneBottom);
    let lo = Math.min(...shown.map(c => c[3]), ...levels);
    let hi = Math.max(...shown.map(c => c[2]), ...levels);
    const span = hi - lo || 1;
    hi += span * 0.06; lo -= span * 0.06;
    const y = p => PLOT.y0 + ((hi - p) / (hi - lo)) * (PLOT.y1 - PLOT.y0);
    const x = i => PLOT.x0 + slot * (i + 0.5);
    const idxOf = t => {
        let k = 0;
        for (let i = 0; i < N; i++) if (shown[i][0] <= t) k = i;
        return k;
    };
    const dec = Math.min(6, Math.max(0, (px(sig.entry).split('.')[1] || '').length));
    const pr = p => Number(p).toFixed(dec);
    const sideCol = buy ? C.tp : C.sl;
    const o = [];
    o.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
    o.push(`<rect width="${W}" height="${H}" fill="${C.bg}"/>`);
    // header
    o.push(`<rect x="20" y="16" width="${event ? 0 : 74}" height="34" rx="6" fill="${sideCol}"/>`);
    if (event) {
        o.push(`<text x="20" y="38" font-size="24" font-weight="bold" fill="${event.color}">${esc(event.title)}</text>`);
        o.push(`<text x="20" y="66" font-size="16" fill="${C.text}">${esc(sig.name)} · ${buy ? 'BUY' : 'SELL'} · ${TF[sig.tf] || ''} setup · ${N} candles</text>`);
    } else {
        o.push(`<text x="57" y="40" font-size="18" font-weight="bold" fill="#0b0f14" text-anchor="middle">${buy ? 'BUY' : 'SELL'}</text>`);
        o.push(`<text x="106" y="38" font-size="22" font-weight="bold" fill="${C.text}">${esc(sig.name)} · ${TF[sig.tf] || ''}</text>`);
        o.push(`<text x="106" y="64" font-size="14" fill="${C.dim}">Smart Money setup</text>`);
    }
    // grid
    for (let k = 0; k <= 4; k++) {
        const p = lo + ((hi - lo) * k) / 4;
        o.push(`<line x1="${PLOT.x0}" x2="${PLOT.x1}" y1="${y(p).toFixed(1)}" y2="${y(p).toFixed(1)}" stroke="${C.grid}"/>`);
        o.push(`<text x="${PLOT.x1 + 8}" y="${(y(p) + 4).toFixed(1)}" font-size="11" fill="${C.dim}">${pr(p)}</text>`);
    }
    // the zone (order block) from where it began to the right edge
    if (plan.zoneTop && plan.zoneBottom) {
        const zi = plan.zoneStart ? idxOf(plan.zoneStart) : 0;
        const zx = plan.zoneStart && plan.zoneStart >= shown[0][0] ? x(zi) - slot / 2 : PLOT.x0;
        o.push(`<rect x="${zx.toFixed(1)}" y="${y(plan.zoneTop).toFixed(1)}" width="${(PLOT.x1 - zx).toFixed(1)}" height="${Math.max(2, y(plan.zoneBottom) - y(plan.zoneTop)).toFixed(1)}" fill="${C.zone}" fill-opacity="0.2" stroke="${C.zone}" stroke-width="1"/>`);
        o.push(`<text x="${(zx + 6).toFixed(1)}" y="${(y(plan.zoneTop) - 5).toFixed(1)}" font-size="12" font-weight="bold" fill="${C.zone}">ZONE</text>`);
    }
    // break of structure
    if (plan.bosLevel) {
        const b0 = plan.bosFrom && plan.bosFrom >= shown[0][0] ? x(idxOf(plan.bosFrom)) : PLOT.x0;
        const b1 = plan.bosTo && plan.bosTo >= shown[0][0] ? x(idxOf(plan.bosTo)) : x(N - 1);
        o.push(`<line x1="${b0.toFixed(1)}" x2="${b1.toFixed(1)}" y1="${y(plan.bosLevel).toFixed(1)}" y2="${y(plan.bosLevel).toFixed(1)}" stroke="${C.bos}" stroke-width="1.4" stroke-dasharray="3 4"/>`);
        o.push(`<text x="${((b0 + b1) / 2).toFixed(1)}" y="${(y(plan.bosLevel) - 5).toFixed(1)}" font-size="12" font-weight="bold" fill="${C.bos}" text-anchor="middle">BOS</text>`);
    }
    // candles
    shown.forEach((c, i) => {
        const col = c[4] >= c[1] ? C.up : C.down;
        const top = y(Math.max(c[1], c[4]));
        const h = Math.max(1, Math.abs(y(c[1]) - y(c[4])));
        o.push(`<line x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${y(c[2]).toFixed(1)}" y2="${y(c[3]).toFixed(1)}" stroke="${col}" stroke-width="1"/>`);
        o.push(`<rect x="${(x(i) - body / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${body.toFixed(1)}" height="${h.toFixed(1)}" fill="${col}"/>`);
    });
    // where the signal began
    if (signalTime && signalTime >= shown[0][0]) {
        const sx = x(idxOf(signalTime));
        o.push(`<line x1="${sx.toFixed(1)}" x2="${sx.toFixed(1)}" y1="${PLOT.y0}" y2="${PLOT.y1}" stroke="${C.entry}" stroke-width="1" stroke-dasharray="2 4" opacity="0.7"/>`);
    }
    // entry / stop / target: boxes from the signal candle to the right edge
    const eIdx = signalTime && signalTime >= shown[0][0] ? idxOf(signalTime) : Math.max(0, N - 1);
    const bx0 = x(eIdx) - slot / 2;
    const yE = y(sig.entry), yS = y(sig.stop), yT = y(sig.target);
    o.push(`<rect x="${bx0.toFixed(1)}" y="${Math.min(yE, yT).toFixed(1)}" width="${(PLOT.x1 - bx0).toFixed(1)}" height="${Math.abs(yT - yE).toFixed(1)}" fill="${C.tp}" fill-opacity="0.12"/>`);
    o.push(`<rect x="${bx0.toFixed(1)}" y="${Math.min(yE, yS).toFixed(1)}" width="${(PLOT.x1 - bx0).toFixed(1)}" height="${Math.abs(yS - yE).toFixed(1)}" fill="${C.sl}" fill-opacity="0.15"/>`);
    const tag = (yy, col, label, value) => {
        o.push(`<line x1="${bx0.toFixed(1)}" x2="${PLOT.x1}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" stroke="${col}" stroke-width="1.6"/>`);
        o.push(`<rect x="${PLOT.x1 + 2}" y="${(yy - 10).toFixed(1)}" width="${W - PLOT.x1 - 8}" height="20" rx="3" fill="${col}"/>`);
        o.push(`<text x="${PLOT.x1 + 7}" y="${(yy + 5).toFixed(1)}" font-size="12" font-weight="bold" fill="#0b0f14">${esc(value)}</text>`);
        o.push(`<text x="${(PLOT.x1 - 6)}" y="${(yy - 5).toFixed(1)}" font-size="11" font-weight="bold" fill="${col}" text-anchor="end">${label}</text>`);
    };
    tag(yT, C.tp, 'TAKE PROFIT', pr(sig.target));
    tag(yE, C.entry, 'ENTRY', pr(sig.entry));
    tag(yS, C.sl, 'STOP LOSS', pr(sig.stop));
    // result: the locked-profit line and the marker where it happened
    if (event) {
        if (event.lockPrice) {
            const yl = y(event.lockPrice);
            o.push(`<line x1="${bx0.toFixed(1)}" x2="${PLOT.x1}" y1="${yl.toFixed(1)}" y2="${yl.toFixed(1)}" stroke="${C.gold}" stroke-width="1.6" stroke-dasharray="6 4"/>`);
            o.push(`<text x="${(PLOT.x1 - 6)}" y="${(yl - 5).toFixed(1)}" font-size="11" font-weight="bold" fill="${C.gold}" text-anchor="end">${esc(event.lockLabel || 'LOCKED')}</text>`);
        }
        const k = idxOf(event.time || shown[N - 1][0]);
        const mx = x(k);
        const my = y(event.price || shown[k][4]);
        o.push(`<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" fill="none" stroke="${event.color}" stroke-width="3"/>`);
        o.push(`<text x="${mx.toFixed(1)}" y="${(PLOT.y1 + 22).toFixed(1)}" font-size="12" font-weight="bold" fill="${event.color}" text-anchor="middle">${esc(hhmm(shown[k][0]))}</text>`);
    }
    o.push(`<text x="20" y="${H - 14}" font-size="12" fill="${C.dim}">Times in GMT · Signals only, not financial advice</text>`);
    o.push(`<text x="${W - 14}" y="${H - 14}" font-size="12" fill="${C.dim}" text-anchor="end">Executive Prime Markets</text>`);
    o.push('</svg>');
    return o.join('\n');
}

function renderMt5Png(input) {
    return svgToPng(buildMt5Svg(input));
}

module.exports = { buildMt5Svg, renderMt5Png };
