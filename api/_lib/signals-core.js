// Pure helpers for the signal machine (no network, no database), so they are easy to test.
const { px } = require('./engine');

const TF_LABELS = { 60: '1m', 120: '2m', 180: '3m', 300: '5m', 600: '10m', 900: '15m', 1800: '30m', 3600: '1h', 7200: '2h', 14400: '4h', 28800: '8h', 86400: '1d' };
const timeframeLabel = tf => TF_LABELS[tf] || `${tf}s`;

/** Same signal = same market + strategy + timeframe + side + entry. */
const dedupeKey = (symbol, strategyId, tf, side, entry) => `${symbol}|${strategyId}|${tf}|${side}|${px(entry)}`;

const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "2026-10-14 09:15 GMT" */
function gmtStamp(epochSeconds) {
    return new Date(epochSeconds * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' GMT';
}

/** The Telegram text for one signal. Uses Telegram HTML formatting. */
function formatTelegram(sig, { siteUrl, newsNote } = {}) {
    const buy = sig.side === 'BUY';
    return [
        `${buy ? '🟢' : '🔴'} <b>${sig.side} SIGNAL</b>: ${escapeHtml(sig.symbolName || sig.symbol)}`,
        '',
        `📊 Strategy: ${escapeHtml(sig.strategyName)}`,
        `⏱ Timeframe: ${timeframeLabel(sig.timeframe)}`,
        `🎯 Entry: <code>${px(sig.entry)}</code>`,
        `🛑 Stop loss: <code>${px(sig.stopLoss)}</code>`,
        `✅ Take profit: <code>${px(sig.takeProfit)}</code>`,
        `⚖️ Risk : Reward = 1 : ${sig.rr.toFixed(2)}`,
        // sig.time is the OPEN time of the last closed candle; the signal exists from the moment that candle closed.
        // sig.enteredAt (entry-touch mode) is the minute price reached the entry: this message is sent because of it.
        ...(sig.enteredAt
            ? [`⚡ <b>Price has just reached the entry. Enter now.</b>`, `🕒 Entry hit: ${gmtStamp(sig.enteredAt)} (setup formed ${gmtStamp(sig.time + sig.timeframe)})`]
            : [`🕒 ${gmtStamp(sig.time + sig.timeframe)}`]),
        // newsNote is already HTML-safe text built by news.js
        ...(newsNote ? ['', newsNote] : []),
        ...(siteUrl ? ['', `🔗 <a href="${escapeHtml(siteUrl)}">Open the signals page</a>`] : []),
        '',
        '⚠️ Signals only, not financial advice.',
    ].join('\n');
}

/** Address of the public Signals page, used as the link under every Telegram message. */
function signalsPageUrl(env = process.env) {
    // The "www." address of our site does not exist (DNS error), so a SITE_URL set with it is corrected here.
    const base = String(env.SITE_URL || 'https://executiveprimemarkets.site').replace(/\/+$/, '').replace('//www.executiveprimemarkets.site', '//executiveprimemarkets.site');
    return `${base}/signals.html`;
}

/**
 * The Telegram text for an M15 direction + M5 entry signal. The entry is the price at the close of the confirming
 * M5 candle (a market entry, so nothing has to be waited for). sig.time is the OPEN time of that last closed M5 candle.
 */
function formatMtfTelegram(sig, { siteUrl, newsNote } = {}) {
    const buy = sig.side === 'BUY';
    return [
        `${buy ? '🟢' : '🔴'} <b>${sig.side} SIGNAL</b>: ${escapeHtml(sig.symbolName || sig.symbol)}`,
        '',
        `📊 Mode: ${escapeHtml(sig.strategyName || 'M15 direction + M5 entry')}`,
        `🧭 ${escapeHtml(sig.m15Text)}`,
        `✅ ${escapeHtml(sig.m5Text)}`,
        '',
        `🎯 Entry: <code>${px(sig.entry)}</code> (price at the close of the confirming M5 candle)`,
        `🛑 Stop loss: <code>${px(sig.stopLoss)}</code>`,
        `✅ Take profit: <code>${px(sig.takeProfit)}</code>`,
        `⚖️ Risk : Reward = 1 : ${sig.rr.toFixed(2)}`,
        `🕒 ${gmtStamp(sig.time + sig.timeframe)}`,
        ...(newsNote ? ['', newsNote] : []),
        ...(siteUrl ? ['', `🔗 <a href="${escapeHtml(siteUrl)}">Open the signals page</a>`] : []),
        '',
        '⚠️ Signals only, not financial advice.',
    ].join('\n');
}

/** Wording for either side of the Previous Day High/Low rejection (a PDL setup is the mirror image of a PDH one). */
function pdhWords(side) {
    return side === 'BUY'
        ? { footprint: 'red', rejection: 'green', way: 'above', farName: 'Previous Day High' }
        : { footprint: 'green', rejection: 'red', way: 'below', farName: 'Previous Day Low' };
}

/** Heads-up when price touches the Previous Day High/Low: the trader must NOT enter yet. p is a PdhResult (stage 'watch'). */
function formatPdhWatchTelegram(p, symbolName, { siteUrl, newsNote } = {}) {
    const w = pdhWords(p.side);
    const far = p.side === 'BUY' ? p.levels.high : p.levels.low;
    return [
        `👀 <b>WATCH</b>: ${escapeHtml(symbolName)} touched the <b>${p.levelName}</b>`,
        '🚫 Do NOT enter yet.',
        '',
        `1️⃣ ${p.levelName}: <code>${px(p.levelPrice)}</code>`,
        `2️⃣ Institutional Footprint: ${p.footprint.count} tall ${w.footprint} M5 candles ran into the level`,
        `3️⃣ Liquidity Sweep: price reached <code>${px(p.sweep.price)}</code> at ${p.sweep.time ? gmtStamp(p.sweep.time) : 'the touch'}`,
        '',
        `⏳ Wait for the <b>Rejection Candle</b>: ONE ${w.rejection} M5 candle with a real body that closes ${w.way} the candle before it. If price keeps running past the level, keep waiting for that candle.`,
        `🎯 If it confirms: <b>${p.side}</b>. Target 1 Equilibrium <code>${px(p.levels.equilibrium)}</code>, Target 2 ${w.farName} <code>${px(far)}</code>.`,
        ...(newsNote ? ['', newsNote] : []),
        ...(siteUrl ? ['', `🔗 <a href="${escapeHtml(siteUrl)}">Open the signals page</a>`] : []),
        '',
        '⚠️ Signals only, not financial advice.',
    ].join('\n');
}

/**
 * The confirmed entry after the Rejection Candle. sig: side, symbolName, levelName, levelPrice, footprintCount, sweepPrice,
 * rejectionClose, entry, stopLoss, takeProfit (Target 1), takeProfit2 (Target 2), rr, time (open of the last closed M5 candle), timeframe.
 */
function formatPdhEntryTelegram(sig, { siteUrl, newsNote } = {}) {
    const w = pdhWords(sig.side);
    const buy = sig.side === 'BUY';
    return [
        `${buy ? '🟢' : '🔴'} <b>CONFIRMED ${sig.side}</b>: ${escapeHtml(sig.symbolName || sig.symbol)}`,
        `📊 Setup: ${sig.levelName} rejection (M5)`,
        '',
        `1️⃣ ${sig.levelName}: <code>${px(sig.levelPrice)}</code>`,
        `2️⃣ Institutional Footprint: ${sig.footprintCount} tall ${w.footprint} M5 candles`,
        `3️⃣ Liquidity Sweep: price reached <code>${px(sig.sweepPrice)}</code>`,
        `4️⃣ Rejection Candle: a ${w.rejection} M5 candle closed at <code>${px(sig.rejectionClose)}</code>, ${w.way} the candle before it. <b>This is the entry.</b>`,
        '',
        `🎯 Entry: <code>${px(sig.entry)}</code>`,
        `🛑 Stop loss (beyond the sweep): <code>${px(sig.stopLoss)}</code>`,
        `✅ Target 1 (Equilibrium): <code>${px(sig.takeProfit)}</code>`,
        `🏁 Target 2 (${w.farName}): <code>${px(sig.takeProfit2)}</code>`,
        `⚖️ Risk : Reward (to Target 1) = 1 : ${sig.rr.toFixed(2)}`,
        `🕒 ${gmtStamp(sig.time + sig.timeframe)}`,
        ...(newsNote ? ['', newsNote] : []),
        ...(siteUrl ? ['', `🔗 <a href="${escapeHtml(siteUrl)}">Open the signals page</a>`] : []),
        '',
        '⚠️ Signals only, not financial advice.',
    ].join('\n');
}

/** Reads the watcher settings from environment variables (Phase 1: simple and explicit). */
function readConfig(env = process.env) {
    const num = (v, d) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
    const list = (v, fallback) => String(v || fallback).split(',').map(s => s.trim()).filter(Boolean);
    const tf = Number(env.WATCH_TIMEFRAME || 3600);
    const minRr = Number(env.MIN_RR || 2);
    const maxAge = Number(env.SIGNAL_MAX_AGE_CANDLES === undefined || env.SIGNAL_MAX_AGE_CANDLES === '' ? 3 : env.SIGNAL_MAX_AGE_CANDLES);
    return {
        symbols: list(env.WATCH_SYMBOLS, 'frxEURUSD'),
        timeframe: Number.isFinite(tf) && tf >= 60 ? tf : 3600,
        // Smart Money is the only strategy: the old H1 strategies 1-5 run only if WATCH_STRATEGIES is set on purpose (for example '1,2,3,4,5')
        strategies: env.WATCH_STRATEGIES ? list(env.WATCH_STRATEGIES, '').map(Number).filter(n => n >= 1 && n <= 5) : [],
        minRr: Number.isFinite(minRr) && minRr > 0 ? minRr : 2,
        // Only send setups whose break of structure happened at most this many candles ago.
        maxAgeCandles: Number.isFinite(maxAge) && maxAge >= 0 ? maxAge : 3,
        // Reject setups whose stop loss is closer than this many ATR (one ATR = a normal hourly price move) to the entry: normal movement stops them out. 0 = off.
        minStopAtr: Math.max(0, num(env.MIN_STOP_ATR, 1)),
        // Reject setups whose reward is higher than this (usually a tiny stop). 0 = off.
        maxRr: Math.max(0, num(env.MAX_RR, 0)),
        // Signals are sent only AFTER price touches the entry (ENTRY_TOUCH=off brings back "send as soon as the setup is ready").
        entryTouch: String(env.ENTRY_TOUCH || 'on').toLowerCase() !== 'off',
        // A touch older than this many minutes is "too late": the setup is dropped, nothing is sent.
        entryFreshSeconds: Math.round(Math.max(1, num(env.ENTRY_FRESH_MINUTES, 5)) * 60),
        // While setups wait for their entry, one run keeps checking every WATCH_POLL_SECONDS until WATCH_LOOP_SECONDS after it started
        // (0 = off: one check per run). The function limit is 60 s, so keep the loop under about 50.
        watchLoopMs: Math.max(0, num(env.WATCH_LOOP_SECONDS, 48)) * 1000,
        watchPollMs: Math.max(1, num(env.WATCH_POLL_SECONDS, 8)) * 1000,
        // How many candles a setup may wait for its entry (the engine's own setup lifetime is 24).
        waitCandles: Math.max(1, Math.floor(num(env.ENTRY_WAIT_CANDLES, 24))),
        // Pacing against Deriv's limit (220 "other" requests per minute): 3 markets at a time, 1 second apart.
        // Checked first in every run (gold first); also what the page's Focus markets button ticks. Override with WATCH_PRIORITY=frxXAUUSD,frxEURUSD,...
        priority: list(env.WATCH_PRIORITY, MAIN_MARKETS.join(',')),
        concurrency: Math.min(10, Math.max(1, num(env.WATCH_CONCURRENCY, 3))),
        batchGapMs: Math.max(0, num(env.WATCH_BATCH_GAP_MS, 1000)),
        // Stop starting new markets after this long; the rest are done first on the next run.
        budgetMs: Math.max(1000, num(env.WATCH_BUDGET_MS, 45000)),
        // Pause between Telegram messages (Telegram allows about 20 per minute to one channel).
        telegramGapMs: Math.max(0, num(env.TELEGRAM_GAP_MS, 1100)),
    };
}

/** The focus markets, in priority order (gold first): the only ones to watch until the engine is proven. */
const MAIN_MARKETS = ['frxXAUUSD', 'frxUSDCAD', 'frxGBPUSD', 'frxEURUSD', 'cryBTCUSD'];

/**
 * The order markets are checked in: priority markets first (in the priority order given), then the
 * rest, least recently checked first. A run that runs out of time therefore only ever skips the least important ones.
 */
function orderForRun(symbols, priority, states) {
    const set = new Set(symbols);
    const first = priority.filter(s => set.has(s));
    const firstSet = new Set(first);
    const rest = symbols
        .filter(s => !firstSet.has(s))
        .sort((a, b) => ((states.get(a) && states.get(a).updatedAt) || 0) - ((states.get(b) && states.get(b).updatedAt) || 0));
    return [...first, ...rest];
}

/** The markets to watch: the database watchlist if it has any rows, otherwise WATCH_SYMBOLS from the environment. */
function resolveWatchSymbols(rows, envSymbols) {
    const list = rows && rows.length ? rows.filter(r => r.enabled).map(r => r.symbol) : envSymbols;
    return Array.from(new Set(list));
}

/**
 * A trade only makes sense if its levels are on the right sides of the entry:
 * BUY needs stop loss < entry < take profit, SELL needs take profit < entry < stop loss.
 * Returns null when the levels are fine, or a short reason when they are not.
 */
function levelsProblem(plan) {
    const { side, entry, stopLoss, takeProfit } = plan;
    if (![entry, stopLoss, takeProfit].every(Number.isFinite)) return 'a price level is missing';
    if (side === 'BUY') {
        if (!(stopLoss < entry)) return 'stop loss is not below the entry for a BUY';
        if (!(takeProfit > entry)) return 'take profit is not above the entry for a BUY';
    } else if (side === 'SELL') {
        if (!(stopLoss > entry)) return 'stop loss is not above the entry for a SELL';
        if (!(takeProfit < entry)) return 'take profit is not below the entry for a SELL';
    } else return 'unknown side';
    return null;
}

/**
 * The checks every setup must pass before it counts as a signal, used by the live watcher AND the
 * backtest so they can never disagree: fresh enough, sane levels, a stop that is not too tight, enough reward.
 * Returns { age (candles since the break of structure), problem (text, or null when it passes) }.
 */
function setupCheck(analysis, lastClosed, cfg, atr = null) {
    const bosTime = analysis.bos && analysis.bos.bosTime;
    const age = bosTime ? Math.round((lastClosed - bosTime) / cfg.timeframe) : 0;
    if (age > cfg.maxAgeCandles) return { age, problem: `Setup is ${age} candles old (limit ${cfg.maxAgeCandles})` };
    const bad = levelsProblem(analysis.plan);
    if (bad) return { age, problem: `Impossible trade levels: ${bad}` };
    if (cfg.minStopAtr > 0 && atr) {
        const stopAtr = Math.abs(analysis.plan.entry - analysis.plan.stopLoss) / atr;
        if (stopAtr < cfg.minStopAtr) return { age, problem: `Stop loss too tight: ${stopAtr.toFixed(2)} ATR from the entry (minimum ${cfg.minStopAtr})` };
    }
    if (cfg.maxRr > 0 && analysis.plan.rr > cfg.maxRr) return { age, problem: `Reward too high to be realistic: RR ${analysis.plan.rr.toFixed(2)} (cap ${cfg.maxRr})` };
    if (analysis.plan.rr < cfg.minRr) return { age, problem: `RR ${analysis.plan.rr.toFixed(2)} below minimum ${cfg.minRr}` };
    return { age, problem: null };
}

/** Open time of the candle that closed most recently, by the clock. */
const expectedLastClosed = (nowSec, tf) => Math.floor(nowSec / tf) * tf - tf;

module.exports = { timeframeLabel, dedupeKey, escapeHtml, gmtStamp, formatTelegram, formatMtfTelegram, formatPdhWatchTelegram, formatPdhEntryTelegram, signalsPageUrl, readConfig, resolveWatchSymbols, expectedLastClosed, levelsProblem, setupCheck, orderForRun, MAIN_MARKETS };
