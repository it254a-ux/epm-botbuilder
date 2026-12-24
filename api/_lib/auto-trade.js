// Auto-trade on priority signals, on the server (so it keeps trading when the browser is closed).
//
// How it works
//   - The person turns it on in the Forex Live trade panel. The page sends the Deriv login (access + refresh token) of the account
//     it is using. It is stored ENCRYPTED (AES-256-GCM) in the database; the key comes from AUTOTRADE_SECRET (or SIGNALS_SECRET).
//   - When a priority-market Smart Money signal goes out, openForSignal() opens one multiplier trade on every account that has it on.
//     No take profit. The most a trade can lose is the whole stake (Deriv's own stop-out); a smaller stop loss can be chosen (settings.stopLoss < 1).
//   - monitor() (called every minute by a cron service, see api/auto-trade.js) watches the open trades and moves the profit lock up:
//         profit reaches +0.35x stake  -> locks +0.35x      (the lock sits exactly at the level reached)
//         +0.50x -> +0.50x    +0.70x -> +0.70x    +0.90x -> +0.90x    +1.10x -> +1.10x
//     The profit is the bot's OWN calculation from the live price (price move x multiplier x stake, so a trade starts at exactly zero);
//     Deriv's figure is used only when the prices are missing.
//     The lock only goes up. When the profit falls back to the lock, the trade is closed at the market price.
//   - Safety: the person picks the account (demo or real) on the page, a limit of trades per day, a stop after some losses in a row,
//     a limit of trades open at once, and an admin master switch (AUTO_TRADE_OFF=on stops everything).
//
// Nothing here talks to Deriv by itself: `deps.session(record)` returns the connection, so the logic can be tested with a fake.
const crypto = require('crypto');

const DEFAULTS = { stake: 1, maxPerDay: 10, maxLosses: 3, maxOpen: 2, room: 0, stopLoss: 1, multiplier: 100 };

/** The market groups a person can tick on the Auto-trade card. The names are the signal market names. */
const MARKET_GROUPS = {
    indices: ['Wall Street 30', 'US Tech 100', 'US 500'],
    europe: ['Germany 40', 'France 40', 'UK 100', 'Euro 50', 'Netherlands 25', 'Spain 35', 'Swiss 20'],
    asia: ['Australia 200', 'Japan 225', 'Hong Kong 50'],
    respecting: ['Wall Street 30', 'US Tech 100', 'US 500', 'USD/CHF', 'NZD/USD', 'USD/JPY'],
    slow: ['USD/CHF', 'NZD/USD', 'USD/JPY'],
    partly: ['AUD/USD', 'GBP/USD', 'EUR/USD'],
    crypto: ['BTC/USD', 'ETH/USD'],
    gold: ['Gold/USD'],
    cad: ['USD/CAD'],
};
/** The Deriv symbol of a signal market name (the MT5 robot sends the name only). '' when the market is not one auto-trade knows. */
const NAME_SYMBOLS = {
    'Wall Street 30': 'OTC_DJI', 'US Tech 100': 'OTC_NDX', 'US 500': 'OTC_SPC', 'Gold/USD': 'frxXAUUSD',
    'Germany 40': 'OTC_GDAXI', 'UK 100': 'OTC_FTSE', 'France 40': 'OTC_FCHI', 'Japan 225': 'OTC_N225', 'Australia 200': 'OTC_AS51',
    'Netherlands 25': 'OTC_AEX', 'Hong Kong 50': 'OTC_HSI', 'Spain 35': 'OTC_IBEX35', 'Swiss 20': 'OTC_SSMI', 'Euro 50': 'OTC_SX5E',
    'BTC/USD': 'cryBTCUSD', 'ETH/USD': 'cryETHUSD',
};
// other names the MT5 robot uses for the same markets (the broker's own symbol names)
const NAME_ALIASES = {
    'us100.cash': 'US Tech 100', 'us tech 100': 'US Tech 100', 'nas100': 'US Tech 100', 'ustec': 'US Tech 100',
    'us500.cash': 'US 500', 'us sp 500': 'US 500', 'us500': 'US 500', 'spx500': 'US 500',
    'us30.cash': 'Wall Street 30', 'us30': 'Wall Street 30', 'wall street 30': 'Wall Street 30', 'dj30': 'Wall Street 30',
    'uk100.cash': 'UK 100', 'europe 50': 'Euro 50', 'euro stoxx 50': 'Euro 50', 'uk100': 'UK 100', 'ger40.cash': 'Germany 40', 'de40.cash': 'Germany 40',
    'fra40.cash': 'France 40', 'jp225.cash': 'Japan 225', 'aus200.cash': 'Australia 200',
    'xauusd': 'Gold/USD', 'btcusd': 'BTC/USD', 'ethusd': 'ETH/USD',
};
/** The site's market name for a name the robot sent. */
const canonName = name => {
    const n = String(name || '').trim();
    if (NAME_ALIASES[n.toLowerCase()]) return NAME_ALIASES[n.toLowerCase()];
    return /^[A-Z]{6}$/.test(n) ? `${n.slice(0, 3)}/${n.slice(3)}` : n; // EURUSD -> EUR/USD
};
const symbolOfName = name => {
    const n = canonName(name);
    if (NAME_SYMBOLS[n]) return NAME_SYMBOLS[n];
    return /^[A-Z]{3}\/[A-Z]{3}$/.test(n) ? `frx${n.replace('/', '')}` : '';
};
const DEFAULT_GROUPS = ['indices'];
const cleanGroups = v => {
    const list = Array.isArray(v) ? v.map(x => String(x)).filter(x => Object.prototype.hasOwnProperty.call(MARKET_GROUPS, x)) : [];
    return list.length ? [...new Set(list)] : DEFAULT_GROUPS.slice();
};
const ALL_MARKETS = [...new Set(Object.values(MARKET_GROUPS).flat())];
/** The markets ticked one by one inside the groups (an older save without them keeps every market of the ticked groups). */
const cleanMarkets = v => {
    const list = Array.isArray(v) ? v.map(x => String(x)).filter(x => ALL_MARKETS.includes(x)) : [];
    return [...new Set(list)];
};
const LEVELS = [0.35, 0.5, 0.7, 0.9, 1.1];
/** The first lock is triggered at LEVELS[0]. The service is free for now: flip this to require a subscription later. */
const FREE_FOR_NOW = true;

