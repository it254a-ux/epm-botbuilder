// Track record of the News page predictions.
//
// record(): saves each upcoming release's prediction (once a release has happened its prediction is frozen, so it can
//           never be changed with hindsight).
// resolve(): about an hour after a release, reads 5-minute candles from Deriv around it and saves how the currency's
//           pair really moved, then marks the prediction a hit or a miss.
// history(): the saved rows, for the page.
//
// The table is created the first time it is needed. Everything is plain CommonJS; the callers fail open.

const deriv = require('./deriv');

// currency -> [deriv symbol, +1 when the currency is the first of the pair, -1 when it is the second]
const PAIRS = {
    USD: ['frxEURUSD', -1],
    EUR: ['frxEURUSD', 1],
    GBP: ['frxGBPUSD', 1],
    JPY: ['frxUSDJPY', -1],
    AUD: ['frxAUDUSD', 1],
    NZD: ['frxNZDUSD', 1],
    CAD: ['frxUSDCAD', -1],
    CHF: ['frxUSDCHF', -1],
};
const STEP = 300; // 5-minute candles
const FROM_K = -3; // 15 minutes before the release ...
const TO_K = 12; // ... to 60 minutes after it
const SETTLE_AFTER = 65 * 60; // wait this long after the release before reading the candles
const GIVE_UP_AFTER = 3 * 86400;
const RECORD_EVERY_MS = 10 * 60 * 1000;

const prepared = new WeakSet();
let lastRecord = 0;

async function ensureTable(sql) {
    if (prepared.has(sql)) return;
    await sql`
        CREATE TABLE IF NOT EXISTS news_predictions (
            id          TEXT PRIMARY KEY,
            currency    TEXT NOT NULL,
            title       TEXT NOT NULL,
            kind        TEXT,
            impact      TEXT,
            event_time  BIGINT NOT NULL,
            dir         INTEGER NOT NULL,
            score       DOUBLE PRECISION,
            level       TEXT,
            head        TEXT,
            factors     TEXT,
            made_at     BIGINT NOT NULL,
            symbol      TEXT,
            sign        INTEGER,
            path        TEXT,
            move15      DOUBLE PRECISION,
            move60      DOUBLE PRECISION,
            outcome     TEXT,
            resolved_at BIGINT
        )
    `;
    await sql`CREATE INDEX IF NOT EXISTS news_predictions_time_idx ON news_predictions (event_time)`;
    prepared.add(sql);
}

/** Saves the predictions of the upcoming releases. Rows that already happened are never touched. */
async function record(sql, events, now, force = false) {
    if (!force && Date.now() - lastRecord < RECORD_EVERY_MS) return 0;
    lastRecord = Date.now();
    await ensureTable(sql);
    const rows = events.filter(e => e.pred && e.impact !== 'low' && PAIRS[e.currency] && e.time > now);
    let saved = 0;
    for (let i = 0; i < rows.length; i += 8) {
        await Promise.all(rows.slice(i, i + 8).map(async e => {
            const [symbol, sgn] = PAIRS[e.currency];
            await sql`
                INSERT INTO news_predictions (id, currency, title, kind, impact, event_time, dir, score, level, head, factors, made_at, symbol, sign)
                VALUES (${e.id}, ${e.currency}, ${e.title}, ${e.kind || ''}, ${e.impact}, ${e.time}, ${e.pred.dir}, ${e.pred.score}, ${e.pred.level}, ${e.pred.head},
                        ${JSON.stringify(e.pred.factors || [])}, ${now}, ${symbol}, ${sgn})
                ON CONFLICT (id) DO UPDATE SET
                    dir = EXCLUDED.dir, score = EXCLUDED.score, level = EXCLUDED.level, head = EXCLUDED.head,
                    factors = EXCLUDED.factors, made_at = EXCLUDED.made_at, event_time = EXCLUDED.event_time
                WHERE news_predictions.resolved_at IS NULL AND news_predictions.event_time > ${now}
            `;
            saved++;
        }));
    }
    return saved;
}

