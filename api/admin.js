const { getDb } = require('./_lib/db');
const A = require('./_lib/auth');
const S = require('./_lib/site-settings');
const { logEvent } = require('./_lib/events');
const { getFlag, setFlag, getAccounts, setAccounts, cleanAccounts, getDisplay, setDisplay, cleanDisplay } = require('./_lib/app-flags');

// Tables for support tickets and payouts. Created the first time they are needed (safe to run again).
let extraReady = false;
async function ensureExtra(sql) {
    if (extraReady) return;
    await sql`CREATE TABLE IF NOT EXISTS support_tickets (
        id         SERIAL PRIMARY KEY,
        site_id    INTEGER,
        name       TEXT,
        contact    TEXT,
        subject    TEXT NOT NULL,
        message    TEXT,
        status     TEXT NOT NULL DEFAULT 'open',
        priority   TEXT NOT NULL DEFAULT 'normal',
        reply      TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE TABLE IF NOT EXISTS payouts (
        id         SERIAL PRIMARY KEY,
        site_id    INTEGER,
        amount     NUMERIC(14,2) NOT NULL,
        currency   TEXT NOT NULL DEFAULT 'USD',
        period     TEXT,
        status     TEXT NOT NULL DEFAULT 'pending',
        note       TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        paid_at    TIMESTAMPTZ
    )`;
    extraReady = true;
}
// Settings the site runs on. Only whether each one is set is ever sent to the browser; the plain (non-secret) ones also show their value.
const KEY_LIST = [
    ['TURSO_DATABASE_URL', 'Database address', 'Database', false], ['TURSO_AUTH_TOKEN', 'Database key', 'Database', false],
    ['SIGNALS_SECRET', 'Signals secret (admin and MT5 robots)', 'Signals', false], ['SIGNALS_ENABLED', 'Signal machine switched on', 'Signals', true], ['WATCH_SYMBOLS', 'Markets watched by default', 'Signals', true],
    ['TELEGRAM_BOT_TOKEN', 'Telegram bot', 'Telegram', false], ['TELEGRAM_CHAT_ID', 'Telegram chat', 'Telegram', true],
    ['GEMINI_API_KEY', 'Gemini AI key', 'AI', false], ['OPENAI_API_KEY', 'OpenAI key', 'AI', false], ['KRONOS_URL', 'Kronos forecast address', 'AI', true], ['KRONOS_SECRET', 'Kronos secret', 'AI', false],
    ['FOREX_AI_DAILY_CAP', 'Forex AI questions per day', 'AI', true], ['FOREX_AI_IP_DAILY', 'Forex AI questions per visitor per day', 'AI', true],
    ['PLATFORM_HOSTS', 'Your own domains', 'Platform', true], ['PLATFORM_ROOT_DOMAIN', 'Root domain for free sites', 'Platform', true], ['SITE_URL', 'Main site address', 'Platform', true], ['REGISTRATION_CODE', 'Sign-up code for operators', 'Platform', false],
    ['WA_RELAY_URL', 'WhatsApp relay address', 'WhatsApp', true], ['WA_RELAY_SECRET', 'WhatsApp relay secret', 'WhatsApp', false]
];
const send = (res, code, body) => res.status(code).json(body);
const n = v => (v === undefined ? null : v);
const STATUSES = ['active', 'pending', 'suspended'];

const effectiveShare = r =>
    r.commission_rate_override !== null && r.commission_rate_override !== undefined
        ? Number(r.commission_rate_override)
        : S.PLAN_SHARE[r.plan];

const audit = (sql, adminId, action, target, detail) =>
    sql`INSERT INTO audit_log (owner_id, action, target, detail) VALUES (${adminId}, ${action}, ${String(target)}, ${JSON.stringify(detail || {})}::jsonb)`;

