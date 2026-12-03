const { toWhatsAppText } = require('../whatsapp-relay');

describe('toWhatsAppText', () => {
    it('keeps links as full tappable addresses', () => {
        const out = toWhatsAppText('<b>BUY</b>\n🔗 <a href="https://example.com/signals">Open the signals page</a>');
        expect(out).toContain('*BUY*');
        expect(out).toContain('Open the signals page: https://example.com/signals');
    });
});
