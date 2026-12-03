// Copies every Telegram signal to the small WhatsApp program in /whatsapp-relay (runs on a server you own).
// Off unless WA_RELAY_URL is set. A failure here never stops the Telegram message.

function toWhatsAppText(html) {
    return String(html || '')
        // WhatsApp has no clickable words: a link is written out in full so it is tappable
        .replace(/<a\s+[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, (_m, href, label) => `${label}: ${href}`)
        .replace(/<\/?b>|<\/?strong>/gi, '*')
        .replace(/<\/?i>|<\/?em>/gi, '_')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

async function relayToWhatsApp(htmlText, png) {
    const url = process.env.WA_RELAY_URL;
    if (!url) return;
    try {
        await fetch(url.replace(/\/$/, '') + '/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-relay-secret': process.env.WA_RELAY_SECRET || '' },
            body: JSON.stringify({
                text: toWhatsAppText(htmlText),
                image: png ? Buffer.from(png).toString('base64') : undefined,
            }),
            signal: AbortSignal.timeout(8000),
        });
    } catch (e) { /* WhatsApp is a bonus copy; ignore errors */ }
}

module.exports = { relayToWhatsApp, toWhatsAppText };