// Admin API. Locked down three ways:
//   1. only answers on YOUR domains (PLATFORM_HOSTS) -- and refuses to run at all if that is unset
//   2. needs a valid session whose account has role 'admin' (created only by scripts/create-admin.js)
//   3. state-changing calls must come from the same site (no cross-site posts)
//
//   GET  /api/admin?resource=sites | owners | audit | flags | site_events | rates | free_bots | usage
//   POST /api/admin  { action: set_accounts | set_status | set_flag | update_site | approve_custom | set_rate | disable_owner | delete_site | delete_owner, ... }
module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (!A.onPlatformHost(req, 'strict')) return send(res, 404, { error: 'Not found' });
    const sql = getDb();

    try {
        const me = await A.getSession(sql, req);
        if (!me) return send(res, 401, { error: 'Please sign in.' });
        if (me.role !== 'admin') return send(res, 403, { error: 'Admins only.' });

        if (req.method === 'GET') {
            const resource = String(req.query.resource || 'sites');
            if (resource === 'sites') {
                await S.ensureDesignColumn(sql);
                const rows = await sql`
                    SELECT s.id, s.domain, s.name, s.plan, s.status, s.custom_domain_requested, s.commission_rate_override,
                           s.primary_color, s.font, s.design, s.logo_url, s.about, s.whatsapp, s.phone, s.support_email, s.telegram,
                           s.created_at, o.email AS owner_email, o.name AS owner_name
                    FROM sites s LEFT JOIN owners o ON o.id = s.owner_id
                    ORDER BY s.created_at DESC LIMIT 500
                `;
                return send(res, 200, { sites: rows.map(r => ({ ...r, platform_share: effectiveShare(r) })) });
            }
            if (resource === 'owners') {
                const rows = await sql`SELECT id, email, name, role, disabled, created_at FROM owners ORDER BY created_at DESC LIMIT 500`;
                return send(res, 200, { owners: rows });
            }
            if (resource === 'audit') {
                const rows = await sql`SELECT id, owner_id, action, target, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 200`;
                return send(res, 200, { audit: rows });
            }
            if (resource === 'flags') {
                return send(res, 200, { forced_real: await getFlag(sql, 'forced_real'), accounts: await getAccounts(sql), display: await getDisplay(sql) });
            }
            if (resource === 'twofa') {
                await A.ensureTwofa(sql);
                const r = (await sql`SELECT totp_enabled FROM owners WHERE id = ${me.id} LIMIT 1`)[0];
                return send(res, 200, { enabled: !!(r && r.totp_enabled) });
            }
            if (resource === 'smc_trades') {
                // every Smart Money signal the result checker follows, with how it ended (hit_tp = take profit, stopped = stake lost, expired, open)
                let rows = [];
                try { rows = await sql`SELECT symbol_name, side, tf, entry, take_profit, multiplier, tp_multiple, entry_time, status, hit_time, best_x, worst_x, best_time, ladder_x, ladder_status, ladder_time, ladder75_x, ladder_g_x FROM smc_trades ORDER BY entry_time DESC LIMIT 5000`; } catch (e) {
                    // the ladder columns do not exist yet (the first signal run after the update adds them): the plain list still works
                    try { rows = await sql`SELECT symbol_name, side, tf, entry, take_profit, multiplier, tp_multiple, entry_time, status, hit_time FROM smc_trades ORDER BY entry_time DESC LIMIT 5000`; } catch (e2) { rows = []; }
                }
                return send(res, 200, { trades: rows });
            }
            // Read-only lists for the admin pages. Each one answers with an empty list if its table does not exist yet.
            if (resource === 'site_events') {
                let rows = [];
                try { rows = await sql`SELECT e.id, e.site_id, s.name AS site_name, s.domain, e.event, e.detail, e.created_at FROM site_events e LEFT JOIN sites s ON s.id = e.site_id ORDER BY e.id DESC LIMIT 500`; } catch (e) { rows = []; }
                return send(res, 200, { events: rows });
            }
            if (resource === 'rates') {
                let rows = [];
                try { rows = await sql`SELECT h.id, h.site_id, s.name AS site_name, s.domain, h.plan, h.platform_share, h.effective_from FROM site_rate_history h LEFT JOIN sites s ON s.id = h.site_id ORDER BY h.id DESC LIMIT 500`; } catch (e) { rows = []; }
                return send(res, 200, { rates: rows });
            }
            if (resource === 'free_bots') {
                let rows = [];
                try { rows = await sql`SELECT id, name, description, market, risk_level, contract_type, created_at FROM free_bots ORDER BY id DESC LIMIT 300`; } catch (e) { rows = []; }
                return send(res, 200, { bots: rows });
            }
            if (resource === 'usage') {
                let rows = [];
                try { rows = await sql`SELECT visitor, created_at FROM forex_ai_usage ORDER BY id DESC LIMIT 20000`; } catch (e) { rows = []; }
                return send(res, 200, { usage: rows.map(r => ({ v: String(r.visitor).slice(0, 8), t: r.created_at })) });
            }
            if (resource === 'tickets') {
                await ensureExtra(sql);
                const rows = await sql`SELECT t.id, t.site_id, s.name AS site_name, t.name, t.contact, t.subject, t.message, t.status, t.priority, t.reply, t.created_at, t.updated_at FROM support_tickets t LEFT JOIN sites s ON s.id = t.site_id ORDER BY t.id DESC LIMIT 500`;
                return send(res, 200, { tickets: rows });
            }
            if (resource === 'payouts') {
                await ensureExtra(sql);
                const rows = await sql`SELECT p.id, p.site_id, s.name AS site_name, s.domain, p.amount, p.currency, p.period, p.status, p.note, p.created_at, p.paid_at FROM payouts p LEFT JOIN sites s ON s.id = p.site_id ORDER BY p.id DESC LIMIT 1000`;
                return send(res, 200, { payouts: rows.map(r => ({ ...r, amount: Number(r.amount) })) });
            }
            if (resource === 'keys') {
                return send(res, 200, { keys: KEY_LIST.map(([name, label, group, plain]) => {
                    const v = process.env[name];
                    return { name, label, group, set: !!(v && String(v).trim()), value: plain && v ? String(v).slice(0, 80) : null };
                }) });
            }
            return send(res, 400, { error: 'Unknown resource' });
        }

        if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
        if (!A.sameOrigin(req)) return send(res, 403, { error: 'Cross-site request blocked' });
        const body = A.readBody(req);
        const siteId = Number(body.site_id);

        const getSite = async () =>
            (await sql`SELECT id, domain, plan, status, custom_domain_requested, commission_rate_override FROM sites WHERE id = ${siteId} LIMIT 1`)[0];

        switch (body.action) {
            case 'ladder_todo': {
                return send(res, 200, { ok: true, todo: await require('./_lib/smc-result').studyTodo(sql, Math.floor(Date.now() / 1000)) });
            }
            case 'ladder_candles': {
                // the admin page fetched the 1-minute prices from Deriv itself (Deriv blocks the website server for asking too often) and sends them here
                const symbol = String(body.symbol || '');
                if (!symbol || !Array.isArray(body.candles)) return send(res, 400, { error: 'Bad request' });
                return send(res, 200, { ok: true, ...(await require('./_lib/smc-result').studyWithCandles(sql, symbol, body.candles, Math.floor(Date.now() / 1000))) });
            }
            case 'ladder_study': {
                // fill in "what would the profit ladder have paid" for the signals not studied yet, right now (normally the signal run does it)
                const deriv = require('./_lib/deriv');
                const smcResult = require('./_lib/smc-result');
                let client;
                try {
                    for (let i = 0; i < 4 && !client; i++) {
                        try { client = await deriv.connect(); } catch (e) {
                            if (i === 3 || !/429/.test(e.message)) throw e; // Deriv says "too many connections": wait a little and try again
                            await new Promise(r => setTimeout(r, 2500));
                        }
                    }
                    const report = await smcResult.runStudy(sql, {
                        now: Math.floor(Date.now() / 1000),
                        maxSymbols: 2, maxTrades: 20,
                        getM1Back: (symbol, since) => deriv.getCandlesBack(client, symbol, 60, Math.min(8, Math.max(0.1, (Math.floor(Date.now() / 1000) - since) / 86400 + 0.05))),
                    });
                    return send(res, 200, { ok: true, report });
                } catch (e) {
                    return send(res, 502, { error: 'Could not reach Deriv: ' + e.message });
                } finally { try { client && client.close(); } catch (e) { /* ignore */ } }
            }
            case 'set_flag': {
                if (body.key !== 'forced_real' || typeof body.on !== 'boolean') return send(res, 400, { error: 'Bad request' });
                await setFlag(sql, body.key, body.on);
                await audit(sql, me.id, 'set_flag', body.key, { on: body.on });
                return send(res, 200, { ok: true, on: body.on });
            }
            case 'set_accounts': {
                if (!Array.isArray(body.accounts)) return send(res, 400, { error: 'Bad request' });
                const clean = cleanAccounts(body.accounts);
                if (clean.length !== new Set(body.accounts.map(x => String(x || '').trim().toUpperCase())).size) {
                    return send(res, 400, { error: 'An account ID looks wrong. Use letters then numbers, like DOT94283012.' });
                }
                const saved = await setAccounts(sql, clean);
                await audit(sql, me.id, 'set_accounts', 'forced_real_accounts', { accounts: saved });
                return send(res, 200, { ok: true, accounts: saved });
            }
            case 'twofa_begin': {
                // makes a new secret (not active until a code from the app is confirmed)
                await A.ensureTwofa(sql);
                const secret = A.newTotpSecret();
                await sql`UPDATE owners SET totp_secret = ${secret}, totp_enabled = FALSE WHERE id = ${me.id}`;
                const uri = `otpauth://totp/Executive%20Prime%20Markets:${encodeURIComponent(me.email)}?secret=${secret}&issuer=Executive%20Prime%20Markets`;
                return send(res, 200, { secret, uri });
            }
            case 'twofa_enable':
            case 'twofa_disable': {
                await A.ensureTwofa(sql);
                if ((await A.hit(sql, `twofa:${me.id}`, 900)) > 8) return send(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
                const r = (await sql`SELECT totp_secret, totp_enabled FROM owners WHERE id = ${me.id} LIMIT 1`)[0];
                if (!r || !r.totp_secret || !A.verifyTotp(r.totp_secret, body.code)) return send(res, 400, { error: 'That code is not right. Try the newest one.' });
                const on = body.action === 'twofa_enable';
                if (on) await sql`UPDATE owners SET totp_enabled = TRUE WHERE id = ${me.id}`;
                else await sql`UPDATE owners SET totp_enabled = FALSE, totp_secret = NULL WHERE id = ${me.id}`;
                await audit(sql, me.id, on ? 'twofa_on' : 'twofa_off', me.email, {});
                return send(res, 200, { ok: true, enabled: on });
            }
            case 'set_display': {
                // body.display = { DOT93462536: 'ROT92086906', ... } : the number each Real Account shows
                if (!body.display || typeof body.display !== 'object') return send(res, 400, { error: 'Bad request' });
                const clean = cleanDisplay(body.display);
                if (Object.keys(clean).length !== Object.keys(body.display).filter(k => String(body.display[k] || '').trim()).length) {
                    return send(res, 400, { error: 'A number looks wrong. Use letters then numbers, like ROT92086906.' });
                }
                const saved = await setDisplay(sql, clean);
                await audit(sql, me.id, 'set_display', 'forced_real_display', { display: saved });
                return send(res, 200, { ok: true, display: saved });
            }
            case 'set_status': {
                if (!STATUSES.includes(body.status)) return send(res, 400, { error: 'Invalid status.' });
                const r = await sql`UPDATE sites SET status = ${body.status}, updated_at = now() WHERE id = ${siteId} RETURNING id`;
                if (!r.length) return send(res, 404, { error: 'Site not found.' });
                await audit(sql, me.id, 'set_status', siteId, { status: body.status });
                await logEvent(sql, siteId, 'status_changed', { status: body.status });
                return send(res, 200, { ok: true });
            }

            case 'update_site': {
                await S.ensureDesignColumn(sql);
                const site = await getSite();
                if (!site) return send(res, 404, { error: 'Site not found.' });
                const checked = S.validateSiteInput(body, { allowDomain: true });
                if (!checked.ok) return send(res, 400, { error: 'Please fix the highlighted fields.', fields: checked.errors });
                const v = checked.value;
                try {
                    await sql`
                        UPDATE sites SET
                            name = COALESCE(${n(v.name)}, name), domain = COALESCE(${n(v.domain)}, domain),
                            primary_color = COALESCE(${n(v.primary_color)}, primary_color), font = COALESCE(${n(v.font)}, font), design = COALESCE(${n(v.design)}, design),
                            logo_url = COALESCE(${n(v.logo_url)}, logo_url), about = COALESCE(${n(v.about)}, about),
                            vision = COALESCE(${n(v.vision)}, vision), mission = COALESCE(${n(v.mission)}, mission),
                            whatsapp = COALESCE(${n(v.whatsapp)}, whatsapp), phone = COALESCE(${n(v.phone)}, phone),
                            support_email = COALESCE(${n(v.support_email)}, support_email), telegram = COALESCE(${n(v.telegram)}, telegram),
                            updated_at = now()
                        WHERE id = ${siteId}
                    `;
                } catch (err) {
                    if (err && err.code === '23505') return send(res, 409, { error: 'That domain is already used by another site.' });
                    throw err;
                }
                await audit(sql, me.id, 'update_site', siteId, v);
                return send(res, 200, { ok: true });
            }

            // Moves a free site onto the operator's own domain, from now on at the custom-plan rate.
            case 'approve_custom': {
                const site = await getSite();
                if (!site) return send(res, 404, { error: 'Site not found.' });
                if (site.plan !== 'free' || !site.custom_domain_requested) return send(res, 400, { error: 'No pending custom-domain request for this site.' });
                try {
                    await sql`
                        UPDATE sites SET domain = custom_domain_requested, custom_domain_requested = NULL,
                                         plan = 'custom', status = 'active', updated_at = now()
                        WHERE id = ${siteId}
                    `;
                } catch (err) {
                    if (err && err.code === '23505') return send(res, 409, { error: 'That domain is already used by another site.' });
                    throw err;
                }
                const share = site.commission_rate_override !== null ? Number(site.commission_rate_override) : S.PLAN_SHARE.custom;
                await sql`INSERT INTO site_rate_history (site_id, plan, platform_share) VALUES (${siteId}, 'custom', ${share})`;
                await logEvent(sql, siteId, 'custom_domain_approved', { domain: site.custom_domain_requested });
                await audit(sql, me.id, 'approve_custom', siteId, { from: site.domain, to: site.custom_domain_requested, platform_share: share });
                return send(res, 200, { ok: true });
            }

            // Per-operator deal. null clears the override and goes back to the plan default.
            case 'set_rate': {
                const site = await getSite();
                if (!site) return send(res, 404, { error: 'Site not found.' });
                let share = body.platform_share;
                if (share !== null) {
                    share = Number(share);
                    if (!Number.isFinite(share) || share < 0 || share > 100) return send(res, 400, { error: 'Share must be between 0 and 100.' });
                }
                await sql`UPDATE sites SET commission_rate_override = ${share}, updated_at = now() WHERE id = ${siteId}`;
                const effective = share === null ? S.PLAN_SHARE[site.plan] : share;
                await sql`INSERT INTO site_rate_history (site_id, plan, platform_share) VALUES (${siteId}, ${site.plan}, ${effective})`;
                await audit(sql, me.id, 'set_rate', siteId, { platform_share: effective });
                return send(res, 200, { ok: true });
            }

            // Permanently removes a site (and its rate history). Audit entry keeps what was removed.
            case 'delete_site': {
                const site = (await sql`SELECT id, domain, name, plan, owner_id FROM sites WHERE id = ${siteId} LIMIT 1`)[0];
                if (!site) return send(res, 404, { error: 'Site not found.' });
                await sql`DELETE FROM sites WHERE id = ${siteId}`;
                await audit(sql, me.id, 'delete_site', siteId, { domain: site.domain, name: site.name, plan: site.plan });
                return send(res, 200, { ok: true });
            }

            // Permanently removes an operator account AND their site(s). Admin accounts cannot be deleted here.
            case 'delete_owner': {
                const ownerId = Number(body.owner_id);
                if (ownerId === me.id) return send(res, 400, { error: 'You cannot delete your own account.' });
                const owner = (await sql`SELECT id, email, role FROM owners WHERE id = ${ownerId} LIMIT 1`)[0];
                if (!owner) return send(res, 404, { error: 'Account not found.' });
                if (owner.role !== 'operator') return send(res, 400, { error: 'Only operator accounts can be deleted here.' });
                const gone = await sql`DELETE FROM sites WHERE owner_id = ${ownerId} RETURNING domain`;
                await sql`DELETE FROM owners WHERE id = ${ownerId}`; // sessions go with it (ON DELETE CASCADE)
                await audit(sql, me.id, 'delete_owner', ownerId, { email: owner.email, sites_removed: gone.map(g => g.domain) });
                return send(res, 200, { ok: true, sites_removed: gone.length });
            }

            case 'ticket_add': {
                await ensureExtra(sql);
                const subject = String(body.subject || '').trim().slice(0, 140);
                if (!subject) return send(res, 400, { error: 'Write a subject.' });
                const sid = Number(body.site_id) || null;
                const prio = ['low', 'normal', 'high'].includes(body.priority) ? body.priority : 'normal';
                const r = await sql`INSERT INTO support_tickets (site_id, name, contact, subject, message, priority) VALUES (${sid}, ${String(body.name || '').slice(0, 80)}, ${String(body.contact || '').slice(0, 120)}, ${subject}, ${String(body.message || '').slice(0, 4000)}, ${prio}) RETURNING id`;
                await audit(sql, me.id, 'ticket_add', r[0].id, { subject });
                return send(res, 200, { ok: true, id: r[0].id });
            }
            case 'ticket_update': {
                await ensureExtra(sql);
                const id = Number(body.id);
                const st = ['open', 'answered', 'closed'].includes(body.status) ? body.status : null;
                const reply = body.reply === undefined ? null : String(body.reply).slice(0, 4000);
                const r = await sql`UPDATE support_tickets SET status = COALESCE(${st}, status), reply = COALESCE(${reply}, reply), updated_at = now() WHERE id = ${id} RETURNING id`;
                if (!r.length) return send(res, 404, { error: 'Ticket not found.' });
                await audit(sql, me.id, 'ticket_update', id, { status: st });
                return send(res, 200, { ok: true });
            }
            case 'ticket_delete': {
                await ensureExtra(sql);
                const id = Number(body.id);
                await sql`DELETE FROM support_tickets WHERE id = ${id}`;
                await audit(sql, me.id, 'ticket_delete', id, {});
                return send(res, 200, { ok: true });
            }
            case 'payout_add': {
                await ensureExtra(sql);
                const amount = Number(body.amount);
                if (!Number.isFinite(amount) || amount <= 0) return send(res, 400, { error: 'Enter an amount above zero.' });
                const sid = Number(body.site_id) || null;
                const paid = body.status === 'paid';
                const r = await sql`INSERT INTO payouts (site_id, amount, currency, period, status, note, paid_at) VALUES (${sid}, ${amount}, ${String(body.currency || 'USD').toUpperCase().slice(0, 6)}, ${String(body.period || '').slice(0, 40)}, ${paid ? 'paid' : 'pending'}, ${String(body.note || '').slice(0, 300)}, ${paid ? new Date().toISOString() : null}) RETURNING id`;
                await audit(sql, me.id, 'payout_add', r[0].id, { site_id: sid, amount });
                return send(res, 200, { ok: true, id: r[0].id });
            }
            case 'payout_set': {
                await ensureExtra(sql);
                const id = Number(body.id), paid = body.status === 'paid';
                const r = await sql`UPDATE payouts SET status = ${paid ? 'paid' : 'pending'}, paid_at = ${paid ? new Date().toISOString() : null} WHERE id = ${id} RETURNING id`;
                if (!r.length) return send(res, 404, { error: 'Payout not found.' });
                await audit(sql, me.id, 'payout_set', id, { status: paid ? 'paid' : 'pending' });
                return send(res, 200, { ok: true });
            }
            case 'payout_delete': {
                await ensureExtra(sql);
                const id = Number(body.id);
                await sql`DELETE FROM payouts WHERE id = ${id}`;
                await audit(sql, me.id, 'payout_delete', id, {});
                return send(res, 200, { ok: true });
            }

            case 'delete_bot': {
                const botId = Number(body.bot_id);
                const bot = (await sql`SELECT id, name FROM free_bots WHERE id = ${botId} LIMIT 1`)[0];
                if (!bot) return send(res, 404, { error: 'Bot not found.' });
                await sql`DELETE FROM free_bots WHERE id = ${botId}`;
                await audit(sql, me.id, 'delete_bot', botId, { name: bot.name });
                return send(res, 200, { ok: true });
            }

            case 'disable_owner': {
                const ownerId = Number(body.owner_id);
                if (ownerId === me.id) return send(res, 400, { error: 'You cannot disable your own account.' });
                const disabled = body.disabled !== false;
                const r = await sql`UPDATE owners SET disabled = ${disabled} WHERE id = ${ownerId} AND role = 'operator' RETURNING id`;
                if (!r.length) return send(res, 404, { error: 'Operator not found.' });
                if (disabled) await sql`DELETE FROM sessions WHERE owner_id = ${ownerId}`;
                await audit(sql, me.id, 'disable_owner', ownerId, { disabled });
                return send(res, 200, { ok: true });
            }

            default:
                return send(res, 400, { error: 'Unknown action' });
        }
    } catch (err) {
        console.error('admin error:', err);
        return send(res, 500, { error: 'Something went wrong.' });
    }
};
