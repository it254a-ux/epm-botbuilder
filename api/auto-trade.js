const { getDb } = require('./_lib/db');
const { authorised } = require('./_lib/signals-auth');
const AT = require('./_lib/auto-trade');

const send = (res, code, body) => res.status(code).json(body);

// Auto-trade on priority signals.
//   POST /api/auto-trade { action: 'status' | 'save' | 'disable', accessToken, refreshToken, expiresAt, clientId, accountId, enabled, settings }
//        (the page sends the Deriv login of the account it uses; the server asks Deriv to confirm it belongs to that account)
//   GET/POST /api/auto-trade?action=tick&key=<SIGNALS_SECRET>   called every minute by the cron service: watches the open trades
module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const b = req.body && typeof req.body === 'object' ? req.body : {};
        const action = String((req.query && req.query.action) || b.action || '');
        const sql = getDb();

        if (action === 'tick') {
            if (!authorised(req)) return send(res, 401, { error: 'Not allowed.' });
            let notify;
            try { const { sendTelegram } = require('./_lib/telegram'); notify = m => sendTelegram(m); } catch { /* no Telegram */ }
            return send(res, 200, { ok: true, report: await AT.monitor(sql, { notify, windowMs: Number(req.query && req.query.window) || 40000 }) });
        }

        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
        const accountId = String(b.accountId || '').trim();
        const accessToken = String(b.accessToken || '');
        const clientId = String(b.clientId || '');
        if (!accountId || !accessToken || !clientId) return send(res, 400, { error: 'Sign in on the site first.' });

        let acc;
        try { acc = await AT.verifyAccount(accessToken, clientId, accountId); } catch (e) { return send(res, 401, { error: e.message }); }
        const existing = await AT.loadRecord(sql, accountId);

        if (action === 'status') return send(res, 200, AT.publicView(existing));

        if (action === 'login') {
            // the page sends the newest login whenever it is open, so a new monthly sign-in reaches the server by itself
            if (existing && existing.enabled) {
                existing.login = AT.encrypt({ access_token: accessToken, refresh_token: b.refreshToken ? String(b.refreshToken) : '', expires_at: Number(b.expiresAt) || 0 });
                await AT.saveRecord(sql, existing);
            }
            return send(res, 200, AT.publicView(existing));
        }

        if (action === 'disable') {
            if (existing) { existing.enabled = false; existing.note = 'Turned off.'; await AT.saveRecord(sql, existing); }
            return send(res, 200, AT.publicView(existing));
        }

        if (action === 'save') {
            if (!AT.FREE_FOR_NOW) return send(res, 402, { error: 'This feature needs a subscription.' });
            if (process.env.AUTO_TRADE_OFF === 'on') return send(res, 503, { error: 'Auto-trade is switched off by the admin.' });
            const rec = existing || { accountId: String(acc.account_id).toUpperCase(), trades: [], tradesToday: 0, lossStreak: 0 };
            rec.accountType = acc.account_type;
            rec.currency = acc.currency;
            rec.clientId = clientId;
            rec.settings = AT.cleanSettings(b.settings || rec.settings || {});
            // always keep the newest login the page sends (a refresh token is stored only when Deriv gave one)
            rec.login = AT.encrypt({ access_token: accessToken, refresh_token: b.refreshToken ? String(b.refreshToken) : '', expires_at: Number(b.expiresAt) || 0 });
            rec.enabled = !!b.enabled;
            if (rec.enabled) { rec.lossStreak = 0; rec.note = ''; }
            await AT.saveRecord(sql, rec);
            return send(res, 200, AT.publicView(rec));
        }

        return send(res, 400, { error: 'Unknown action.' });
    } catch (err) {
        console.error('auto-trade:', err.message);
        return send(res, 500, { error: 'Something went wrong. Try again.' });
    }
};
