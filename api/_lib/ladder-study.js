// "What would the profit ladder have paid?" for a signal that has already happened, from the 1-minute candles after its entry.
// Used by the admin download so the ladder can be judged on real past signals. Profit is counted as a multiple of the stake:
// price move (as a fraction) x multiplier, so +0.35 means the trade is up 35% of its stake.
//
// The ladder (same rule as api/_lib/auto-trade.js): the most a trade can lose is the whole stake (-1; the older version used -0.75, still
// reported as ladder75 for comparison); at +0.32 (after the fee, = the signal's 0.35 price move) it locks +0.32, at +0.50 +0.50, at +0.70 +0.70, at +0.90 +0.90, at +1.10 +1.10
// (the lock sits exactly at the level reached). The trade closes at the lock.
// Candles do not show the order of moves inside one minute, so inside a candle the bad move is counted first (the careful way).
const { levelReached } = require('./auto-trade');

const STOP = 1;
const STOP_OLD = 0.75;
const ROOM = 0;
const HORIZON = 48 * 3600;
// Deriv takes a fee on every trade (3% of the stake), so a real trade starts a little BELOW zero and the ladder levels are counted on that real profit.
// The replay does the same: profit = price move x multiplier - fee. (The live bots already use Deriv's own profit figure, which includes the fee.)
const feeNow = () => { const v = Number(process.env.LADDER_FEE); return process.env.LADDER_FEE !== undefined && Number.isFinite(v) ? v : 0.03; };

/**
 * t = { side, entry, multiplier, entryTime }, m1 = candles oldest first ({ time, open, high, low, close }).
 * Returns the best and worst profit seen before the whole stake would have been lost (or the 48 hours ran out),
 * when the best was reached, and what the ladder would have paid.
 */
function study(t, m1, now) {
    const pick = ({ ladderX, ladderStatus, ladderTime }) => ({ ladderX, ladderStatus, ladderTime });
    return { ...run(t, m1, now, STOP), ladder75: pick(run(t, m1, now, STOP_OLD)), early: pick(run(t, m1, now, STOP, earlyLevel)) };
}

// A test only (nothing trades with it): the same ladder with one extra first step, a lock at +0.10 (for example to see whether Gold would do better)
function earlyLevel(peak) {
    return peak >= 0.1 - 1e-9 && peak < 0.32 - 1e-9 ? 0.1 : levelReached(peak);
}

function run(t, m1, now, STOPLEVEL, levelOf = levelReached) {
    const buy = t.side === 'BUY';
    const mult = Number(t.multiplier);
    const end = Math.min(now, t.entryTime + HORIZON);
    let best = 0, worst = 0, bestTime = null, peak = 0, lock = null, ladder = null, lastClose = null, stakeGone = false;
    const fee = feeNow();
    for (const c of m1) {
        if (c.time <= t.entryTime) continue;
        if (c.time > end) break;
        const fav = ((buy ? c.high - t.entry : t.entry - c.low) / t.entry) * mult - fee;
        const adv = ((buy ? c.low - t.entry : t.entry - c.high) / t.entry) * mult - fee;
        lastClose = ((buy ? c.close - t.entry : t.entry - c.close) / t.entry) * mult - fee;
        // the ladder: bad move first, against the stop that stood before this candle
        if (!ladder) {
            const stop = lock === null ? -STOPLEVEL : lock;
            if (adv <= stop + 1e-9) ladder = { x: stop, status: lock === null ? 'stopped' : 'locked', time: c.time };
            else {
                peak = Math.max(peak, fav);
                const level = levelOf(peak);
                if (level !== null) lock = Math.max(lock === null ? -Infinity : lock, Math.round((level - ROOM) * 10000) / 10000);
            }
        }
        // best / worst while the trade would still be alive (a whole stake lost ends it)
        if (!stakeGone) {
            if (adv <= -1 + 1e-9) { stakeGone = true; worst = Math.min(worst, -1); }
            else {
                worst = Math.min(worst, adv);
                if (fav > best) { best = fav; bestTime = c.time; }
            }
        }
        if (ladder && stakeGone) break;
    }
    const complete = now >= t.entryTime + HORIZON;
    if (!ladder) ladder = { x: lastClose === null ? 0 : lastClose, status: 'open', time: null };
    const r4 = v => Math.round(v * 10000) / 10000;
    return { bestX: r4(best), worstX: r4(worst), bestTime, ladderX: r4(ladder.x), ladderStatus: ladder.status, ladderTime: ladder.time, complete };
}

module.exports = { feeNow, study, earlyLevel, STOP, STOP_OLD, ROOM, HORIZON };
