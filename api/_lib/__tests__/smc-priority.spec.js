const touch = require('../smc-touch');
const res = require('../smc-result');

describe('priority markets', () => {
    it('knows the markets that respected the strategy, and the SMC_PRIORITY override', () => {
        expect(touch.isPriority('Wall Street 30', {})).toBe(true);
        expect(touch.isPriority('us tech 100', {})).toBe(true);
        expect(touch.isPriority('Gold/USD', {})).toBe(false);
        expect(touch.isPriority('Gold/USD', { SMC_PRIORITY: 'Gold/USD, ETH/USD' })).toBe(true);
    });

    it('priority alert is short: entry, take profit, multiplier, no long explanation', () => {
        const r = { side: 'BUY', entry: 100, tf: 300, touchTime: 1764708480, zone: { top: 1, bottom: 1 } };
        const text = touch.formatSmcEntry(r, 'US 500', { tpMultiple: 0.35, multiplier: 100 }, { siteUrl: 'https://x.y' });
        expect(text).toContain('PRIORITY SIGNAL');
        expect(text).toContain('profit ladder');
        expect(text).toContain('BUY · US 500');
        expect(text).not.toContain('Demand zone');
        expect(text.split('\n').length).toBeLessThan(13);
        const normal = touch.formatSmcEntry(r, 'Gold/USD', { tpMultiple: 0.35, multiplier: 100 }, { siteUrl: 'https://x.y' });
        expect(normal).toContain('Price has just reached the entry');
    });

    it('priority take-profit message is short', () => {
        const t = { side: 'SELL', symbolName: 'US 500', tpMultiple: 0.35, tf: 300, entry: 1, takeProfit: 1, multiplier: 100, entryTime: 1764708480 };
        const text = res.formatTpHit(t, 1764708480, { stakes: [10], priority: true });
        expect(text).toContain('TAKE PROFIT HIT');
        expect(text).toContain('+$3.50');
    });

    it('buttons point to the signals page', () => {
        expect(touch.priorityButtons('https://x.y/s')).toEqual([{ text: '📊 Open signals page', url: 'https://x.y/s' }]);
        expect(touch.priorityButtons('')).toEqual([]);
    });
});

describe('tradeLink', () => {
    const touch = require('../smc-touch');
    it('lands on the Forex page with the market, side and strategy picked', () => {
        expect(touch.tradeLink('https://executiveprimemarkets.site/signals.html', 'frxXAUUSD', 'SELL')).toBe(
            'https://executiveprimemarkets.site/?symbol=frxXAUUSD&side=SELL&strategy=34&mode=mtf#forex_live'
        );
        expect(touch.tradeLink('https://x.y/signals.html', null, 'BUY')).toBe('https://x.y/signals.html');
    });
});

describe('priority message link', () => {
    const touch = require('../smc-touch');
    it('carries the trade link in the text, so WhatsApp (no buttons) has it too', () => {
        const r = { side: 'SELL', entry: 50980.75, touchTime: 1796293740, tf: 900 };
        const text = touch.formatSmcEntry(r, 'Wall Street 30', { tpMultiple: 0.35, multiplier: 100 }, { siteUrl: 'https://executiveprimemarkets.site/signals.html', symbol: 'WLDAUD' });
        expect(text).toContain('PRIORITY SIGNAL');
        expect(text).toContain('https://executiveprimemarkets.site/?symbol=WLDAUD&amp;side=SELL&amp;strategy=34&amp;mode=mtf#forex_live');
    });
});
