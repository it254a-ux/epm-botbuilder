// Signal machine, "M15 direction + M5 entry" mode. Called every 5 minutes by a cron service.
//
// For every watched market that is open: load the real M15 and M5 candles from Deriv and run the
// multi-timeframe analysis (api/_lib/mtf.js, generated from src/pages/forex-trader/mtf.ts, the same code
// as the Forex Trader page). Only a confirmed BUY or SELL is saved and sent to Telegram; WAIT is
// never sent. This is a separate mode: the H1 watcher (signal-watch.js) is not changed by it.
//
// Safety rules:
//   - closed candles only (the analysis ignores the candle that is still forming)
//   - no trade is sent when data is missing, old, or out of order (the analysis answers WAIT)
//   - one open M15 + M5 trade per market at a time, and a cool-down after each signal (MTF_COOLDOWN_MIN, 30)
//   - the same confirmation can never be sent twice (database duplicate check)
//   - high-impact news around the market holds the signal, like in the H1 mode
//   - MTF_ENABLED=off switches this mode off completely
//   - Previous Day High/Low rejection (api/_lib/pdh.js): a WATCH alert when price touches yesterday's high/low after an Institutional
//     Footprint (once per level per market per day: "do not enter yet"), then the entry when the Rejection Candle forms. MTF_PDH=off switches it off.
//   - Liquidity Grab Reversal (api/_lib/grab.js): ON unless GRAB_ENABLED=off. A WATCH alert when a day extreme is taken with an Institutional Footprint,
//     then the signal when an M5 candle touches the stop-hunt line and closes back inside. No stop loss; take profit = GRAB_TP_STAKES x the stake.
//   - the ICT strategy (sweep + structure shift + fair value gap, api/_lib/ict.js) runs on the same candles in the same run, with its own
//     open-trade and cool-down checks. ICT_ENABLED=off switches only ICT off.
//
// Protected by SIGNALS_SECRET: header   Authorization: Bearer <SIGNALS_SECRET>   or   ?key=<SIGNALS_SECRET>
// Testing:  ?dry=1 shows what it would send (nothing is sent or saved)   ?force=1 re-analyses even without a new candle
const { getDb } = require('../db');
const deriv = require('../deriv');
const { sendTelegram, sendTelegramPhoto } = require('../telegram');
const chart = require('../signal-chart');
const { deliverSignal } = require('../signal-deliver');
const mtf = require('../mtf');
const ict = require('../ict');
const pdhMod = require('../pdh');
const grabMod = require('../grab');
const grabTg = require('../grab-telegram');
const smcTouch = require('../smc-touch');
const realVolume = require('../real-volume');
const smcChart = require('../smc-chart');
const smcResult = require('../smc-result');
const approachMod = require('../approach');
const core = require('../signals-core');
const store = require('../signals-store');
const news = require('../news');
const { authorised } = require('../signals-auth');
const escapeHtmlSafe = core.escapeHtml;
const gmtHm = t => new Date(t * 1000).toISOString().slice(11, 16);

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Real volume per market and candle size, kept for one minute so each run does not ask the volume feed again.
const volumeCache = new Map();
async function volumeFor(symbol, tf, now) {
    const k = `${symbol}|${tf}`;
    const hit = volumeCache.get(k);
    if (hit && now - hit.at < 60) return hit.vols;
    const vols = await realVolume.loadRealVolume(symbol, tf, 800);
    volumeCache.set(k, { at: now, vols });
    return vols;
}
const MTF_TF = 300;
const MTF_STRATEGY_ID = 6;
const MTF_STRATEGY_NAME = 'M15 direction + M5 entry';
const ICT_STRATEGY_ID = 7;
const ICT_STRATEGY_NAME = 'ICT sweep + shift + gap';
const PDH_STRATEGY_ID = 8;
const PDH_STRATEGY_NAME = 'Previous Day High/Low rejection';

// Deriv answers "RateLimit" when asked too often: wait a moment and ask again (twice at most).
async function withRetry(fn) {
    for (let i = 0; ; i++) {
        try { return await fn(); } catch (err) {
            if (i >= 2 || !/RateLimit|rate limit/i.test(String(err && err.message))) throw err;
            await new Promise(r => setTimeout(r, 1500 * (i + 1)));
        }
    }
}

// Closed candles only change once per candle, so they are fetched once per candle per market, kept in memory and in the
// database (every run may start on a fresh server), which keeps Deriv's request limit free for the 1-minute price checks.
const candleCache = new Map();
async function closedCandles(client, sql, symbol, tf, days, now) {
    const bucket = Math.floor(now / tf);
    const k = `${symbol}|${tf}`;
    const hit = candleCache.get(k);
    if (hit && hit.bucket === bucket) return hit.candles;
    let candles = null;
    if (sql) { try { candles = await store.getCandleCache(sql, k, bucket); } catch (e) { candles = null; } }
    if (!candles) {
        candles = await withRetry(() => deriv.getCandles(client, symbol, tf, days));
        if (sql) { try { await store.setCandleCache(sql, k, bucket, candles); } catch (e) { /* the cache is a convenience */ } }
    }
    candleCache.set(k, { bucket, candles });
    return candles;
}

