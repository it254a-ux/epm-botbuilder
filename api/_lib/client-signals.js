// The client signal mailbox.
// Your MT5 signal robot (EpmSmartMoneySignals2) posts every signal it sends. A client's trading bot (EpmClientBot) asks for the
// latest ones with its own access code. Each code can be switched off, and can run for a number of days counted from its first use.
// Tables are created the first time they are needed ("IF NOT EXISTS").
const crypto = require('crypto');

const prepared = new WeakSet();
const KEEP_SECONDS = 2 * 86400;      // old signals are removed
const SHOW_SECONDS = 15 * 60;        // clients only get signals newer than this

async function ensureTables(sql) {
    if (prepared.has(sql)) return;
    await sql`
        CREATE TABLE IF NOT EXISTS client_signals (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            side        TEXT NOT NULL,
            entry       DOUBLE PRECISION NOT NULL,
            stop_loss   DOUBLE PRECISION NOT NULL,
            target      DOUBLE PRECISION NOT NULL,
            tf          INTEGER NOT NULL,
            idea_fails  DOUBLE PRECISION,
            created_at  BIGINT NOT NULL
        )
    `;
    await sql`
        CREATE TABLE IF NOT EXISTS client_codes (
            code        TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            active      INTEGER NOT NULL DEFAULT 1,
            days        INTEGER NOT NULL DEFAULT 7,
            started_at  BIGINT,
            last_seen   BIGINT,
            created_at  BIGINT NOT NULL
        )
    `;
    // the plan the client bot draws on the chart (older tables get these columns automatically)
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS zone_top DOUBLE PRECISION`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS zone_bottom DOUBLE PRECISION`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS zone_start BIGINT`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS bos_level DOUBLE PRECISION`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS bos_from BIGINT`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS bos_to BIGINT`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS liq DOUBLE PRECISION`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS sweep DOUBLE PRECISION`;
    await sql`ALTER TABLE client_signals ADD COLUMN IF NOT EXISTS sweep_time BIGINT`;
    prepared.add(sql);
}

const num = v => (typeof v === 'number' ? v : Number(v));

/** Checks and saves one signal posted by the robot. Returns { ok, error }. */
async function saveSignal(sql, body, now) {
    const b = body && typeof body === 'object' ? body : {};
    const id = String(b.id || '');
    const name = String(b.name || '');
    const side = String(b.side || '').toUpperCase();
    const entry = num(b.entry), stop = num(b.stop), target = num(b.target), tf = Math.round(num(b.tf));
    const idea = b.ideaFails == null || b.ideaFails === '' ? null : num(b.ideaFails);
    if (!id || id.length > 120) return { ok: false, error: 'id is missing or too long' };
    if (!name || name.length > 60) return { ok: false, error: 'name is missing or too long' };
    if (side !== 'BUY' && side !== 'SELL') return { ok: false, error: 'side must be BUY or SELL' };
    if (![entry, stop, target].every(v => Number.isFinite(v) && v > 0)) return { ok: false, error: 'entry, stop and target must be numbers' };
    if (!Number.isFinite(tf) || tf < 60 || tf > 86400) return { ok: false, error: 'tf must be the candle length in seconds' };
    if (idea !== null && !Number.isFinite(idea)) return { ok: false, error: 'ideaFails must be a number' };
    // the plan to draw (all optional; 0 = not sent)
    const opt = v => (v == null || v === '' || !Number.isFinite(num(v)) || num(v) <= 0 ? 0 : num(v));
    const plan = {
        zoneTop: opt(b.zoneTop), zoneBottom: opt(b.zoneBottom), zoneStart: Math.round(opt(b.zoneStart)),
        bosLevel: opt(b.bosLevel), bosFrom: Math.round(opt(b.bosFrom)), bosTo: Math.round(opt(b.bosTo)),
        liq: opt(b.liq), sweep: opt(b.sweep), sweepTime: Math.round(opt(b.sweepTime)),
    };
    await ensureTables(sql);
    const had = await sql`SELECT id FROM client_signals WHERE id = ${id}`;
    await sql`
        INSERT INTO client_signals (id, name, side, entry, stop_loss, target, tf, idea_fails, created_at,
            zone_top, zone_bottom, zone_start, bos_level, bos_from, bos_to, liq, sweep, sweep_time)
        VALUES (${id}, ${name}, ${side}, ${entry}, ${stop}, ${target}, ${tf}, ${idea}, ${now},
            ${plan.zoneTop}, ${plan.zoneBottom}, ${plan.zoneStart}, ${plan.bosLevel}, ${plan.bosFrom}, ${plan.bosTo}, ${plan.liq}, ${plan.sweep}, ${plan.sweepTime})
        ON CONFLICT (id) DO NOTHING
    `;
    await sql`DELETE FROM client_signals WHERE created_at < ${now - KEEP_SECONDS}`;
    // inserted = false when the robot posts the same signal again (its retry), so Telegram is told only once
    return { ok: true, inserted: !had.length, signal: { id, name, side, entry, stop, target, tf, createdAt: now } };
}