const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const money = v => Math.round(v * 100) / 100;

/** Keeps every setting inside sensible limits (the page and the server both pass through this). */
function cleanSettings(raw = {}) {
    return {
        stake: clamp(money(num(raw.stake, DEFAULTS.stake)), 0.35, 1000),
        maxPerDay: clamp(Math.round(num(raw.maxPerDay, DEFAULTS.maxPerDay)), 1, 100),
        maxLosses: clamp(Math.round(num(raw.maxLosses, DEFAULTS.maxLosses)), 1, 20),
        maxOpen: clamp(Math.round(num(raw.maxOpen, DEFAULTS.maxOpen)), 1, 10),
        room: clamp(Math.round(num(raw.room, DEFAULTS.room) * 100) / 100, 0, 0.3),
        stopLoss: clamp(Math.round(num(raw.stopLoss, DEFAULTS.stopLoss) * 100) / 100, 0.1, 1),
        multiplier: clamp(Math.round(num(raw.multiplier, DEFAULTS.multiplier)), 1, 1000),
        groups: cleanGroups(raw.groups),
        markets: cleanMarkets(raw.markets),
        allDay: raw.allDay === true || raw.allDay === 'true',
    };
}

// ---------- the profit lock ladder ----------
/** The highest ladder level this profit (as a multiple of the stake) has reached, or null. */
function levelReached(frac) {
    let level = null;
    for (const l of LEVELS) if (frac >= l - 1e-9) level = l;
    return level;
}

/**
 * One look at an open trade. `trade` has peak (best profit so far) and lock (the locked profit, a multiple of the stake, or null).
 * Returns the new peak and lock, and whether the trade must be closed now (profit fell back to the lock).
 */
function decide(trade, profit, stake, room) {
    const peak = Math.max(Number(trade.peak) || 0, profit);
    const level = levelReached(peak / stake);
    let lock = trade.lock === null || trade.lock === undefined ? null : Number(trade.lock);
    if (level !== null) {
        const newLock = Math.round((level - room) * 10000) / 10000;
        if (lock === null || newLock > lock) lock = newLock;
    }
    return { peak, lock, close: lock !== null && profit / stake <= lock + 1e-9 };
}

