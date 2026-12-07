const { relVolume, saveVolume } = require('../volume-note');

const candles = (n, v) => Array.from({ length: n }, (_, i) => ({ t: 1000000 + i * 300, v: typeof v === 'function' ? v(i) : v }));

describe('volume reading', () => {
    it('is the last 3 closed candles compared with the usual volume before them', () => {
        const list = candles(60, i => (i >= 57 ? 200 : 100));
        const entry = list[59].t + 300 + 10; // just after the last candle closed
        expect(relVolume(list, entry)).toBe(2);
        expect(relVolume(candles(60, 100), 1000000 + 60 * 300 + 5)).toBe(1);
    });
    it('gives null when there is not enough history or the data is stale', () => {
        expect(relVolume(candles(10, 100), 1000000 + 10 * 300)).toBeNull();
        expect(relVolume(candles(60, 100), 1000000 + 60 * 300 + 5000)).toBeNull();
    });
    it('never throws and never touches markets it does not know', async () => {
        const sql = () => { throw new Error('should not be called'); };
        await expect(saveVolume(sql, 'k', 'Gold/USD', 1)).resolves.toBeNull();
    });
});
