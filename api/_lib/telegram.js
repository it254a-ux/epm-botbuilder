// Sends a message to your Telegram channel/group through the Bot API.
const { relayToWhatsApp } = require('./whatsapp-relay');
// TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID live only in Vercel environment variables.

/** Inline buttons under a message: [{ text, url }] -> Telegram reply_markup (one button per row). WhatsApp gets the text only. */
function keyboard(buttons) {
    const rows = (buttons || []).filter(b => b && b.text && /^https?:\/\//i.test(b.url || '')).map(b => [{ text: b.text, url: b.url }]);
    return rows.length ? { inline_keyboard: rows } : null;
}

async function sendTelegram(text, { token = process.env.TELEGRAM_BOT_TOKEN, chatId = process.env.TELEGRAM_CHAT_ID, replyTo = null, buttons = null } = {}) {
    if (!token || !chatId) throw new Error('TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set');
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_id: chatId,
            text,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            ...(keyboard(buttons) ? { reply_markup: keyboard(buttons) } : {}),
            // Shown as a reply under the original signal; still sent normally if that message was deleted.
            ...(replyTo ? { reply_parameters: { message_id: Number(replyTo), allow_sending_without_reply: true } } : {}),
        }),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok || !data || !data.ok) {
        // Never include the token in an error message.
        throw new Error(`Telegram refused the message (${res.status}): ${(data && data.description) || 'no details'}`);
    }
    // Same message also goes to the WhatsApp group.
    await relayToWhatsApp(text);
    return { messageId: data.result && data.result.message_id };
}

/**
 * Sends a picture (PNG bytes) with a caption. Telegram limits captions to 1024 characters.
 * The caller falls back to sendTelegram (text only) if this throws.
 */
async function sendTelegramPhoto(png, caption, { token = process.env.TELEGRAM_BOT_TOKEN, chatId = process.env.TELEGRAM_CHAT_ID, buttons = null, replyTo = null } = {}) {
    if (!token || !chatId) throw new Error('TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set');
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', String(caption).slice(0, 1024));
    form.append('parse_mode', 'HTML');
    if (keyboard(buttons)) form.append('reply_markup', JSON.stringify(keyboard(buttons)));
    if (replyTo) form.append('reply_parameters', JSON.stringify({ message_id: Number(replyTo), allow_sending_without_reply: true }));
    form.append('photo', new Blob([png], { type: 'image/png' }), 'signal.png');
    const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: 'POST', body: form });
    let data = null;
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok || !data || !data.ok) {
        throw new Error(`Telegram refused the picture (${res.status}): ${(data && data.description) || 'no details'}`);
    }
    await relayToWhatsApp(caption, png);
    return { messageId: data.result && data.result.message_id };
}

module.exports = { sendTelegram, sendTelegramPhoto };
