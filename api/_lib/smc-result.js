// Result message for Smart Money alerts: when a trade from an alert reaches its take profit (tpMultiple x the stake,
// for example 0.5 x $10 = $5), one "TAKE PROFIT HIT" message is sent, once. There is no stop loss; if price first moves
// against the entry by a whole stake (1 / multiplier) the Deriv trade would have been closed, so that trade is closed
// quietly and nothing is sent. A trade that reaches neither within SMC_RESULT_HOURS (default 48) is closed quietly too.
const { escapeHtml, gmtStamp } = require('./signals-core');
const { parseStakes } = require('./signal-outcome');

let ready = false;
async function ensureTable(sql) {
    if (ready) return;
    await sql`CREATE TABLE IF NOT EXISTS smc_trades (
        key         TEXT PRIMARY KEY,
        symbol      TEXT NOT NULL,
        symbol_name TEXT NOT NULL,
        side        TEXT NOT NULL,
        tf          INTEGER NOT NULL,
        entry       DOUBLE PRECISION NOT NULL,
        take_profit DOUBLE PRECISION NOT NULL,
        multiplier  DOUBLE PRECISION NOT NULL,
        tp_multiple DOUBLE PRECISION NOT NULL,
        entry_time  BIGINT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'open',
        hit_time    BIGINT,
        result_sent BOOLEAN NOT NULL DEFAULT false,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    // ladder study columns (see ladder-study.js); an old table gets them added, a column that exists is ignored
    for (const col of ['best_x DOUBLE PRECISION', 'worst_x DOUBLE PRECISION', 'best_time BIGINT', 'ladder_x DOUBLE PRECISION', 'ladder_status TEXT', 'ladder_time BIGINT', 'study_done INTEGER', 'ladder75_x DOUBLE PRECISION', 'ladder_v INTEGER', 'ladder_g_x DOUBLE PRECISION', 'rel_volume DOUBLE PRECISION']) {
        try { await sql([`ALTER TABLE smc_trades ADD COLUMN ${col}`]); } catch (e) { /* already there */ }
    }
    ready = true;
}

/** Remember a trade whose alert was just sent (and, when given, the setup behind it, so the result picture can match the alert picture). */
async function recordTrade(sql, t) {
    await ensureTable(sql);
    await sql`INSERT INTO smc_trades (key, symbol, symbol_name, side, tf, entry, take_profit, multiplier, tp_multiple, entry_time)
              VALUES (${t.key}, ${t.symbol}, ${t.symbolName}, ${t.side}, ${t.tf}, ${t.entry}, ${t.takeProfit}, ${t.multiplier}, ${t.tpMultiple}, ${t.entryTime})
              ON CONFLICT (key) DO NOTHING`;
    if (t.plan) {
        try {
            await sql`CREATE TABLE IF NOT EXISTS smc_trade_plans (key TEXT PRIMARY KEY, plan TEXT NOT NULL)`;
            await sql`INSERT INTO smc_trade_plans (key, plan) VALUES (${t.key}, ${JSON.stringify(t.plan)}) ON CONFLICT (key) DO NOTHING`;
        } catch (err) { console.error('smc-result: could not save the setup for the result picture:', err.message); }
    }
}

async function loadPlan(sql, key) {
    try {
        const rows = await sql`SELECT plan FROM smc_trade_plans WHERE key = ${key}`;
        return rows && rows[0] ? JSON.parse(rows[0].plan) : null;
    } catch (e) { return null; }
}

/** Looks at the 1-minute candles after the entry. Returns { status: 'hit_tp'|'stopped'|'expired', time } or null (still open). */
function evaluateTrade(t, m1, now, expirySeconds) {
    const buy = t.side === 'BUY';
    const stopMove = 1 / t.multiplier;
    const stopPrice = buy ? t.entry * (1 - stopMove) : t.entry * (1 + stopMove);
    for (const c of m1) {
        if (c.time <= t.entryTime) continue; // counted from the candle after the entry candle
        const hitTp = buy ? c.high >= t.takeProfit : c.low <= t.takeProfit;
        const hitStop = buy ? c.low <= stopPrice : c.high >= stopPrice;
        if (hitStop) return { status: 'stopped', time: c.time }; // both in one candle counts as the stop (the safe way)
        if (hitTp) return { status: 'hit_tp', time: c.time };
    }
    if (now - t.entryTime > expirySeconds) return { status: 'expired', time: now };
    return null;
}

const money = n => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

function formatTpHit(t, hitTime, { stakes, siteUrl, priority, resultX, endTime } = {}) {
    const sell = t.side !== 'BUY';
    const x = Number.isFinite(resultX) ? resultX : t.tpMultiple; // where the profit ladder closed (the fixed take profit when it is not known)
    const lockPrice = Number(t.entry) * (1 + (sell ? -1 : 1) * (x / Number(t.multiplier || 100)));
    const px = require('./engine').px;
    const closed = endTime || hitTime;
    if (priority) {
        return [
            '🏆 <b>TAKE PROFIT HIT</b>',
            `${sell ? '🔴' : '🟢'} <b>${sell ? 'SELL' : 'BUY'} · ${escapeHtml(t.symbolName)}</b>`,
            `🪜 Ladder closed at <b>+${(Math.round(x * 100) / 100).toFixed(2)}×</b>`,
            '',
            '<blockquote>' + (stakes || [10]).map(s => `💰 ${money(s)} stake → <b>+${money(Math.round(s * x * 100) / 100)}</b>`).join('\n') + '</blockquote>',
            '',
            `🕒 ${gmtStamp(closed)}`,
        ].join('\n');
    }
    const lines = [
        `✅ <b>TAKE PROFIT HIT</b> · ${escapeHtml(t.symbolName)} ${sell ? 'SELL' : 'BUY'}  <i>${t.tf === 300 ? 'M5' : t.tf === 900 ? 'M15' : `${t.tf}s`}</i>`,
        '',
        // when the ladder ran past the first target, the first target price is not shown
        x > t.tpMultiple + 1e-9 ? `🎯 Entry <code>${px(t.entry)}</code>` : `🎯 Entry <code>${px(t.entry)}</code>  ·  ✅ TP <code>${px(t.takeProfit)}</code>`,
        `🪜 Ladder closed at <code>${px(lockPrice)}</code>  (+${(Math.round(x * 100) / 100).toFixed(2)}×)`,
        `🕒 ${gmtStamp(t.entryTime)}  →  ${gmtStamp(closed)}`,
    ];
    if (siteUrl) lines.push('', `🔗 <a href="${escapeHtml(require('./smc-touch').tradeLink(siteUrl, t.symbol, t.side))}">Open ${escapeHtml(t.symbolName)} to trade</a>`);
    lines.push('', '⚠️ Not financial advice.');
    return lines.join('\n');
}

/**
 * Checks every open trade and sends one message for each take profit reached. Plain callbacks, so it can be tested:
 *   getM1(symbol, sinceTime) -> 1-minute candles from about sinceTime until now
 *   send(text)     -> sends the Telegram text (throws if refused; the message is then retried on the next run)
 */
async function checkTrades(sql, { getM1, send, now, stakes, siteUrl, expirySeconds, makePicture }) {
    await ensureTable(sql);
    const touch = require('./smc-touch');
    const isPri = t => touch.isPriority(t.symbolName);
    const btns = t => (isPri(t) ? { buttons: touch.priorityButtons(touch.tradeLink(siteUrl, t.symbol, t.side)) } : undefined);
    const report = { checked: 0, sent: 0, closedQuietly: 0 };
    const open = await sql`SELECT * FROM smc_trades WHERE status = 'open' ORDER BY created_at ASC LIMIT 60`;
    const map = r => ({ key: r.key, symbol: r.symbol, symbolName: r.symbol_name, side: r.side, tf: Number(r.tf), entry: Number(r.entry), takeProfit: Number(r.take_profit), multiplier: Number(r.multiplier), tpMultiple: Number(r.tp_multiple), entryTime: Number(r.entry_time), hitTime: r.hit_time == null ? null : Number(r.hit_time) });
    // the picture is a bonus: if it cannot be drawn the text message still goes out
    const picture = async (t, candles, hitTime) => {
        if (!makePicture) return undefined;
        try { return await makePicture(t, candles, hitTime, await loadPlan(sql, t.key)); } catch (err) { console.error('smc-result: picture failed:', err.message); return undefined; }
    };
    const cache = new Map();
    const oldest = new Map(); // the oldest open entry of each market: only that much history is downloaded
    for (const row of open) oldest.set(row.symbol, Math.min(Number(row.entry_time), oldest.get(row.symbol) ?? Infinity));
    for (const row of open) {
        const t = map(row);
        report.checked++;
        try {
            if (!cache.has(t.symbol)) cache.set(t.symbol, await getM1(t.symbol, oldest.get(t.symbol)));
            const out = evaluateTrade(t, cache.get(t.symbol), now, expirySeconds);
            if (!out) continue;
            // only the run that changes the row from 'open' goes on (two runs at once never send twice)
            const won = await sql`UPDATE smc_trades SET status = ${out.status}, hit_time = ${out.time} WHERE key = ${t.key} AND status = 'open' RETURNING key`;
            if (!won.length) continue;
            if (out.status !== 'hit_tp') {
                report.closedQuietly++;
                continue;
            }
            report.waiting = (report.waiting || 0) + 1; // the take profit message goes out when the ladder has closed (below)
        } catch (err) {
            console.error(`smc-result: could not check ${t.symbol}:`, err.message);
        }
    }
    // take profits whose ladder has not closed yet, and ones whose message Telegram refused: sent once the ladder has closed
    const { study } = require('./ladder-study');
    const waitCap = Number(process.env.SMC_LADDER_WAIT_HOURS || 24) * 3600;
    const pending = await sql`SELECT * FROM smc_trades WHERE status = 'hit_tp' AND result_sent = false ORDER BY hit_time ASC LIMIT 40`;
    const since = new Map();
    for (const row of pending) since.set(row.symbol, Math.min(Number(row.entry_time), since.get(row.symbol) ?? Infinity));
    const pcache = new Map();
    for (const row of pending) {
        const t = map(row);
        try {
            if (!pcache.has(t.symbol)) pcache.set(t.symbol, await getM1(t.symbol, since.get(t.symbol)));
            const m1 = pcache.get(t.symbol);
            const out = study({ side: t.side, entry: t.entry, multiplier: t.multiplier, entryTime: t.entryTime }, m1, now);
            const waited = now - (t.hitTime || now);
            const closed = out.ladderStatus === 'locked';
            // 'stopped' here only means the careful candle order put the bad move first: the take profit price was reached, so the fixed take profit stands
            if (!closed && out.ladderStatus !== 'stopped' && waited < waitCap && !out.complete) { report.waiting = (report.waiting || 0) + 1; continue; }
            const x = closed ? Math.max(out.ladderX, t.tpMultiple) : t.tpMultiple;
            const end = closed && out.ladderTime ? out.ladderTime : t.hitTime;
            await send(formatTpHit(t, t.hitTime, { stakes, siteUrl, priority: isPri(t), resultX: x, endTime: end }), await picture(t, m1, end), btns(t));
            await sql`UPDATE smc_trades SET result_sent = true WHERE key = ${t.key}`;
            report.sent++;
        } catch (err) {
            console.error('smc-result: take profit message failed (retried next run):', err.message);
        }
    }
    return report;
}

function readResultConfig(env = process.env) {
    const hours = Number(env.SMC_RESULT_HOURS || 48);
    return { stakes: parseStakes(env.RESULT_STAKES), expirySeconds: Math.round((Number.isFinite(hours) && hours > 0 ? hours : 48) * 3600) };
}

/**
 * Fills in what the profit ladder would have paid for signals that have not been studied yet (see ladder-study.js).
 * A few markets per run, so a run stays short; the oldest history is read page by page by getM1Back(symbol, sinceSeconds).
 */
async function studyRows(sql, list, m1, now) {
    const { study } = require('./ladder-study');
    let n = 0;
    for (const r of list) {
        const out = study({ side: r.side, entry: Number(r.entry), multiplier: Number(r.multiplier), entryTime: Number(r.entry_time) }, m1, now);
        await sql`UPDATE smc_trades SET best_x = ${out.bestX}, worst_x = ${out.worstX}, best_time = ${out.bestTime}, ladder_x = ${out.ladderX},
                  ladder_status = ${out.ladderStatus}, ladder_time = ${out.ladderTime}, ladder75_x = ${out.ladder75.ladderX}, ladder_g_x = ${out.early.ladderX}, study_done = ${out.complete ? 1 : 0}, ladder_v = 7 WHERE key = ${r.key}`;
        n++;
    }
    return n;
}

/** What still needs studying, one line per market with the oldest entry: the admin page fetches those prices itself. */
async function studyTodo(sql, now) {
    await ensureTable(sql);
    const rows = await sql`SELECT symbol, entry_time FROM smc_trades WHERE (study_done IS NULL OR study_done = 0 OR ladder75_x IS NULL OR ladder_v IS NULL OR ladder_v < 7 OR ladder_g_x IS NULL) AND entry_time < ${now - 300}`;
    const m = new Map();
    for (const r of rows) {
        const o = m.get(r.symbol) || { symbol: r.symbol, since: Infinity, count: 0 };
        o.since = Math.min(o.since, Number(r.entry_time)); o.count++;
        m.set(r.symbol, o);
    }
    return [...m.values()];
}

/** Studies up to `limit` signals of one market with the 1-minute prices the admin page sent: candles = [[time, open, high, low, close], ...] */
async function studyWithCandles(sql, symbol, candles, now, limit = 25) {
    await ensureTable(sql);
    const m1 = (candles || []).map(c => ({ time: Number(c[0]), open: Number(c[1]), high: Number(c[2]), low: Number(c[3]), close: Number(c[4]) }))
        .filter(c => Number.isFinite(c.time) && Number.isFinite(c.high) && Number.isFinite(c.low)).sort((a, b) => a.time - b.time);
    if (!m1.length) return { studied: 0, left: 0 };
    const rows = await sql`SELECT * FROM smc_trades WHERE symbol = ${symbol} AND (study_done IS NULL OR study_done = 0 OR ladder75_x IS NULL OR ladder_v IS NULL OR ladder_v < 7 OR ladder_g_x IS NULL) AND entry_time < ${now - 300} ORDER BY entry_time DESC LIMIT ${limit + 1}`;
    const studied = await studyRows(sql, rows.slice(0, limit), m1, now);
    return { studied, left: Math.max(0, rows.length - studied) };
}

async function runStudy(sql, { getM1Back, now, maxSymbols = 6, maxTrades = 120 }) {
    await ensureTable(sql);
    const rows = await sql`SELECT * FROM smc_trades WHERE (study_done IS NULL OR study_done = 0 OR ladder75_x IS NULL OR ladder_v IS NULL OR ladder_v < 7 OR ladder_g_x IS NULL) AND entry_time < ${now - 300} ORDER BY entry_time DESC LIMIT 120`;
    const bySymbol = new Map();
    for (const r of rows) { if (!bySymbol.has(r.symbol)) bySymbol.set(r.symbol, []); bySymbol.get(r.symbol).push(r); }
    const report = { studied: 0, symbols: 0 };
    let budget = maxTrades; // the host limits how many calls one request may make, so a press does a small batch
    for (const [symbol, all] of [...bySymbol].slice(0, maxSymbols)) {
        if (budget <= 0) break;
        const list = all.slice(0, budget);
        budget -= list.length;
        try {
            const since = Math.min(...list.map(r => Number(r.entry_time)));
            const m1 = await getM1Back(symbol, since);
            report.studied += await studyRows(sql, list, m1, now);
            report.symbols++;
        } catch (err) { console.error(`smc-result: ladder study failed for ${symbol}:`, err.message); }
    }
    report.left = Math.max(0, rows.length - report.studied);
    return report;
}

module.exports = { runStudy, studyTodo, studyWithCandles, recordTrade, evaluateTrade, formatTpHit, checkTrades, readResultConfig };
