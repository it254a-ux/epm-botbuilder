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
        if (body && body.action) {
            const out = await mailbox.admin(sql, body, now);
            res.status(out.ok ? 200 : 400).json(out);
            return;
        }
        const out = await mailbox.saveSignal(sql, body, now);
        res.status(out.ok ? 200 : 400).json(out);
    } catch (err) {
        console.error('client-signals error:', err);
        res.status(500).json({ error: 'Could not do that' });
    }
};