const numOr = (v, d) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));

/** The Previous Day High/Low result in the shape the shared signal loop expects (it is only a trade when the Rejection Candle has formed). */
function pdhAsRun(p) {
    const ok = p.stage === 'confirmed' && p.plan && p.rejection;
    return {
        signal: ok ? p.plan.side : 'WAIT',
        bias: p.side === 'BUY' ? 'bullish' : p.side === 'SELL' ? 'bearish' : 'unclear',
        plan: ok ? { side: p.plan.side, entry: p.plan.entry, stopLoss: p.plan.stopLoss, takeProfit: p.plan.takeProfit, rr: p.plan.rr } : null,
        setupId: ok ? `${p.plan.side}|${p.rejection.time}` : null,
        signalTime: p.signalTime,
        m15Text: p.headline,
        m5Text: p.reasons[p.reasons.length - 1] || '',
        reasons: p.reasons,
    };
}

/** Telegram messages one at a time, with a pause between them. */
function makeSender(gapMs) {
    let chain = Promise.resolve();
    let first = true;
    return task => {
        const run = chain.then(async () => {
            if (!first && gapMs) await sleep(gapMs);
            first = false;
            return task();
        });
        chain = run.catch(() => {});
        return run;
    };
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'POST') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }
    if (!authorised(req)) {
        res.status(401).json({ error: 'Unauthorised' });
        return;
    }
    if (String(process.env.MTF_ENABLED || 'on').toLowerCase() === 'off') {
        res.status(200).json({ ok: true, disabled: true, note: 'MTF_ENABLED=off: the M15 + M5 mode is switched off.' });
        return;
    }
    const q = req.query || {};
    const dry = q.dry === '1';
    const force = q.force === '1';
    const started = Date.now();
    const cfg = core.readConfig();
    const cooldownMin = Math.max(0, numOr(process.env.MTF_COOLDOWN_MIN, 30));
    const ictEnabled = String(process.env.ICT_ENABLED || 'on').toLowerCase() !== 'off';
    // Previous Day High/Low rejection: a WATCH alert at the touch, then the entry at the Rejection Candle. MTF_PDH=off switches only this off.
    const pdhEnabled = String(process.env.MTF_PDH || 'on').toLowerCase() !== 'off';
    const grabEnabled = String(process.env.GRAB_ENABLED || 'on').toLowerCase() === 'on';
    const grabCfg = grabTg.readGrabConfig();
    // Smart Money SELL alert: sent the moment price touches the entry of a sell setup (SMC_ALERT=off switches it off).
    const smcCfg = smcTouch.readSmcConfig();
    // Smart Money only (the default): every other signal of this job (M15+M5 direction, ICT, Previous Day High/Low, Liquidity Grab,
    // Sell/Buy SL heads-up) stays silent. Set SMC_ONLY=off to bring them back.
    const smcOnly = smcCfg.enabled && String(process.env.SMC_ONLY || 'on').toLowerCase() !== 'off';
    // Heads-up when price nears the chart's Sell SL / Buy SL lines (APPROACH_ALERT=off switches it off). Never trades.
    const approachCfg = approachMod.readApproachConfig();
    const summary = { watching: 0, analysed: 0, closedOrSuspended: 0, noNewCandle: 0, waiting: 0, signalsSaved: 0, telegramSent: 0, newsHeld: 0, errors: 0, deferred: 0 };
    if (ictEnabled) summary.ict = { waiting: 0, signalsSaved: 0, telegramSent: 0, newsHeld: 0 };
    if (pdhEnabled) summary.pdh = { waiting: 0, signalsSaved: 0, telegramSent: 0, newsHeld: 0, alerts: 0 };
    if (grabEnabled) summary.grab = { waiting: 0, signals: 0, alerts: 0, newsHeld: 0 };
    if (smcCfg.enabled) summary.smc = { waiting: 0, alerts: 0, newsHeld: 0 };
    if (approachCfg.enabled) summary.approach = { alerts: 0 };
    const report = { ok: true, dry, mode: 'M15 direction + M5 entry', summary, markets: [] };

    let client;
    try {
        // Deriv sometimes refuses a connection for a moment: try three times before giving up
        for (let i = 0; !client; i++) {
            try { client = await deriv.connect(); } catch (e) {
                if (i >= 2) throw e;
                await new Promise(r => setTimeout(r, 1200));
            }
        }
    } catch (err) {
        console.error('signal-watch-mtf: Deriv connection failed:', err.message);
        // 200 on purpose: the next minute tries again, and the cron service does not count it as a failure (it switches a job off after many failures)
        res.status(200).json({ ok: false, error: err.message, retryNextRun: true });
        return;
    }

    try {
        let sql = null;
        try {
            sql = getDb();
            await store.ensureTables(sql);
        } catch (err) {
            if (!dry) throw err;
            sql = null;
        }
        const write = !dry;
        const send = makeSender(cfg.telegramGapMs);

        if (write) {
            // Retry an M5 signal that Telegram refused a moment ago (only while it is still fresh).
            for (const s of await store.getUnsentMtf(sql)) {
                try {
                    const sent = await send(() => sendTelegram(core.formatTelegram(s, { siteUrl: core.signalsPageUrl() })));
                    await store.markTelegramSent(sql, s.id, sent.messageId);
                } catch (err) {
                    console.error('signal-watch-mtf: Telegram retry failed:', err.message);
                }
            }
        }

        if (write && smcCfg.enabled) {
            // Smart Money results: one message for each trade that has reached its take profit (nothing to do when none is open)
            try {
                const rc = smcResult.readResultConfig();
                summary.smcResults = await smcResult.checkTrades(sql, {
                    getM1: (symbol, since) => deriv.getCandles(client, symbol, 60, Math.min(2, Math.max(0.1, (Math.floor(Date.now() / 1000) - since) / 86400 + 0.02))),
                    send: (text, png, opts) => send(async () => {
                        if (png) { try { return await sendTelegramPhoto(png, text, opts); } catch (err) { console.error('smc result picture refused:', err.message); } }
                        return sendTelegram(text, opts);
                    }),
                    makePicture: async (t, m1, hitTime, plan) => {
                        try { const rs = require('@resvg/resvg-js'); if (typeof rs.ready === 'function') await rs.ready(); } catch (e) { /* real renderer needs no start-up */ }
                        if (plan) {
                            // the same picture as the alert (same size, zoom and markings), ending at the candle where the take profit was reached
                            try {
                                const upTo = hitTime + 60;
                                const closed = (await closedCandles(client, sql, t.symbol, t.tf, 3, upTo)).filter(c => c.time + t.tf <= upTo);
                                const forming = smcTouch.formingFromMinutes(m1 || [], upTo, t.tf);
                                return smcChart.renderSmcPng({ candles: forming ? [...closed, forming] : closed, result: plan, symbolName: t.symbolName, cfg: { multiplier: t.multiplier, tpMultiple: t.tpMultiple }, tf: t.tf, hit: { time: hitTime } });
                            } catch (e) { console.error('smc result: alert-style picture failed, using the simple one:', e.message); }
                        }
                        return require('../smc-result-chart').renderTpHitPng({ candles: m1 || [], trade: t, hitTime });
                    },
                    now: Math.floor(Date.now() / 1000),
                    stakes: rc.stakes,
                    expirySeconds: rc.expirySeconds,
                    siteUrl: core.signalsPageUrl(),
                });
            } catch (err) {
                console.error('signal-watch-mtf: smc results failed:', err.message);
            }
            // what the profit ladder would have paid on past signals (for the admin download); a couple of markets per run
            try {
                summary.ladderStudy = await smcResult.runStudy(sql, {
                    now: Math.floor(Date.now() / 1000),
                    getM1Back: (symbol, since) => deriv.getCandlesBack(client, symbol, 60, Math.min(8, Math.max(0.1, (Math.floor(Date.now() / 1000) - since) / 86400 + 0.05))),
                });
            } catch (err) {
                console.error('signal-watch-mtf: ladder study failed:', err.message);
            }
        }

        const rows = sql ? await store.getWatchlist(sql) : [];
        report.watchlistSource = rows.length ? 'database' : 'environment (WATCH_SYMBOLS)';
        const states = sql ? await store.getStates(sql, MTF_TF) : new Map();
        const symbols = core.orderForRun(core.resolveWatchSymbols(rows, cfg.symbols), cfg.priority, states);
        summary.watching = symbols.length;
        const openNow = new Set(sql ? (await store.getOpenSignals(sql)).filter(s => s.timeframe === MTF_TF).map(s => `${s.symbol}|${s.strategyName}`) : []);

        const newsCfg = news.readNewsConfig();
        let newsData = { status: 'off', events: [] };
        if (newsCfg.enabled) newsData = await news.loadEvents(store, sql, newsCfg, { save: write });
        report.news = { status: newsData.status, eventsLoaded: newsData.events.length };

        const active = await deriv.getActiveSymbols(client);
        const bySymbol = new Map(active.map(s => [s.underlying_symbol, s]));
        const bySymbolEarly = sym => bySymbol.get(sym);
        // News on the Telegram channel: a heads-up shortly before each high-impact event, and a morning list (NEWS_POSTS=off stops both)
        if (newsCfg.enabled && newsData.events.length && String(process.env.NEWS_POSTS || 'on').toLowerCase() !== 'off') {
            report.newsPosts = [];
            try {
                const nnow = Math.floor(Date.now() / 1000);
                const headMin = Math.max(5, Number(process.env.NEWS_POST_MINUTES) || 60);
                const digestHour = Number.isFinite(Number(process.env.NEWS_DIGEST_HOUR_GMT)) && process.env.NEWS_DIGEST_HOUR_GMT !== '' ? Number(process.env.NEWS_DIGEST_HOUR_GMT) : 5;
                const ccys = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD']);
                for (const sym of symbols) for (const c of news.currenciesFor(sym, (bySymbolEarly(sym) || {}).market)) ccys.add(c);
                const wanted = newsData.events.filter(e => ccys.has(e.currency) && newsCfg.impacts.includes(e.impact)).sort((a, b) => a.time - b.time);
                const posts = [];
                for (const e of wanted.filter(e => e.time > nnow && e.time <= nnow + headMin * 60)) {
                    posts.push({ key: `news|${e.time}|${e.currency}|${e.title}`, text: `📰 <b>High-impact news soon</b>\n${news.describe(e, nnow)}\n\n⏸ Smart Money alerts on ${escapeHtmlSafe(e.currency)} markets are on hold until it has passed.` });
                }
                const d = new Date(nnow * 1000);
                if (d.getUTCHours() === digestHour && d.getUTCMinutes() < 10) {
                    const dayStart = Math.floor(nnow / 86400) * 86400;
                    const today = wanted.filter(e => e.time >= dayStart && e.time < dayStart + 86400);
                    if (today.length) {
                        const rowsTxt = today.map(e => `• ${gmtHm(e.time)} GMT · ${e.currency} · ${escapeHtmlSafe(e.title)}${news.expected(e)}`).join('\n');
                        posts.push({ key: `news-digest|${dayStart}`, text: `🗓 <b>High-impact news today</b>\n${rowsTxt}\n\nSmart Money alerts are held around these times.` });
                    }
                }
                for (const post of posts) {
                    if (!write) { report.newsPosts.push({ wouldSend: post.text }); continue; }
                    if (await store.claimAlert(sql, post.key)) {
                        try { await send(() => sendTelegram(post.text)); report.newsPosts.push({ sent: post.key }); } catch (err) {
                            await store.releaseAlert(sql, post.key);
                            console.error('signal-watch-mtf: news post failed:', err.message);
                        }
                    }
                }
            } catch (err) { console.error('signal-watch-mtf: news posts failed:', err.message); }
        }

        const expected = core.expectedLastClosed(Math.floor(Date.now() / 1000), MTF_TF);

        const processSymbol = async symbol => {
            const entry = { symbol };
            report.markets.push(entry);
            try {
                const info = bySymbol.get(symbol);
                if (!info) { entry.skipped = 'Not in the Deriv market list'; return; }
                if (info.exchange_is_open === 0 || info.is_trading_suspended === 1) {
                    entry.skipped = 'Market closed or suspended';
                    summary.closedOrSuspended++;
                    return;
                }
                // Smart Money sell: looked at on EVERY run (the cron job runs every minute), because the touch of the entry must be caught at once.
                if (smcCfg.enabled) {
                    entry.smc = {};
                    const snow = Math.floor(Date.now() / 1000);
                    let s1 = null;
                    // the M15 chart and the M5 chart are both read; each setup is announced once
                    for (const [tf, days] of [[900, 4], [300, 2]]) {
                      const tn = smcTouch.tfName(tf);
                      entry.smc[tn] = {};
                      const out = entry.smc[tn];
                      try {
                        if (!s1) s1 = await withRetry(() => deriv.getCandles(client, symbol, 60, 0.25));
                        let s15 = await closedCandles(client, sql, symbol, tf, days, snow);
                        // real traded volume (Binance for crypto, CME futures for indices / gold / forex) makes the POC a real one; without it the old method is used
                        if (String(process.env.SMC_REAL_VOLUME || 'on').toLowerCase() !== 'off') {
                            try { s15 = realVolume.withVolume(s15, await volumeFor(symbol, tf, snow)); out.volume = s15.some(c => c.volume > 0) ? 'real' : 'none'; } catch (e) { out.volume = `unavailable: ${e.message}`; }
                        }
                        const r = smcTouch.findSmcEntry(s15, s1, require('../engine').marketKind(info.market), snow, smcCfg, tf);
                        out.stage = r.stage;
                        out.note = r.note;
                        if (r.stage === 'waiting') summary.smc.waiting++;
                        // keep the setup for the MT5 robot (it matches its own signals against this list); markets the site does not signal are left out
                        try {
                            const uName = String(info.underlying_symbol_name || '');
                            const sendsThis = String(process.env.SMC_MARKETS || 'priority').toLowerCase() === 'all' || smcTouch.isPriority(uName) || String(info.market || '').toLowerCase() === 'cryptocurrency' || (/^(gold|gbp\/usd)\b/i.test(uName) && r.side === 'SELL');
                            if (sql && sendsThis && (r.stage === 'waiting' || r.stage === 'touched') && r.zone) {
                                await store.saveSmcWaiting(sql, { name: uName, tf, side: r.side, entry: r.entry, stopLoss: r.stopLoss, takeProfit: r.takeProfit, zoneTop: r.zone.top, zoneBottom: r.zone.bottom, stage: r.stage, now: snow });
                            } else if (sql && sendsThis) {
                                await store.dropSmcWaiting(sql, uName, tf);
                            }
                        } catch (e) { out.waitingList = `not saved: ${e.message}`; }
                        if (r.stage === 'touched') {
                            const sc = news.currenciesFor(symbol, info.market);
                            const sn = sc.length && newsData.events.length ? news.check(sc, newsData.events, snow, newsCfg) : {};
                            if (sn.blackout) {
                                // high-impact news around this market: hold the alert (nothing saved, so it can still go out if the setup is fresh after the news)
                                out.skipped = `News blackout: ${news.describe(sn.blackout, snow)}`;
                                summary.smc.newsHeld++;
                                continue;
                            }
                            // the signal machine only runs on the markets that respect the strategy (US indices, USD/CHF, NZD/USD, USD/JPY) plus crypto, plus Gold and GBP/USD SELL only; SMC_MARKETS=all brings the rest back
                            if (String(process.env.SMC_MARKETS || 'priority').toLowerCase() !== 'all' && !smcTouch.isPriority(info.underlying_symbol_name) && String(info.market || '').toLowerCase() !== 'cryptocurrency' && !(/^(gold|gbp\/usd)\b/i.test(String(info.underlying_symbol_name || '')) && r.side === 'SELL')) {
                                out.skipped = 'Not one of the markets that respect the strategy (or crypto)';
                                continue;
                            }
                            if (smcCfg.sessions.length && !smcCfg.sessions.includes(smcTouch.sessionKey(r.touchTime))) {
                                out.skipped = `Outside the chosen trading hours (${smcCfg.sessions.join(', ')})`;
                                continue;
                            }
                            // the 1h chart is read for information only
                            let htf = null;
                            try {
                                const h1 = await closedCandles(client, sql, symbol, 3600, 10, snow);
                                const eng = require('../engine');
                                const ctl = require('../smc-control').readControl(h1, eng.atr(h1, 14));
                                htf = smcTouch.htfNote(ctl, r.side);
                            } catch (e) { out.htf = `unavailable: ${e.message}`; }
                            // top-down: the 1h chart gives the direction. A signal against the 1h control is not sent (SMC_HTF=off turns this filter off).
                            // the 4h chart gives the direction first; it must not disagree either (an unreadable 4h chart does not block)
                            let h4 = null;
                            try {
                                const c4 = await closedCandles(client, sql, symbol, 14400, 30, snow);
                                h4 = smcTouch.htfNote(require('../smc-control').readControl(c4, require('../engine').atr(c4, 14)), r.side);
                            } catch (e) { out.htf4 = `unavailable: ${e.message}`; }
                            if (h4 && !h4.agrees && String(process.env.SMC_HTF || 'on').toLowerCase() !== 'off' && String(process.env.SMC_HTF_4H || 'off').toLowerCase() === 'on') { // the 4h chart is only used when SMC_HTF_4H=on; by default the 1h chart decides
                                out.skipped = `Against the 4h direction: ${h4.text}`;
                                summary.smc.htfSkipped = (summary.smc.htfSkipped || 0) + 1;
                                continue;
                            }
                            if (htf && !htf.agrees && String(process.env.SMC_HTF || 'on').toLowerCase() !== 'off') {
                                out.skipped = `Against the 1h direction: ${htf.text}`;
                                summary.smc.htfSkipped = (summary.smc.htfSkipped || 0) + 1;
                                continue;
                            }
                            const text = smcTouch.formatSmcEntry(r, info.underlying_symbol_name, smcCfg, { siteUrl: core.signalsPageUrl(), symbol, newsNote: sn.upcoming ? news.newsNote(sn.upcoming, snow) : null, htf });
                            const btns = smcTouch.isPriority(info.underlying_symbol_name) ? smcTouch.priorityButtons(smcTouch.tradeLink(core.signalsPageUrl(), symbol, r.side)) : [];
                            const alertKey = `${symbol}|smc-${r.side.toLowerCase()}|${r.key}`;
                            if (!write) {
                                out.wouldSend = text;
                            } else if (await store.claimAlert(sql, alertKey)) {
                                try {
                                    await send(async () => {
                                        // the chart picture goes with the alert; if it cannot be drawn the text is sent alone
                                        try {
                                            try { const rs = require('@resvg/resvg-js'); if (typeof rs.ready === 'function') await rs.ready(); } catch (e) { /* real renderer needs no start-up */ }
                                            const forming = smcTouch.formingFromMinutes(s1, snow, tf);
                                            const closedNow = s15.filter(c => c.time + tf <= snow);
                                            const png = smcChart.renderSmcPng({ candles: forming ? [...closedNow, forming] : closedNow, result: r, symbolName: info.underlying_symbol_name, cfg: smcCfg, tf });
                                            return await sendTelegramPhoto(png, text, { buttons: btns });
                                        } catch (picErr) {
                                            console.error('signal-watch-mtf: smc chart picture failed, sending text only:', picErr.message);
                                            out.picture = `failed: ${picErr.message}`;
                                        }
                                        return sendTelegram(text, { buttons: btns });
                                    });
                                    out.sent = true;
                                    summary.smc.alerts++;
                                    // open it on every account that has auto-trade on and ticked this market (never holds up or breaks the alert)
                                    {
                                        try {
                                            // write the signal down first (it is never lost), then try to open it; the every-minute check retries for 5 minutes
                                            const AT = require('../auto-trade');
                                            await AT.enqueueSignal(sql, { symbol, side: r.side === 'BUY' ? 'BUY' : 'SELL', name: info.underlying_symbol_name, multiplier: smcCfg.multiplier });
                                            out.autoTrade = await Promise.race([
                                                AT.processQueue(sql),
                                                new Promise(resolve => setTimeout(() => resolve('timed out (the every-minute check will keep trying)'), 15000)),
                                            ]);
                                        } catch (atErr) {
                                            out.autoTrade = `failed: ${atErr.message}`;
                                            console.error('signal-watch-mtf: auto-trade failed:', atErr.message);
                                        }
                                    }
                                    // remember the trade, so a message goes out when its take profit is reached
                                    try {
                                        await smcResult.recordTrade(sql, { key: alertKey, symbol, symbolName: info.underlying_symbol_name, side: r.side === 'BUY' ? 'BUY' : 'SELL', tf, entry: r.entry, takeProfit: smcTouch.stakeTpPrice(r.entry, smcCfg, r.side === 'BUY' ? 'BUY' : 'SELL'), multiplier: smcCfg.multiplier, tpMultiple: smcCfg.tpMultiple, entryTime: r.touchTime, plan: r });
                                        // only to look at later: how busy the market was at this signal. Never changes the signal; failures are ignored.
                                        await require('../volume-note').saveVolume(sql, alertKey, info.underlying_symbol_name, r.touchTime);
                                    } catch (recErr) {
                                        console.error('signal-watch-mtf: could not remember the smc trade:', recErr.message);
                                    }
                                } catch (err) {
                                    await store.releaseAlert(sql, alertKey); // let the next run try again
                                    out.sent = `failed: ${err.message}`;
                                    console.error('signal-watch-mtf: smc send failed:', err.message);
                                }
                            } else {
                                out.skipped = 'Already sent for this setup';
                            }
                        }
                      } catch (err) {
                        entry.smc[tn] = { error: err.message };
                        console.error(`signal-watch-mtf: smc ${tn} ${symbol} failed:`, err.message);
                      }
                    }
                }
                if (smcOnly) return; // Smart Money only: nothing else is analysed or sent

                const seen = states.get(symbol);
                if (!force && seen && seen.lastCandle >= expected) {
                    entry.skipped = 'No new closed M5 candle since the last check';
                    summary.noNewCandle++;
                    return;
                }

                const [c15, c5] = await Promise.all([deriv.getCandles(client, symbol, 900, 5), deriv.getCandles(client, symbol, 300, 2)]);
                const now = Math.floor(Date.now() / 1000);
                const a = mtf.analyseMtf(c15, c5, now);
                const closed5 = c5.filter(c => c.time + MTF_TF <= now);
                summary.analysed++;
                if (approachCfg.enabled) {
                    try {
                        entry.approach = await approachMod.runApproach({
                            symbol, symbolName: info.underlying_symbol_name, kind: require('../engine').marketKind(info.market), c5, now, cfg: approachCfg,
                            deps: { sql, write, send, deliver: deliverSignal, store, siteUrl: core.signalsPageUrl() },
                        });
                        summary.approach.alerts += (entry.approach.sent || []).filter(x => !String(x).includes('failed')).length;
                    } catch (err) {
                        entry.approach = { error: err.message };
                        console.error(`signal-watch-mtf: approach ${symbol} failed:`, err.message);
                    }
                }
                entry.signal = a.signal;
                entry.bias = a.bias;
                entry.m15 = a.m15Text;
                entry.m5 = a.m5Text;
                const lastClosedM5 = a.signalTime ? a.signalTime - MTF_TF : null; // open time of the latest closed M5 candle

                const runs = [{ id: MTF_STRATEGY_ID, name: MTF_STRATEGY_NAME, a, out: entry }];
                if (ictEnabled) {
                    const ia = ict.analyseIct(c15, c5, now);
                    entry.ict = { signal: ia.signal, bias: ia.bias, m5: ia.m5Text };
                    runs.push({ id: ICT_STRATEGY_ID, name: ICT_STRATEGY_NAME, a: ia, out: entry.ict });
                }
                let pdhResult = null;
                if (pdhEnabled) {
                    pdhResult = pdhMod.analysePreviousDay(c15, c5, now);
                    entry.pdh = { stage: pdhResult.stage, headline: pdhResult.headline };
                    runs.push({ id: PDH_STRATEGY_ID, name: PDH_STRATEGY_NAME, a: pdhAsRun(pdhResult), out: entry.pdh });

                    // Heads-up when price touches the level (after an Institutional Footprint). Not a trade: "do not enter yet". Once per level per market per day.
                    if (pdhResult.stage === 'watch' && pdhResult.alertKey) {
                        const wc = news.currenciesFor(symbol, info.market);
                        const wn = wc.length && newsData.events.length ? news.check(wc, newsData.events, now, newsCfg) : {};
                        const alertText = core.formatPdhWatchTelegram(pdhResult, info.underlying_symbol_name, { siteUrl: core.signalsPageUrl(), newsNote: wn.upcoming ? news.newsNote(wn.upcoming, now) : null });
                        if (!write) {
                            entry.pdh.wouldAlert = alertText;
                        } else {
                            const alertKey = `${symbol}|pdh-watch|${pdhResult.alertKey}`;
                            if (await store.claimAlert(sql, alertKey)) {
                                try {
                                    await send(() => sendTelegram(alertText));
                                    entry.pdh.alert = 'sent';
                                    summary.pdh.alerts++;
                                } catch (err) {
                                    await store.releaseAlert(sql, alertKey); // let the next run try again
                                    entry.pdh.alert = `failed: ${err.message}`;
                                    console.error('signal-watch-mtf: PDH alert failed:', err.message);
                                }
                            } else {
                                entry.pdh.alert = 'already sent today for this level';
                            }
                        }
                    }
                }
                if (grabEnabled) {
                    entry.grab = {};
                    try {
                        const g5 = (await deriv.getCandles(client, symbol, 300, 3)).filter(c => c.time + MTF_TF <= now);
                        const gr = grabMod.analyseGrab(g5, now, require('../engine').marketKind(info.market));
                        entry.grab = { stage: gr.stage, headline: gr.headline };
                        if (gr.stage === 'none') summary.grab.waiting++;
                        else {
                            const gc = news.currenciesFor(symbol, info.market);
                            const gn = gc.length && newsData.events.length ? news.check(gc, newsData.events, now, newsCfg) : {};
                            const newsNote = gn.upcoming ? news.newsNote(gn.upcoming, now) : null;
                            const isSignal = gr.stage === 'signal';
                            const tp = isSignal ? grabTg.targets(gr.side, gr.entry, grabCfg) : null;
                            const text = isSignal ? grabTg.formatGrabSignal(gr, info.underlying_symbol_name, grabCfg, { siteUrl: core.signalsPageUrl(), newsNote }) : grabTg.formatGrabWatch(gr, info.underlying_symbol_name, { siteUrl: core.signalsPageUrl(), newsNote });
                            const input = { candles: g5, result: gr, symbolName: info.underlying_symbol_name, cfg: grabCfg, tp };
                            const alertKey = `${symbol}|grab-${isSignal ? 'signal' : 'watch'}|${isSignal ? gr.setupId : gr.alertKey}`;
                            if (isSignal && gn.blackout) {
                                entry.grab.skipped = `News blackout: ${news.describe(gn.blackout, now)}`;
                                summary.grab.newsHeld++;
                            } else if (!write) {
                                entry.grab.wouldSend = text;
                                if (isSignal) { try { entry.grab.picture = `ok (${require('../signal-chart-grab').renderGrabPng(input).length} bytes)`; } catch (err) { entry.grab.picture = `would fail: ${err.message}`; } }
                            } else if (isSignal && grabCfg.cooldownMin > 0 && (await store.hasRecentAlert(sql, `${symbol}|grab-signal|`, grabCfg.cooldownMin))) {
                                entry.grab.skipped = `Cool-down: a stop-hunt signal was already sent for this market in the last ${grabCfg.cooldownMin} minutes`;
                            } else if (await store.claimAlert(sql, alertKey)) {
                                try {
                                    if (isSignal) await send(() => grabTg.deliverGrab(text, input));
                                    else await send(() => sendTelegram(text));
                                    entry.grab.sent = true;
                                    if (isSignal) summary.grab.signals++; else summary.grab.alerts++;
                                } catch (err) {
                                    await store.releaseAlert(sql, alertKey);
                                    entry.grab.sent = `failed: ${err.message}`;
                                    console.error('signal-watch-mtf: grab send failed:', err.message);
                                }
                            } else {
                                entry.grab.skipped = 'Already sent before';
                            }
                        }
                    } catch (err) {
                        entry.grab.error = err.message;
                        console.error(`signal-watch-mtf: grab ${symbol} failed:`, err.message);
                    }
                }
                for (const run of runs) {
                    const { a: ra, out } = run;
                    const isIct = run.id === ICT_STRATEGY_ID;
                    const isPdh = run.id === PDH_STRATEGY_ID;
                    const count = isIct ? summary.ict : isPdh ? summary.pdh : summary;
                    out.reasons = ra.reasons;
                    if (ra.signal === 'WAIT' || !ra.plan) {
                        count.waiting++;
                        continue;
                    }
                    const ccys = news.currenciesFor(symbol, info.market);
                    const nw = ccys.length && newsData.events.length ? news.check(ccys, newsData.events, now, newsCfg) : {};
                    if (openNow.has(`${symbol}|${run.name}`)) {
                        out.skipped = 'A trade from this strategy is still open for this market';
                    } else if (nw.blackout) {
                        out.skipped = `News blackout: ${news.describe(nw.blackout, now)}`;
                        count.newsHeld = (count.newsHeld || 0) + 1;
                    } else if (!dry && cooldownMin > 0 && (await store.hasRecentSignal(sql, symbol, MTF_TF, cooldownMin, run.name))) {
                        out.skipped = `Cool-down: a signal was already sent for this market in the last ${cooldownMin} minutes`;
                    } else {
                        const sig = {
                            // one signal per setup: the setup id stays the same while the same setup is still valid (older analysis results without one: per confirming candle)
                            key: `${symbol}|${isIct ? 'ict' : isPdh ? 'pdh' : 'mtf'}|${ra.setupId || `${ra.plan.side}|${ra.signalTime}`}`,
                            symbol,
                            symbolName: info.underlying_symbol_name,
                            market: info.market,
                            strategyId: run.id,
                            strategyName: run.name,
                            timeframe: MTF_TF,
                            side: ra.plan.side,
                            entry: ra.plan.entry,
                            stopLoss: ra.plan.stopLoss,
                            takeProfit: ra.plan.takeProfit,
                            rr: ra.plan.rr,
                            time: lastClosedM5,
                            m15Text: ra.m15Text,
                            m5Text: ra.m5Text,
                            newsNote: nw.upcoming ? news.newsNote(nw.upcoming, now) : null,
                            ...(isPdh
                                ? {
                                      takeProfit2: pdhResult.plan.takeProfit2,
                                      levelName: pdhResult.levelName,
                                      levelPrice: pdhResult.levelPrice,
                                      footprintCount: pdhResult.footprint.count,
                                      sweepPrice: pdhResult.sweep ? pdhResult.sweep.price : pdhResult.levelPrice,
                                      rejectionClose: pdhResult.rejection.close,
                                  }
                                : {}),
                        };
                        const text = () => (isPdh ? core.formatPdhEntryTelegram(sig, { siteUrl: core.signalsPageUrl(), newsNote: sig.newsNote }) : core.formatMtfTelegram(sig, { siteUrl: core.signalsPageUrl(), newsNote: sig.newsNote }));
                        const chartInput = { candles: closed5.slice(-120), analysis: {}, signal: sig };
                        if (!write) {
                            out.wouldSend = text();
                            try { out.picture = `ok (${chart.renderChartPng(chartInput).length} bytes)`; } catch (err) { out.picture = `would fail: ${err.message}`; }
                        } else {
                            const id = await store.insertSignal(sql, sig);
                            if (id === null) {
                                out.skipped = 'Already sent before (duplicate)';
                            } else {
                                out.saved = true;
                                count.signalsSaved++;
                                openNow.add(`${symbol}|${run.name}`);
                                try {
                                    const sent = await send(() => deliverSignal(text(), chartInput));
                                    await store.markTelegramSent(sql, id, sent.messageId);
                                    out.telegram = 'sent';
                                    out.picture = sent.picture;
                                    count.telegramSent++;
                                } catch (err) {
                                    out.telegram = `failed: ${err.message}`;
                                    console.error('signal-watch-mtf: Telegram failed:', err.message);
                                }
                            }
                        }
                    }
                }
                if (write && lastClosedM5) await store.setLastCandle(sql, symbol, MTF_TF, lastClosedM5);
            } catch (err) {
                entry.error = err.message;
                report.ok = false;
                summary.errors++;
                console.error(`signal-watch-mtf: ${symbol} failed:`, err.message);
            }
        };

        for (let i = 0; i < symbols.length; i += cfg.concurrency) {
            if (Date.now() - started > cfg.budgetMs) {
                summary.deferred = symbols.length - i;
                report.deferredFirst = symbols.slice(i, i + 10);
                break;
            }
            await Promise.all(symbols.slice(i, i + cfg.concurrency).map(processSymbol));
            if (i + cfg.concurrency < symbols.length) await sleep(cfg.batchGapMs);
        }
    } catch (err) {
        report.ok = false;
        report.error = err.message;
        console.error('signal-watch-mtf: run failed:', err.message);
    } finally {
        client.close();
    }

    report.elapsedMs = Date.now() - started;
    res.status(200).json(report); // 200 even when part of a run failed: the next minute tries again
};
