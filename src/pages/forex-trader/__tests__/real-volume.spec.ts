import { binanceInterval, binanceSymbol, hasVolume, withVolume } from '../real-volume';
import { analyseVolumeProfile } from '../volume-profile';

describe('real volume (crypto)', () => {
    it('maps Deriv crypto symbols to Binance and ignores everything else', () => {
        expect(binanceSymbol('cryBTCUSD')).toBe('BTCUSDT');
        expect(binanceSymbol('cryETHUSD')).toBe('ETHUSDT');
        expect(binanceSymbol('frxXAUUSD')).toBeNull();
        expect(binanceSymbol('R_100')).toBeNull();
        expect(binanceInterval(900)).toBe('15m');
        expect(binanceInterval(123)).toBeNull();
    });
    it('attaches volume by time and trusts it only when most candles have it', () => {
        const c = [0, 1, 2, 3, 4].map(i => ({ time: 100 + i * 60, open: 1, high: 2, low: 0, close: 1 }));
        const m = new Map([[100, { volume: 5, buyVolume: 3 }], [160, { volume: 2, buyVolume: 1 }]]);
        const v = withVolume(c, m);
        expect(v[0].volume).toBe(5);
        expect(v[4].volume).toBeUndefined();
        expect(hasVolume(v, 0, 4)).toBe(false);
        expect(hasVolume(withVolume(c, new Map(c.map(k => [k.time, { volume: 1, buyVolume: 1 }]))), 0, 4)).toBe(true);
        expect(typeof analyseVolumeProfile).toBe('function');
    });
});

import { hasTickVolume, loadTickVolume } from '../real-volume';

describe('tick volume (gold, forex, indices)', () => {
    it('only for forex / gold / indices, not synthetics or crypto', () => {
        expect(hasTickVolume('frxXAUUSD')).toBe(true);
        expect(hasTickVolume('OTC_SPC')).toBe(true);
        expect(hasTickVolume('R_100')).toBe(false);
        expect(hasTickVolume('cryBTCUSD')).toBe(false);
    });
    it('counts price updates per candle and drops the incomplete oldest candle', async () => {
        const times = [95, 100, 101, 102, 160, 161, 200, 210, 230];
        const ws = { send: async () => ({ history: { times } }) };
        const m = await loadTickVolume(ws, 'frxXAUUSD', 60, 1);
        expect(m.has(60)).toBe(false); // oldest candle (ticks 95..102): incomplete
        expect(m.get(120)?.volume).toBe(2);
        expect(m.get(180)?.volume).toBe(3);
    });
});