/** From 5-minute candles [{time (open), close}] to the currency's moves (percent, + = stronger) around the release. */
function computePath(candles, releaseTime, sgn) {
    const entryOpen = Math.floor(releaseTime / STEP) * STEP - STEP;
    const byOpen = new Map(candles.map(c => [c.time, c]));
    const entryCandle = byOpen.get(entryOpen);
    if (!entryCandle || !(entryCandle.close > 0)) return null;
    const entry = entryCandle.close;
    const path = [];
    for (let k = FROM_K; k <= TO_K; k++) {
        const c = byOpen.get(entryOpen + k * STEP);
        path.push(c ? Math.round(((c.close - entry) / entry) * 100 * sgn * 10000) / 10000 : null);
    }
    const i15 = 0 - FROM_K + 3;
    const i60 = TO_K - FROM_K;
    if (path[i60] === null) return null;
    return { path, move15: path[i15], move60: path[i60], entry };
}

function outcomeOf(dir, move60) {
    if (!dir) return 'wait';
    return move60 * dir > 0 ? 'hit' : 'miss';
}

/** Reads the candles for releases that are over and saves how they went. Returns how many were finished. */
async function resolve(sql, now, connect = () => deriv.connect(), limit = 10) {
    await ensureTable(sql);
    const due = await sql`
        SELECT id, event_time, dir, symbol, sign FROM news_predictions
        WHERE resolved_at IS NULL AND event_time <= ${now - SETTLE_AFTER}
        ORDER BY event_time DESC LIMIT ${limit}
    `;
    if (!due.length) return 0;
    let client;
    let done = 0;
    try {
        client = await connect();
        for (const r of due) {
            const t = Number(r.event_time);
            const entryOpen = Math.floor(t / STEP) * STEP - STEP;
            let result = null;
            try {
                const res = await client.send({
                    ticks_history: r.symbol,
                    style: 'candles',
                    granularity: STEP,
                    start: entryOpen + FROM_K * STEP,
                    end: entryOpen + (TO_K + 1) * STEP,
                });
                const candles = (res.candles || []).map(c => ({ time: Number(c.epoch), close: Number(c.close) }));
                result = computePath(candles, t, Number(r.sign) || 1);
            } catch (err) {
                console.error('news track: candles failed', r.symbol, err && err.message);
                continue;
            }
            if (!result) {
                if (now - t > GIVE_UP_AFTER) {
                    await sql`UPDATE news_predictions SET outcome = 'nodata', resolved_at = ${now} WHERE id = ${r.id}`;
                    done++;
                }
                continue;
            }
            const outcome = outcomeOf(Number(r.dir), result.move60);
            await sql`
                UPDATE news_predictions SET path = ${JSON.stringify(result.path)}, move15 = ${result.move15}, move60 = ${result.move60},
                    outcome = ${outcome}, resolved_at = ${now}
                WHERE id = ${r.id}
            `;
            done++;
        }
    } finally {
        try { client && client.close(); } catch (e) { /* ignore */ }
    }
    return done;
}

/** The saved rows, newest first. */
async function history(sql, limit = 300) {
    await ensureTable(sql);
    const rows = await sql`SELECT * FROM news_predictions WHERE dir <> 0 AND (outcome IS NULL OR outcome <> 'nodata') ORDER BY event_time DESC LIMIT ${limit}`;
    const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };
    return rows.map(r => ({
        id: r.id,
        currency: r.currency,
        title: r.title,
        kind: r.kind || 'other',
        impact: r.impact,
        time: Number(r.event_time),
        dir: Number(r.dir),
        level: r.level,
        head: r.head,
        factors: parse(r.factors) || [],
        symbol: r.symbol,
        path: r.path ? parse(r.path) : null,
        move15: r.move15 === null || r.move15 === undefined ? null : Number(r.move15),
        move60: r.move60 === null || r.move60 === undefined ? null : Number(r.move60),
        outcome: r.outcome || null,
    }));
}

module.exports = { PAIRS, record, resolve, history, computePath, outcomeOf, ensureTable };
