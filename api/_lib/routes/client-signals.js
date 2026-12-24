// /api/client-signals  -  the client signal mailbox (see api/_lib/client-signals.js)
//
//   GET   with a client's access code  (header  Authorization: Bearer <code>  or  ?code=<code>)
//         -> the latest signals from your MT5 signal robot. Used by the client trading bot (EpmClientBot).
//   POST  with your SIGNALS_SECRET and a signal  { id, name, side, entry, stop, target, tf, ideaFails }
//         -> saves it. Used by your signal robot (EpmSmartMoneySignals2).
//   POST  with your SIGNALS_SECRET and  { action: "add" | "off" | "on" | "remove" | "list", ... }
//         -> manages the access codes (used by the "Client access codes" section of /signals-admin.html).
const { getDb } = require('../db');
const mailbox = require('../client-signals');
const { authorised } = require('../signals-auth');
const deliver = require('../mt5-deliver');

const telegramOn = () => String(process.env.MT5_TELEGRAM || '').toLowerCase() !== 'off' && !!process.env.TELEGRAM_BOT_TOKEN && !!process.env.TELEGRAM_CHAT_ID;

function codeFrom(req) {
    const headers = req.headers || {};
    const bearer = String(headers.authorization || '');
    if (bearer.startsWith('Bearer ')) return bearer.slice(7).trim();
    return String(headers['x-access-code'] || (req.query && req.query.code) || '').trim();
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'POST') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }
    try {
        const sql = getDb();
        const now = Math.floor(Date.now() / 1000);

        if (req.method === 'GET') {
            const check = await mailbox.checkCode(sql, codeFrom(req), now);
            if (!check.ok) {
                res.status(401).json({ error: check.reason });
                return;
            }
            const signals = await mailbox.listSignals(sql, now);
            res.status(200).json({ now, expires: check.expires, signals });
            return;
        }

        // POST: only you (SIGNALS_SECRET)
        if (!authorised(req)) {
            res.status(401).json({ error: 'Unauthorised' });
            return;
        }
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch { body = {}; }
        }
        if (body && body.action === 'result') {
            // a stop / take profit / ladder step of a signal: announced once, as a reply under the signal's message
            const ev = await mailbox.saveEvent(sql, body, now);
            if (ev.ok && ev.announce && telegramOn()) await deliver.sendResult(sql, ev);
            res.status(ev.ok ? 200 : 400).json({ ok: ev.ok, error: ev.error, announced: !!(ev.ok && ev.announce) });
            return;
        }
        if (body && body.action) {
            const out = await mailbox.admin(sql, body, now);
            res.status(out.ok ? 200 : 400).json(out);
            return;
        }
        const out = await mailbox.saveSignal(sql, body, now);
        // The signal is opened on every account that has Auto-trade on and ticked this market (written down first, retried by the every-minute check;
        // never lets a failure here stop the mailbox). It goes BEFORE the Telegram picture, which can take several seconds)
        if (out.ok && out.inserted) {
            try {
                const AT = require('../auto-trade');
                const sig = out.signal || {};
                const symbol = AT.symbolOfName(sig.name);
                if (symbol) {
                    await AT.enqueueSignal(sql, { symbol, side: sig.side, name: AT.canonName(sig.name) });
                    await Promise.race([AT.processQueue(sql), new Promise(resolve => setTimeout(resolve, 5000))]);
                } else {
                    await AT.noteUnavailable(sql, { name: AT.canonName(sig.name), side: sig.side });
                }
            } catch (atErr) { console.error('client-signals: auto-trade failed:', atErr.message); }
        }
        // a new signal also goes to your Telegram channel and the WhatsApp relay, with a chart picture (text only if the picture fails).
        // Never lets a failure here stop the mailbox. Set MT5_TELEGRAM=off to switch this off.
        if (out.ok && out.inserted && telegramOn()) await deliver.sendSignal(sql, out);
        res.status(out.ok ? 200 : 400).json({ ok: out.ok, error: out.error });
    } catch (err) {
        console.error('client-signals error:', err);
        res.status(500).json({ error: 'Could not do that' });
    }
};