/** The signals a client may take (the last 15 minutes), oldest first. */
async function listSignals(sql, now) {
    await ensureTables(sql);
    const rows = await sql`
        SELECT id, name, side, entry, stop_loss, target, tf, idea_fails, created_at,
            zone_top, zone_bottom, zone_start, bos_level, bos_from, bos_to, liq, sweep, sweep_time
        FROM client_signals WHERE created_at >= ${now - SHOW_SECONDS} ORDER BY created_at, id
    `;
    return rows.map(r => ({
        id: r.id, // the bot looks for the id first
        status: 'open',
        name: r.name,
        side: r.side,
        entry: Number(r.entry),
        stop: Number(r.stop_loss),
        target: Number(r.target),
        tf: Number(r.tf),
        ideaFails: r.idea_fails == null ? 0 : Number(r.idea_fails),
        ageSeconds: Math.max(0, now - Number(r.created_at)),
        // the plan to draw on the chart (times are GMT seconds; 0 = not sent)
        zoneTop: Number(r.zone_top || 0),
        zoneBottom: Number(r.zone_bottom || 0),
        zoneStart: Number(r.zone_start || 0),
        bosLevel: Number(r.bos_level || 0),
        bosFrom: Number(r.bos_from || 0),
        bosTo: Number(r.bos_to || 0),
        liq: Number(r.liq || 0),
        sweep: Number(r.sweep || 0),
        sweepTime: Number(r.sweep_time || 0),
    }));
}