// ---------- the stored token ----------
function secretKey(env = process.env) {
    const material = env.AUTOTRADE_SECRET || env.SIGNALS_SECRET || env.TURSO_AUTH_TOKEN;
    if (!material) throw new Error('The server has no secret to protect the token with (set AUTOTRADE_SECRET).');
    return crypto.createHash('sha256').update(String(material)).digest();
}
function encrypt(obj, env = process.env) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', secretKey(env), iv);
    const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}
function decrypt(text, env = process.env) {
    const [v, iv, tag, data] = String(text || '').split('.');
    if (v !== 'v1') throw new Error('Unreadable stored login.');
    const d = crypto.createDecipheriv('aes-256-gcm', secretKey(env), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8'));
}

// ---------- storage: one small JSON row per account, in app_values ----------
let tableReady = false;
async function ensureTable(sql) {
    if (tableReady) return;
    await sql`CREATE TABLE IF NOT EXISTS app_values (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    tableReady = true;
}
const recKey = id => `auto_trade:${String(id).toUpperCase()}`;
async function loadRecord(sql, id) {
    await ensureTable(sql);
    const rows = await sql`SELECT value FROM app_values WHERE key = ${recKey(id)} LIMIT 1`;
    if (!rows.length) return null;
    try { return JSON.parse(rows[0].value); } catch { return null; }
}
async function saveRecord(sql, rec) {
    await ensureTable(sql);
    const value = JSON.stringify(rec);
    await sql`INSERT INTO app_values (key, value, updated_at) VALUES (${recKey(rec.accountId)}, ${value}, now())
              ON CONFLICT (key) DO UPDATE SET value = ${value}, updated_at = now()`;
}
async function listAccountIds(sql) {
    await ensureTable(sql);
    const rows = await sql`SELECT key FROM app_values WHERE key LIKE 'auto_trade:%'`;
    return rows.map(r => String(r.key).slice('auto_trade:'.length));
}

const today = now => new Date(now).toISOString().slice(0, 10);
/** A record seen on a new day starts its daily count again. */
function rollDay(rec, now) {
    const d = today(now);
    if (rec.day !== d) { rec.day = d; rec.tradesToday = 0; }
    return rec;
}
const openTrades = rec => (rec.trades || []).filter(t => t.status === 'open');

/** The public view of a record (never any token). */
function publicView(rec, now = Date.now()) {
    if (!rec) return { enabled: false, saved: false, settings: cleanSettings({}), trades: [] };
    rollDay(rec, now);
    return {
        saved: true,
        enabled: !!rec.enabled,
        accountId: rec.accountId,
        accountType: rec.accountType,
        currency: rec.currency,
        settings: rec.settings,
        tradesToday: rec.tradesToday || 0,
        lossStreak: rec.lossStreak || 0,
        note: rec.note || '',
        lastSkip: rec.lastSkip || null,
        free: FREE_FOR_NOW,
        trades: (rec.trades || []).slice(-15).reverse(),
    };
}

// ---------- Deriv login (the same calls the website makes) ----------
const apiBase = (env = process.env) => env.DERIV_API_BASE || (env.NEXT_PUBLIC_DERIV_ENV === 'preview'
    ? 'https://staging-api.derivws.com/trading/v1/options' : 'https://api.derivws.com/trading/v1/options');
const authBase = (env = process.env) => env.DERIV_AUTH_BASE || (env.NEXT_PUBLIC_DERIV_ENV === 'preview'
    ? 'https://staging-auth.deriv.com/oauth2' : 'https://auth.deriv.com/oauth2');

/** Checks that this access token really belongs to this account (asks Deriv). Returns the account row. */
async function verifyAccount(accessToken, clientId, accountId, fetchFn = fetch, env = process.env) {
    const res = await fetchFn(`${apiBase(env)}/accounts`, { headers: { Authorization: `Bearer ${accessToken}`, 'Deriv-App-ID': String(clientId) } });
    if (!res.ok) throw new Error('Deriv did not accept this login. Sign in again.');
    const list = ((await res.json()).data) || [];
    const acc = list.find(a => String(a.account_id).toUpperCase() === String(accountId).toUpperCase());
    if (!acc) throw new Error('That account is not on this login.');
    return acc;
}

/** Gives back a working access token, refreshing it when it is about to expire. Updates `rec.login` (encrypted) when refreshed. */
async function freshLogin(rec, now, fetchFn = fetch, env = process.env) {
    const login = decrypt(rec.login, env);
    if (login.expires_at && login.expires_at - 90 > Math.floor(now / 1000)) return login;
    // Deriv gives websites no refresh token: the login lasts until it expires (about 30 days), then the person signs in again
    if (!login.refresh_token) throw new Error('The Deriv login has expired. Sign in on the site again and turn auto-trade on again.');
    const res = await fetchFn(`${authBase(env)}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: login.refresh_token, client_id: String(rec.clientId) }).toString(),
    });
    if (!res.ok) throw new Error(`The Deriv login expired and could not be renewed (${res.status}). Turn auto-trade on again on the site.`);
    const t = await res.json();
    const next = {
        access_token: t.access_token,
        refresh_token: t.refresh_token || login.refresh_token,
        expires_at: t.expires_at ?? Math.floor(now / 1000) + Number(t.expires_in || 3600),
    };
    rec.login = encrypt(next, env);
    return next;
}

