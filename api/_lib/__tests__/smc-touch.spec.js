jest.mock('../smc', () => ({ analyseSmc: jest.fn() }));
const smc = require('../smc');
const { findSmcEntry: findSmcSell, formatSmcEntry: formatSmcSell, readSmcConfig } = require('../smc-touch');

const cfg = readSmcConfig({});
const now = 1_700_000_000;
const c15 = Array.from({ length: 80 }, (_, i) => ({ time: now - (80 - i) * 900 - 450, open: 100, high: 101, low: 99, close: 100 }));
const overlay = (extra = {}) => ({
    side: 'SELL',
    zone: { top: 111, bottom: 109, startTime: 42, label: 'SELL ENTRY AREA' },
    area: { entry: 109, stopLoss: 113, takeProfit: 95, fromTime: now - 3600 },
    plan: null,
    partialTp: 102,
    ...extra,
});
const minute = (t, high) => ({ time: t, open: high - 1, high, low: high - 2, close: high - 1 });
const run = (a, m1) => {
    smc.analyseSmc.mockReturnValue({ control: { who: 'SELLERS' }, ...a });
    return findSmcSell(c15, m1, 'forex', now, cfg);
};

test('sends nothing while price is still below the entry', () => {
    expect(run({ state: 'waiting_for_sweep', smc: overlay() }, [minute(now - 60, 105)]).stage).toBe('waiting');
});
test('touched when a fresh minute reaches the entry', () => {
    const r = run({ state: 'waiting_for_sweep', smc: overlay() }, [minute(now - 120, 105), minute(now - 60, 109.5)]);
    expect(r.stage).toBe('touched');
    expect(r.key).toBe('42');
});
test('an old touch is too late', () => {
    expect(run({ state: 'waiting_for_sweep', smc: overlay() }, [minute(now - 3000, 109.5)]).stage).toBe('none');
});
test('price past the invalidation level cancels it', () => {
    expect(run({ state: 'waiting_for_sweep', smc: overlay() }, [minute(now - 60, 114)]).stage).toBe('none');
});
test('a buy setup while sellers are in control, or a finished setup, is ignored', () => {
    expect(run({ state: 'waiting_for_sweep', smc: overlay({ side: 'BUY' }) }, [minute(now - 60, 109.5)]).stage).toBe('none');
    expect(run({ state: 'invalidated', smc: overlay() }, [minute(now - 60, 109.5)]).stage).toBe('none');
});
test('no side in control means no alert', () => {
    expect(run({ control: { who: 'MIXED' }, state: 'waiting_for_sweep', smc: overlay() }, [minute(now - 60, 109.5)]).stage).toBe('none');
});
test('a buy setup is sent when buyers are in control (low reaches entry)', () => {
    const buy = overlay({ side: 'BUY', zone: { top: 91, bottom: 89, startTime: 7, label: 'BUY ENTRY AREA' }, area: { entry: 91, stopLoss: 87, takeProfit: 105, fromTime: now - 3600 } });
    const m = { time: now - 60, open: 93, high: 94, low: 90.5, close: 92 };
    const r = run({ control: { who: 'BUYERS' }, state: 'waiting_for_sweep', smc: buy }, [m]);
    expect(r.stage).toBe('touched');
    const text = formatSmcSell(r, 'Gold/USD', cfg, {});
    expect(text).toContain('BUY');
    expect(text).toContain('Buyers in control');
});
test('the confirmed plan entry is used when it exists', () => {
    const plan = { entry: 107, stopLoss: 113, takeProfit: 95, fromTime: now - 1200 };
    expect(run({ state: 'ready', smc: overlay({ plan }) }, [minute(now - 60, 107.5)]).stage).toBe('touched');
});
test('the message says SELL and the entry, and does not name a multiplier', () => {
    const r = run({ state: 'waiting_for_sweep', smc: overlay() }, [minute(now - 60, 109.5)]);
    const text = formatSmcSell(r, 'Gold/USD', cfg, {});
    expect(text).toContain('SELL');
    expect(text).toContain('<code>109</code>');
    expect(text).not.toContain('×100');
    expect(text.split('\n').length).toBeLessThan(11);
    expect(text).not.toContain('Stop loss');
});