/** Is this access code allowed right now? Starts its clock on the first use. Returns { ok, reason, name, expires }. */
async function checkCode(sql, code, now) {
    await ensureTables(sql);
    const c = String(code || '').trim().toUpperCase();
    if (!c || c.length > 40) return { ok: false, reason: 'no access code' };
    const rows = await sql`SELECT code, name, active, days, started_at, last_seen FROM client_codes WHERE code = ${c}`;
    if (!rows.length) return { ok: false, reason: 'unknown access code' };
    const r = rows[0];
    if (Number(r.active) !== 1) return { ok: false, reason: 'this access code is switched off' };
    const days = Number(r.days);
    let started = r.started_at == null ? null : Number(r.started_at);
    if (started === null) {
        await sql`UPDATE client_codes SET started_at = ${now} WHERE code = ${c} AND started_at IS NULL`;
        started = now;
    }
    const expires = days > 0 ? started + days * 86400 : null;
    if (expires !== null && now >= expires) return { ok: false, reason: 'this access code has ended', expires };
    if (r.last_seen == null || Number(r.last_seen) < now - 60) await sql`UPDATE client_codes SET last_seen = ${now} WHERE code = ${c}`;
    return { ok: true, name: r.name, expires };
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function newCode() {
    const bytes = crypto.randomBytes(8);
    let s = '';
    for (let i = 0; i < 8; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
    return `EPM-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Admin: add / off / on / remove / list. Returns { ok, error, ... }. */
async function admin(sql, body, now) {
    const b = body && typeof body === 'object' ? body : {};
    await ensureTables(sql);
    const action = String(b.action || '');
    if (action === 'add') {
        const name = String(b.name || '').trim();
        if (!name || name.length > 60) return { ok: false, error: 'give the client a name (up to 60 letters)' };
        const days = b.days == null || b.days === '' ? 7 : Math.round(num(b.days));
        if (!Number.isFinite(days) || days < 0 || days > 3650) return { ok: false, error: 'days must be 0 to 3650 (0 = no end)' };
        const code = newCode();
        await sql`INSERT INTO client_codes (code, name, active, days, created_at) VALUES (${code}, ${name}, 1, ${days}, ${now})`;
        return { ok: true, code, name, days };
    }
    if (action === 'off' || action === 'on' || action === 'remove') {
        const code = String(b.code || '').trim().toUpperCase();
        if (!code) return { ok: false, error: 'code is missing' };
        const have = await sql`SELECT code FROM client_codes WHERE code = ${code}`;
        if (!have.length) return { ok: false, error: 'unknown access code' };
        if (action === 'remove') await sql`DELETE FROM client_codes WHERE code = ${code}`;
        else await sql`UPDATE client_codes SET active = ${action === 'on' ? 1 : 0} WHERE code = ${code}`;
        return { ok: true };
    }
    if (action === 'list') {
        const rows = await sql`SELECT code, name, active, days, started_at, last_seen, created_at FROM client_codes ORDER BY created_at DESC`;
        return {
            ok: true,
            now,
            codes: rows.map(r => {
                const started = r.started_at == null ? null : Number(r.started_at);
                const days = Number(r.days);
                return {
                    code: r.code,
                    name: r.name,
                    active: Number(r.active) === 1,
                    days,
                    startedAt: started,
                    expiresAt: started !== null && days > 0 ? started + days * 86400 : null,
                    lastSeen: r.last_seen == null ? null : Number(r.last_seen),
                };
            }),
        };
    }
    if (action === 'signals') {
        // what your signal robot has posted to the mailbox (newest first), so you can see that signals really arrive
        const rows = await sql`SELECT id, name, side, entry, tf, created_at FROM client_signals ORDER BY created_at DESC LIMIT 30`;
        return {
            ok: true,
            now,
            signals: rows.map(r => ({ id: r.id, name: r.name, side: r.side, entry: Number(r.entry), tf: Number(r.tf), createdAt: Number(r.created_at) })),
        };
    }
    return { ok: false, error: 'action must be add, off, on, remove, list or signals' };
}

/** The Telegram / WhatsApp text for one signal of the MT5 robot (Telegram HTML). */
function formatTelegram(sig) {
    const { escapeHtml, timeframeLabel, gmtStamp } = require('./signals-core');
    const { px } = require('./engine');
    const buy = sig.side === 'BUY';
    return [
        `${buy ? '🟢' : '🔴'} <b>${sig.side} SIGNAL</b>: ${escapeHtml(sig.name)}`,
        '',
        '📊 Strategy: Smart Money',
        `⏱ Timeframe: ${timeframeLabel(sig.tf)}`,
        `🎯 Entry: <code>${px(sig.entry)}</code>`,
        `🛑 Stop loss: <code>${px(sig.stop)}</code>`,
        `✅ Take profit: <code>${px(sig.target)}</code>`,
        '⚡ <b>Price has just reached the entry. Enter now.</b>',
        `🕒 ${gmtStamp(sig.createdAt)}`,
        '',
        '⚠️ Signals only, not financial advice.',
    ].join('\n');
}

module.exports = { formatTelegram, ensureTables, saveSignal, listSignals, checkCode, admin, newCode };