/** A connected, already signed-in Deriv socket for this account (the OTP address the website uses). */
async function openSession(rec, now = Date.now(), env = process.env) {
    // Deriv sometimes answers 429 (too many requests) to the connection from the website's server: ask again a few times, each time with a fresh address
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await new Promise(r => setTimeout(r, attempt * 1500));
        try {
            const login = await freshLogin(rec, now, fetch, env);
            const res = await fetch(`${apiBase(env)}/accounts/${rec.accountId}/otp`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${login.access_token}`, 'Deriv-App-ID': String(rec.clientId) },
            });
            if (!res.ok) throw new Error(`Could not open a trading session (${res.status}).`);
            const url = ((await res.json()).data || {}).url;
            return await require('./deriv').connect(url);
        } catch (e) {
            lastErr = e;
            if (!/429|Too Many|rate/i.test(String(e && e.message))) throw e;
            // Deriv says how long to wait ("asks to wait 30s"): asking again sooner only makes the limit last longer, so stop here;
            // the waiting line tries again after that time
            const wait = /asks to wait (\d+)s/.exec(String(e.message));
            if (wait && Number(wait[1]) > 8) break;
        }
    }
    throw lastErr;
}

// ---------- opening a trade ----------
const CONTRACT = { BUY: 'MULTUP', SELL: 'MULTDOWN' };
function buyRequest(rec, sig) {
    const s = rec.settings;
    return {
        buy: '1',
        price: s.stake,
        parameters: {
            contract_type: CONTRACT[sig.side === 'BUY' ? 'BUY' : 'SELL'],
            underlying_symbol: sig.symbol,
            currency: rec.currency,
            basis: 'stake',
            amount: s.stake,
            multiplier: s.multiplier,
            ...(s.stopLoss < 1 ? { limit_order: { stop_loss: money(s.stake * s.stopLoss) } } : {}),
        },
    };
}

// Auto-trade skips the New York evening (16:00-21:00 GMT) and late night: its signals lost more than they won so far.
// It trades the Asian, London and London+New York overlap hours. Change with AUTO_TRADE_SESSIONS="asian,london,overlap,newyork".
const sessionOf = ms => {
    const h = new Date(ms).getUTCHours();
    return h < 7 ? 'asian' : h < 12 ? 'london' : h < 16 ? 'overlap' : h < 21 ? 'newyork' : 'late';
};
const allowedSessions = (env = process.env) => String(env.AUTO_TRADE_SESSIONS === undefined ? 'asian,london,overlap' : env.AUTO_TRADE_SESSIONS).split(',').map(x => x.trim().toLowerCase()).filter(Boolean);

/** Why this account must not open another trade right now, or '' when it may. */
// Auto-trade trades only these markets (the three US indices). The premium signals for the other markets still go out; they are just not traded.
// Change with AUTO_TRADE_MARKETS="Name,Name".
const DEFAULT_AUTO_MARKETS = ['Wall Street 30', 'US Tech 100', 'US 500'];
const autoMarkets = (env = process.env) => (env.AUTO_TRADE_MARKETS ? String(env.AUTO_TRADE_MARKETS).split(',').map(x => x.trim()).filter(Boolean) : DEFAULT_AUTO_MARKETS);

/** The markets this account trades: the groups ticked on the card (an older saved account without groups keeps the old list). */
function marketsOf(rec, env = process.env) {
    const g = rec && rec.settings && rec.settings.groups;
    const own = rec && rec.settings && cleanMarkets(rec.settings.markets);
    if (own && own.length) return own;
    if (!Array.isArray(g) || !g.length) return autoMarkets(env);
    return [...new Set(cleanGroups(g).flatMap(id => MARKET_GROUPS[id]))];
}

function blockReason(rec, sig, now, env = process.env) {
    if (env.AUTO_TRADE_OFF === 'on') return 'switched off by the admin';
    if (!marketsOf(rec, env).some(m => m.toLowerCase() === String(sig.name || '').toLowerCase())) return 'not one of the ticked markets';
    if (!rec.enabled) return 'off';
    if (!(rec.settings && rec.settings.allDay) && !allowedSessions(env).includes(sessionOf(now))) return 'outside the auto-trade hours (00:00-16:00 GMT)';
    rollDay(rec, now);
    if ((rec.tradesToday || 0) >= rec.settings.maxPerDay) return 'daily trade limit reached';
    if (openTrades(rec).some(t => t.symbol === sig.symbol && t.side === sig.side)) return 'same trade already open';
    return '';
}

/**
 * A priority signal has gone out: open it on every account that has auto-trade on.
 * sig = { symbol: 'frxGBPUSD', side: 'BUY'|'SELL', name: 'Wall Street 30' }.  Never throws.
 */
async function openForSignal(sql, sig, deps = {}) {
    const now = (deps.now || Date.now)();
    const session = deps.session || openSession;
    const out = [];
    let ids = [];
    try { ids = await listAccountIds(sql); } catch (e) { return [{ error: e.message }]; }
    if (deps.skipIds) ids = ids.filter(id => !deps.skipIds.includes(id));
    for (const id of ids) {
        let rec;
        try {
            rec = await loadRecord(sql, id);
            if (!rec) continue;
            const why = blockReason(rec, sig, now, deps.env || process.env);
            if (why) {
                out.push({ account: id, skipped: why });
                rec.lastSkip = { at: Math.floor(now / 1000), name: sig.name || sig.symbol, side: sig.side, why };
                await saveRecord(sql, rec);
                continue;
            }
            const client = await session(rec, now);
            try {
                const res = await client.send(buyRequest(rec, sig));
                const b = res.buy || {};
                const contractId = b.contract_id;
                if (!contractId) throw new Error('Deriv did not return a trade number.');
                rec.tradesToday = (rec.tradesToday || 0) + 1;
                rec.trades = (rec.trades || []).concat({
                    id: contractId, symbol: sig.symbol, name: sig.name || sig.symbol, side: sig.side,
                    stake: rec.settings.stake, openedAt: Math.floor(now / 1000), peak: 0, lock: null, status: 'open', profit: null,
                }).slice(-60);
                rec.note = '';
                rec.lastSkip = null;
                out.push({ account: id, opened: contractId });
            } finally { try { client.close(); } catch { /* ignore */ } }
        } catch (e) {
            out.push({ account: id, error: e.message });
            if (rec) { rec.lastSkip = null; rec.note = `Last trade (${sig.name || sig.symbol} ${sig.side}) could not open: ${e.message}`.slice(0, 240); }
        }
        if (rec) { try { await saveRecord(sql, rec); } catch { /* ignore */ } }
    }
    return out;
}


/** A signal for a market Deriv does not offer: tell every account that has auto-trade on, so the card shows why nothing opened. Never throws. */
async function noteUnavailable(sql, sig, now = Date.now()) {
    try {
        for (const id of await listAccountIds(sql)) {
            const rec = await loadRecord(sql, id);
            if (!rec || !rec.enabled) continue;
            rec.lastSkip = { at: Math.floor(now / 1000), name: sig.name, side: sig.side, why: 'Deriv does not offer this market, so it cannot be traded' };
            await saveRecord(sql, rec);
        }
    } catch { /* ignore */ }
}

// ---------- the waiting line for signals ----------
// A signal is first written down (so it is never lost if the request is cut short), then opened. If Deriv refuses the connection, the
// every-minute check tries again for up to 2 minutes. Each account is settled once (opened, or skipped for a reason), so a trade is never doubled.
const QUEUE_PREFIX = 'auto_queue:';
const QUEUE_MAX_AGE_MS = 2 * 60 * 1000;   // a late entry is not the strategy's entry any more: after 2 minutes the signal is dropped (same as the robot's FreshSeconds)
const COOLDOWN_KEY = 'auto_cooldown';

async function enqueueSignal(sql, sig, now = Date.now()) {
    await ensureTable(sql);
    const key = `${QUEUE_PREFIX}${now}:${sig.symbol}:${sig.side}`;
    const value = JSON.stringify({ sig, at: now, settled: [] });
    await sql`INSERT INTO app_values (key, value, updated_at) VALUES (${key}, ${value}, now()) ON CONFLICT (key) DO NOTHING`;
    return key;
}

/** Works through the waiting signals. Returns a short report. Never throws. */
async function processQueue(sql, deps = {}) {
    const now = (deps.now || Date.now)();
    const report = [];
    try {
        await ensureTable(sql);
        // Deriv said "wait": every caller (the every-minute job, each signal post) leaves Deriv alone until then
        const cd = await sql`SELECT value FROM app_values WHERE key = ${COOLDOWN_KEY} LIMIT 1`;
        if (cd.length && now < Number(cd[0].value)) return [{ waiting: `Deriv asked to wait, next try in ${Math.ceil((Number(cd[0].value) - now) / 1000)}s` }];
        const rows = await sql`SELECT key, value FROM app_values WHERE key LIKE ${QUEUE_PREFIX + '%'} ORDER BY key`;
        for (const row of rows) {
            let item;
            try { item = JSON.parse(row.value); } catch { await sql`DELETE FROM app_values WHERE key = ${row.key}`; continue; }
            const age = now - Number(item.at || 0);
            const res = age > QUEUE_MAX_AGE_MS ? [] : await openForSignal(sql, { ...item.sig }, { ...deps, now: () => now, skipIds: item.settled || [] });
            const settledNow = res.filter(r => r.account && (r.opened || r.skipped)).map(r => r.account);
            const failed = res.filter(r => r.error || (r.account && !r.opened && !r.skipped));
            item.settled = [...new Set([...(item.settled || []), ...settledNow])];
            if (failed.length) item.lastError = String(failed[0].error || 'it did not open').slice(0, 200);
            const asked = failed.map(f => /asks to wait (\d+)s/.exec(String(f.error || ''))).find(Boolean);
            if (asked) {
                const until = String(now + (Number(asked[1]) + 2) * 1000);
                await sql`INSERT INTO app_values (key, value, updated_at) VALUES (${COOLDOWN_KEY}, ${until}, now()) ON CONFLICT (key) DO UPDATE SET value = ${until}, updated_at = now()`;
            }
            const give_up = age > QUEUE_MAX_AGE_MS;
            if (!failed.length || give_up) {
                if (give_up) {
                    // tell the accounts that never got it
                    try {
                        for (const id of await listAccountIds(sql)) {
                            if (item.settled.includes(id)) continue;
                            const rec = await loadRecord(sql, id);
                            if (!rec) continue;
                            rec.note = `Could not open ${item.sig.name || item.sig.symbol} ${item.sig.side} after trying for 2 minutes. Reason: ${item.lastError || 'Deriv would not connect'}`.slice(0, 300);
                            rec.lastSkip = null;
                            await saveRecord(sql, rec);
                        }
                    } catch { /* ignore */ }
                }
                await sql`DELETE FROM app_values WHERE key = ${row.key}`;
            } else {
                const value = JSON.stringify(item);
                await sql`UPDATE app_values SET value = ${value}, updated_at = now() WHERE key = ${row.key}`;
            }
            report.push({ signal: `${item.sig.name || item.sig.symbol} ${item.sig.side}`, ageSeconds: Math.round(age / 1000), results: res });
        }
    } catch (e) { report.push({ error: e.message }); }
    return report;
}

// ---------- watching the open trades ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Applies the finished result of a trade to the record (loss streak, auto-off). Returns a Telegram text when it switched itself off. */
function settle(rec, trade, profit) {
    trade.status = 'closed';
    trade.profit = money(profit);
    if (profit < 0) rec.lossStreak = (rec.lossStreak || 0) + 1; else rec.lossStreak = 0;
    if (rec.enabled && rec.lossStreak >= rec.settings.maxLosses) {
        rec.enabled = false;
        rec.note = `Stopped itself after ${rec.lossStreak} losses in a row.`;
        return `⏸ Auto-trade stopped itself on ${rec.accountId}: ${rec.lossStreak} losses in a row. Turn it on again on the site when you want.`;
    }
    return '';
}

/**
 * The bot's own profit for an open multiplier trade, as money: (price now - entry price) / entry price x multiplier x stake, the other way round for a
 * sell. It is the pure price move, so a trade starts at exactly zero (no fee or spread inside it). Null when the prices are missing (then Deriv's own figure is used).
 */
function ownProfit(c, stake) {
    const entry = Number(c.entry_spot ?? c.entry_tick);
    const cur = Number(c.current_spot ?? c.current_tick);
    const mult = Number(c.multiplier);
    const type = String(c.contract_type || '');
    if (!(entry > 0) || !Number.isFinite(cur) || !(mult > 0) || !(stake > 0)) return null;
    const dir = type === 'MULTUP' ? 1 : type === 'MULTDOWN' ? -1 : 0;
    if (!dir) return null;
    return ((cur - entry) / entry) * mult * stake * dir;
}

/**
 * Looks at every open trade of one account for `windowMs`, every `pollMs`: updates the peak / lock and closes a trade whose profit
 * fell back to its lock. Returns text messages to send (auto-off notices).
 */
async function watchAccount(sql, rec, { windowMs, pollMs, now, session }) {
    const msgs = [];
    if (!openTrades(rec).length) return msgs;
    const client = await session(rec, now());
    const stop = now() + windowMs;
    try {
        do {
            for (const t of openTrades(rec)) {
                let c;
                try { c = (await client.send({ proposal_open_contract: 1, contract_id: t.id })).proposal_open_contract; } catch (e) { continue; }
                if (!c) continue;
                const profit = Number(c.profit);
                if (c.is_sold === 1 || c.is_sold === true || c.status === 'sold' || c.status === 'won' || c.status === 'lost') {
                    const m = settle(rec, t, Number.isFinite(profit) ? profit : Number(c.sell_price) - Number(c.buy_price));
                    if (m) msgs.push(m);
                    continue;
                }
                const own = ownProfit(c, t.stake);
                const live = own !== null ? own : profit; // the bot's own calculation first; Deriv's figure only when the prices are missing
                if (!Number.isFinite(live)) continue;
                const d = decide(t, live, t.stake, 0) /* the lock sits exactly at the level reached */;
                t.peak = d.peak; t.lock = d.lock; t.profit = money(live);
                if (d.close) {
                    try {
                        const sold = await client.send({ sell: t.id, price: 0 });
                        const sp = sold.sell || {};
                        const final = Number.isFinite(Number(sp.sold_for)) ? Number(sp.sold_for) - t.stake : live;
                        const m = settle(rec, t, final);
                        if (m) msgs.push(m);
                    } catch (e) { rec.note = `Could not close trade ${t.id}: ${e.message}`.slice(0, 200); }
                }
            }
            if (!openTrades(rec).length) break;
            await saveRecord(sql, rec);
            if (now() + pollMs >= stop) break;
            await sleep(pollMs);
        } while (now() < stop);
    } finally { try { client.close(); } catch { /* ignore */ } }
    return msgs;
}

/** The every-minute job: watches the open trades of every account for about `windowMs`. */
async function monitor(sql, opts = {}) {
    const now = opts.now || Date.now;
    const session = opts.session || openSession;
    const windowMs = opts.windowMs ?? 40000;
    const pollMs = opts.pollMs ?? 3000;
    const report = [];
    const waiting = await processQueue(sql, { session, now });
    if (waiting.length) report.push({ waiting });
    let ids = [];
    try { ids = await listAccountIds(sql); } catch (e) { return [...report, { error: e.message }]; }
    await Promise.all(ids.map(async id => {
        try {
            const rec = await loadRecord(sql, id);
            if (!rec || !openTrades(rec).length) return;
            const msgs = await watchAccount(sql, rec, { windowMs, pollMs, now, session });
            await saveRecord(sql, rec);
            report.push({ account: id, open: openTrades(rec).length });
            if (opts.notify) for (const m of msgs) { try { await opts.notify(m); } catch { /* ignore */ } }
        } catch (e) { report.push({ account: id, error: e.message }); }
    }));
    return report;
}

module.exports = { noteUnavailable, canonName, symbolOfName, autoMarkets, marketsOf, MARKET_GROUPS, cleanGroups, cleanMarkets, ownProfit,
    DEFAULTS, LEVELS, FREE_FOR_NOW, cleanSettings, levelReached, decide, encrypt, decrypt, loadRecord, saveRecord, listAccountIds,
    publicView, listAccountIds, loadRecord, openSession, sessionOf, allowedSessions, verifyAccount, buyRequest, blockReason, openForSignal, enqueueSignal, processQueue, monitor, settle, rollDay, openTrades, apiBase, freshLogin,
};
