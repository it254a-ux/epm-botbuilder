const { study } = require('../ladder-study');

const T0 = 1000000;
const candle = (i, o, h, l, c) => ({ time: T0 + 60 * i, open: o, high: h, low: l, close: c });
// BUY at 100, multiplier 100: a 0.35% rise = +0.35 of the stake
const t = { side: 'BUY', entry: 100, multiplier: 100, entryTime: T0 };
const NOW = T0 + 3 * 3600;

describe('ladder study', () => {
    it('a trade that never reaches +0.35 and falls to -0.75 is stopped at -0.75 by the older version, and still alive with the whole-stake stop', () => {
        const r = study(t, [candle(1, 100, 100.1, 99.9, 100), candle(2, 100, 100.05, 99.2, 99.3)], NOW);
        expect(r.ladder75).toMatchObject({ ladderStatus: 'stopped', ladderX: -0.75 });
        expect(r.ladderStatus).toBe('open');
        const r2 = study(t, [candle(1, 100, 100.1, 99.9, 100), candle(2, 100, 100.05, 98.9, 99)], NOW);
        expect(r2).toMatchObject({ ladderStatus: 'stopped', ladderX: -1 });
    });
    it('reaching +0.35 then falling back closes at the first lock +0.35', () => {
        const r = study(t, [candle(1, 100, 100.36, 100, 100.3), candle(2, 100.3, 100.31, 100.19, 100.2)], NOW);
        expect(r.ladderStatus).toBe('locked');
        expect(r.ladderX).toBe(0.35);
        expect(r.bestX).toBeCloseTo(0.36, 4);
    });
    it('a trade that keeps running climbs the ladder and closes when it falls back', () => {
        const up = [100.4, 100.55, 100.75, 101.05, 101.6].map((h, i) => candle(i + 1, h - 0.03, h, h - 0.05, h - 0.02));
        const r = study(t, [...up, candle(6, 101.5, 101.6, 101.05, 101.1)], NOW); // peak 1.6 -> top level 1.1 -> lock 1.1
        expect(r.ladderStatus).toBe('locked');
        expect(r.ladderX).toBe(1.1);
        expect(r.bestX).toBeCloseTo(1.6, 4);
    });
    it('a still-running trade is reported open at its last close', () => {
        const r = study(t, [candle(1, 100, 100.2, 99.95, 100.15)], NOW);
        expect(r.ladderStatus).toBe('open');
        expect(r.ladderX).toBeCloseTo(0.15, 4);
    });
    it('SELL trades mirror it', () => {
        const s = { side: 'SELL', entry: 100, multiplier: 100, entryTime: T0 };
        const r = study(s, [candle(1, 100, 100, 99.6, 99.7), candle(2, 99.7, 99.85, 99.7, 99.8)], NOW);
        expect(r.ladderX).toBe(0.35);
    });
    it('best and worst stop counting once a whole stake would have been lost', () => {
        const r = study(t, [candle(1, 100, 100.1, 98.9, 99), candle(2, 99, 105, 99, 104)], NOW);
        expect(r.worstX).toBe(-1);
        expect(r.bestX).toBe(0); // in that same minute the bad move is counted first
    });
    it('is complete only after 48 hours', () => {
        expect(study(t, [], T0 + 3600).complete).toBe(false);
        expect(study(t, [], T0 + 49 * 3600).complete).toBe(true);
    });
});

describe('runStudy', () => {
    it('studies unstudied signals and writes the numbers back', async () => {
        const { runStudy } = require('../smc-result');
        const updates = [];
        const row = { key: 'k1', symbol: 'frxUSDCHF', side: 'BUY', entry: 100, multiplier: 100, entry_time: T0 };
        const sql = async (strings, ...values) => {
            const text = strings.join('?');
            if (/SELECT \* FROM smc_trades/.test(text)) return [row];
            if (/UPDATE smc_trades/.test(text)) { updates.push(values); return []; }
            return [];
        };
        const out = await runStudy(sql, { now: T0 + 3 * 3600, getM1Back: async () => [candle(1, 100, 100.36, 100, 100.3), candle(2, 100.3, 100.31, 100.19, 100.2)] });
        expect(out).toEqual({ studied: 1, symbols: 1, left: 0 });
        expect(updates[0]).toContain(0.35); // ladder_x
        expect(updates[0]).toContain('locked');
    });
});

describe('test variant: finer steps (0.35, 0.40, then every 0.10)', () => {
    it('a trade that goes up 0.62 and falls back is locked at +0.60 by the fine steps, not by the real ladder (+0.50)', () => {
        const t0 = { side: 'BUY', entry: 100, multiplier: 100, entryTime: T0 };
        const r = study(t0, [candle(1, 100, 100.62, 100.55, 100.6), candle(2, 100.6, 100.6, 100.4, 100.45)], NOW);
        expect(r.ladderX).toBe(0.5);
        expect(r.early.ladderX).toBe(0.6);
    });
});

describe('the 3% fee', () => {
    it('a trade starts below zero: a +0.37 move is only +0.34 after a 3% fee, so it has not reached the first lock', () => {
        const t0 = { side: 'BUY', entry: 100, multiplier: 100, entryTime: T0 };
        const candles = [candle(1, 100, 100.37, 100.05, 100.3)];
        process.env.LADDER_FEE = '0.03';
        try {
            const withFee = study(t0, candles, NOW);
            expect(withFee.bestX).toBeCloseTo(0.34, 4);
            expect(withFee.ladderStatus).toBe('open');
            delete process.env.LADDER_FEE;
            expect(study(t0, candles, NOW).bestX).toBeCloseTo(0.37, 4);
        } finally { delete process.env.LADDER_FEE; }
    });
});

describe('studyWithCandles (prices sent by the admin page)', () => {
    it('studies the market\'s signals with the prices it was given and reports how many are left', async () => {
        const { studyWithCandles } = require('../smc-result');
        const updates = [];
        const row = { key: 'k1', symbol: 'frxUSDCHF', side: 'BUY', entry: 100, multiplier: 100, entry_time: T0 };
        const sql = async (strings, ...values) => {
            const text = strings.join('?');
            if (/SELECT \* FROM smc_trades/.test(text)) return [row];
            if (/UPDATE smc_trades/.test(text)) { updates.push(values); return []; }
            return [];
        };
        const candles = [[T0 + 60, 100, 100.36, 100, 100.3], [T0 + 120, 100.3, 100.31, 100.19, 100.2]];
        const out = await studyWithCandles(sql, 'frxUSDCHF', candles, T0 + 3 * 3600);
        expect(out).toEqual({ studied: 1, left: 0 });
        expect(updates[0]).toContain('locked');
        expect(await studyWithCandles(sql, 'frxUSDCHF', [], T0 + 3 * 3600)).toEqual({ studied: 0, left: 0 });
    });
});
