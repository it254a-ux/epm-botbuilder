// Sends the MT5 robot's signals and their results to Telegram (and the WhatsApp relay) as a chart picture with a caption.
// If the picture cannot be drawn or Telegram refuses it, the same text goes out without it, so a message is never lost
// because of the picture. A failure here never reaches the robot: everything is caught and logged.
const mailbox = require('./client-signals');
const { renderMt5Png } = require('./mt5-chart');
const { sendTelegram, sendTelegramPhoto } = require('./telegram');

async function pictureOrText(text, chartInput, replyTo) {
    if (chartInput && chartInput.candles && chartInput.candles.length) {
        try {
            // on the site the picture renderer must be started once first (the Node test setup has no such step)
            try { const rs = require('@resvg/resvg-js'); if (typeof rs.ready === 'function') await rs.ready(); } catch (e) { /* the real renderer reports its own error below */ }
            const png = renderMt5Png(chartInput);
            return await sendTelegramPhoto(png, text, { replyTo });
        } catch (e) {
            console.error('mt5-deliver: picture failed, sending text only:', e && e.message);
        }
    }
    return sendTelegram(text, { replyTo });
}

/** @param out  the result of saveSignal() for a NEW signal */
async function sendSignal(sql, out) {
    try {
        const sent = await pictureOrText(mailbox.formatTelegram(out.signal), { candles: out.candles, sig: out.signal, plan: out.plan, signalTime: 0 }, null);
        await mailbox.setTelegramId(sql, out.signal.id, sent && sent.messageId);
    } catch (e) { console.error('client-signals telegram:', e && e.message); }
}

/** @param ev  the result of saveEvent() with announce = true */
async function sendResult(sql, ev) {
    try {
        const look = mailbox.EVENT_LOOK[ev.event.kind];
        const chartInput = {
            candles: ev.candles,
            sig: ev.signal,
            signalTime: ev.signalTime,
            event: { title: look.title, color: look.color, price: ev.event.price, time: ev.eventTime, lockLabel: look.lockLabel, lockPrice: ev.event.kind === 'TARGET' ? 0 : ev.event.price },
        };
        await pictureOrText(mailbox.formatEvent(ev.signal, ev.event), chartInput, ev.replyTo);
    } catch (e) { console.error('client-signals telegram result:', e && e.message); }
}

module.exports = { sendSignal, sendResult };
