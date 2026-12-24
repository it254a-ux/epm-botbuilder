const AT = require('../auto-trade');

// a tiny in-memory stand-in for the database (only the three queries auto-trade uses)
function fakeSql() {
    const store = new Map();
    const fn = async (strings, ...values) => {
        const text = strings.join('?');
        if (/CREATE TABLE/i.test(text)) return [];
        if (/SELECT value FROM app_values/i.test(text)) return store.has(values[0]) ? [{ value: store.get(values[0]) }] : [];
        if (/SELECT key FROM app_values/i.test(text)) return [...store.keys()].filter(k => k.startsWith('auto_trade:')).map(key => ({ key }));
        if (/SELECT key, value FROM app_values/i.test(text)) return [...store.keys()].filter(k => k.startsWith('auto_queue:')).sort().map(key => ({ key, value: store.get(key) }));
        if (/DELETE FROM app_values/i.test(text)) { store.delete(values[0]); return []; }
        if (/UPDATE app_values SET value/i.test(text)) { store.set(values[1], values[0]); return []; }
        if (/INSERT INTO app_values/i.test(text)) { if (!/ON CONFLICT \(key\) DO NOTHING/i.test(text) || !store.has(values[0])) store.set(values[0], values[1]); return []; }
        throw new Error('unexpected query ' + text);
    };
    fn.store = store;
    return fn;
}

const env = { AUTOTRADE_SECRET: 'test-secret' };
const NOW = Date.UTC(2026, 11, 3, 13, 0, 0); // 13:00 GMT: the London + New York overlap

function record(over = {}) {
    return {
        accountId: 'VRTC1', accountType: 'demo', currency: 'USD', clientId: '1', enabled: true,
        settings: AT.cleanSettings({}), trades: [], tradesToday: 0, lossStreak: 0,
        login: AT.encrypt({ access_token: 'a', refresh_token: 'r', expires_at: 9999999999 }, env), ...over,
    };
}

describe('profit lock ladder', () => {
    it('reaches the levels', () => {
        expect(AT.levelReached(0.25)).toBe(null);
        expect(AT.levelReached(0.3)).toBe(null);
        expect(AT.levelReached(0.35)).toBe(0.35);
        expect(AT.levelReached(0.34)).toBe(null);
        expect(AT.levelReached(0.6)).toBe(0.5);
        expect(AT.levelReached(0.7)).toBe(0.7);
        expect(AT.levelReached(0.99)).toBe(0.9);
        expect(AT.levelReached(1.2)).toBe(1.1);
        expect(AT.levelReached(3)).toBe(1.1);
    });
    it('locks exactly at the level reached, only upwards, and closes when profit falls back to the lock', () => {
        let t = { peak: 0, lock: null };
        let d = AT.decide(t, 0.2, 1, 0); expect(d).toEqual({ peak: 0.2, lock: null, close: false });
        d = AT.decide(t = { ...t, ...d }, 0.35, 1, 0); expect(d.lock).toBeCloseTo(0.35); expect(d.close).toBe(true);
        t = { peak: 0.35, lock: 0.35 };
        d = AT.decide(t, 0.5, 1, 0); expect(d.lock).toBeCloseTo(0.5); expect(d.close).toBe(true);
        d = AT.decide({ peak: 0.5, lock: 0.5 }, 0.4, 1, 0); expect(d.lock).toBeCloseTo(0.5); expect(d.close).toBe(true);
        d = AT.decide({ peak: 0.45, lock: 0.35 }, 0.4, 1, 0); expect(d.lock).toBeCloseTo(0.35); expect(d.close).toBe(false);
        d = AT.decide({ peak: 1.1, lock: 1.1 }, 1.0, 1, 0); expect(d.close).toBe(true);
    });
    it('works on any stake (profit as a multiple of the stake)', () => {
        const d = AT.decide({ peak: 0, lock: null }, 3.5, 10, 0);
        expect(d.lock).toBeCloseTo(0.35);
        expect(AT.decide({ peak: 3.5, lock: 0.35 }, 2, 10, 0).close).toBe(true);
    });
});

describe('settings and storage', () => {
    it('keeps settings inside limits', () => {
        const s = AT.cleanSettings({ stake: 99999, maxPerDay: 0, room: 5, stopLoss: 5 });
        expect(s.stake).toBe(1000); expect(s.maxPerDay).toBe(1); expect(s.room).toBe(0.3); expect(s.stopLoss).toBe(1);
        expect(AT.cleanSettings({})).toMatchObject({ stake: 1, maxPerDay: 10, maxLosses: 3, maxOpen: 2, room: 0, stopLoss: 1 });
    });
    it('encrypts the login and reads it back; a wrong key cannot read it', () => {
        const text = AT.encrypt({ refresh_token: 'secret-r' }, env);
        expect(text).not.toContain('secret-r');
        expect(AT.decrypt(text, env)).toEqual({ refresh_token: 'secret-r' });
        expect(() => AT.decrypt(text, { AUTOTRADE_SECRET: 'other' })).toThrow();
    });
    it('the public view never shows the login', () => {
        expect(JSON.stringify(AT.publicView(record()))).not.toMatch(/login|refresh|access/);
    });
});

describe('trading hours', () => {
    it('trades Asia, London and the overlap, not the New York evening or late night', () => {
        const at = h => Date.UTC(2026, 11, 3, h, 30, 0);
        const sig = { symbol: 'frxUSDCHF', side: 'BUY', name: 'US 500' };
        [3, 9, 13, 15].forEach(h => expect(AT.blockReason(record(), sig, at(h), {})).toBe(''));
        [16, 19, 20, 22].forEach(h => expect(AT.blockReason(record(), sig, at(h), {})).toMatch(/outside/));
        expect(AT.blockReason(record(), sig, at(19), { AUTO_TRADE_SESSIONS: 'asian,london,overlap,newyork' })).toBe('');
    });
});

describe('who may trade', () => {
    const sig = { symbol: 'frxUSDCHF', side: 'BUY', name: 'US 500' };
    it('blocks real accounts, the daily limit, duplicates and the master switch', () => {
        expect(AT.blockReason(record(), sig, NOW, {})).toBe('');
        expect(AT.blockReason(record({ accountType: 'real' }), sig, NOW, {})).toBe('');
        expect(AT.blockReason(record({ enabled: false }), sig, NOW, {})).toBe('off');
        expect(AT.blockReason(record({ day: '2026-12-03', tradesToday: 10 }), sig, NOW, {})).toMatch(/daily/);
        expect(AT.blockReason(record({ day: '2026-12-02', tradesToday: 10 }), sig, NOW, {})).toBe('');
        const open = n => Array.from({ length: n }, (_, i) => ({ id: i, symbol: 'x' + i, side: 'BUY', status: 'open', stake: 1 }));
        expect(AT.blockReason(record({ trades: open(30) }), sig, NOW, {})).toBe(''); // no limit on trades open at once
        expect(AT.blockReason(record({ trades: [{ id: 1, symbol: 'frxUSDCHF', side: 'BUY', status: 'open', stake: 1 }] }), sig, NOW, {})).toMatch(/same/);
        expect(AT.blockReason(record(), sig, NOW, { AUTO_TRADE_OFF: 'on' })).toMatch(/admin/);
        expect(AT.blockReason(record(), { ...sig, name: 'USD/CHF' }, NOW, {})).toMatch(/ticked markets/);
    });
    it('trades all day only when the person ticked it', () => {
        const night = Date.UTC(2026, 11, 3, 18, 0, 0); // 18:00 GMT
        const named = { ...sig, name: 'US 500' };
        expect(AT.blockReason(record(), named, night, {})).toMatch(/hours/);
        expect(AT.blockReason(record({ settings: AT.cleanSettings({ allDay: true }) }), named, night, {})).toBe('');
    });
    it('trades only the market groups that are ticked', () => {
        const ticked = groups => record({ settings: AT.cleanSettings({ groups }) });
        const named = name => ({ ...sig, name });
        expect(AT.cleanSettings({}).groups).toEqual(['indices']);
        expect(AT.cleanSettings({ groups: ['bogus'] }).groups).toEqual(['indices']);
        expect(AT.blockReason(ticked(['respecting']), named('USD/CHF'), NOW, {})).toBe('');
        expect(AT.blockReason(ticked(['respecting']), named('Gold/USD'), NOW, {})).toMatch(/ticked/);
        expect(AT.blockReason(ticked(['crypto']), named('BTC/USD'), NOW, {})).toBe('');
        expect(AT.blockReason(ticked(['crypto']), named('US 500'), NOW, {})).toMatch(/ticked/);
        expect(AT.blockReason(ticked(['crypto', 'gold', 'cad']), named('USD/CAD'), NOW, {})).toBe('');
        // an older saved account with no groups keeps the old market list
        const old = record({ settings: { stake: 1, maxPerDay: 10, maxLosses: 3, maxOpen: 2, room: 0, stopLoss: 1, multiplier: 100 } });
        expect(AT.blockReason(old, named('US 500'), NOW, {})).toBe('');
        expect(AT.blockReason(old, named('USD/CHF'), NOW, { AUTO_TRADE_MARKETS: 'USD/CHF,US 500' })).toBe('');
    });
    it('the buy request has no take profit, and no stop loss order when the stop is the whole stake', () => {
        const r = AT.buyRequest(record(), { symbol: 'frxUSDCHF', side: 'SELL' });
        expect(r.parameters).toMatchObject({ contract_type: 'MULTDOWN', underlying_symbol: 'frxUSDCHF', amount: 1, multiplier: 100 });
        expect(r.parameters.limit_order).toBeUndefined();
    });
    it('a smaller stop loss is sent as an order', () => {
        const r = AT.buyRequest(record({ settings: AT.cleanSettings({ stopLoss: 0.75 }) }), { symbol: 'frxUSDCHF', side: 'BUY' });
        expect(r.parameters.limit_order).toEqual({ stop_loss: 0.75 });
    });
});

describe('openForSignal and monitor with a fake Deriv', () => {
    const fakeSession = script => async () => ({ send: async req => script(req), close() {} });

    it('opens a trade on an enabled demo account and counts it', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, record());
        const sent = [];
        const res = await AT.openForSignal(sql, { symbol: 'frxUSDCHF', side: 'BUY', name: 'US 500' }, {
            now: () => NOW, env: {}, session: fakeSession(req => { sent.push(req); return { buy: { contract_id: 77 } }; }),
        });
        expect(res).toEqual([{ account: 'VRTC1', opened: 77 }]);
        expect(sent[0].buy).toBe('1');
        const rec = await AT.loadRecord(sql, 'VRTC1');
        expect(rec.tradesToday).toBe(1);
        expect(rec.trades[0]).toMatchObject({ id: 77, status: 'open', side: 'BUY' });
    });

    it('does nothing when the account has it switched off', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, record({ enabled: false }));
        const res = await AT.openForSignal(sql, { symbol: 'frxUSDCHF', side: 'BUY', name: 'US 500' }, { now: () => NOW, env: {}, session: fakeSession(() => { throw new Error('must not be called'); }) });
        expect(res[0].skipped).toBe('off');
    });

    it('moves the lock up and closes the trade when profit falls back', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, record({ trades: [{ id: 5, symbol: 'frxUSDCHF', side: 'BUY', stake: 1, status: 'open', peak: 0, lock: null }] }));
        const profits = [0.1, 0.36, 0.5, 0.4, 0.33]; // lock +0.20 at 0.36, +0.35 at 0.5; closes at 0.33
        let i = 0; const sold = [];
        const notes = [];
        await AT.monitor(sql, {
            now: () => NOW, windowMs: 1000, pollMs: 0, notify: m => notes.push(m),
            session: fakeSession(req => {
                if (req.proposal_open_contract) return { proposal_open_contract: { profit: profits[Math.min(i++, profits.length - 1)], is_sold: 0 } };
                if (req.sell) { sold.push(req.sell); return { sell: { sold_for: 1.33 } }; }
            }),
        });
        expect(sold).toEqual([5]);
        const rec = await AT.loadRecord(sql, 'VRTC1');
        expect(rec.trades[0]).toMatchObject({ status: 'closed', profit: 0.33 });
        expect(rec.lossStreak).toBe(0);
    });

    it('stops itself after the allowed number of losses in a row', () => {
        const rec = record({ settings: AT.cleanSettings({ maxLosses: 2 }) });
        const t1 = { status: 'open' }; const t2 = { status: 'open' };
        expect(AT.settle(rec, t1, -0.75)).toBe('');
        expect(rec.enabled).toBe(true);
        expect(AT.settle(rec, t2, -0.75)).toMatch(/stopped itself/);
        expect(rec.enabled).toBe(false);
    });

    it('a win resets the loss streak', () => {
        const rec = record({ lossStreak: 2 });
        AT.settle(rec, { status: 'open' }, 0.3);
        expect(rec.lossStreak).toBe(0);
    });
});

describe('login without a refresh token', () => {
    test('a login that has not expired is used; an expired one asks the person to sign in again', async () => {
        const env = { AUTOTRADE_SECRET: 'x'.repeat(32) };
        const mk = exp => ({ login: AT.encrypt({ access_token: 'a', refresh_token: '', expires_at: exp }, env), clientId: 'c' });
        await expect(AT.freshLogin(mk(2000000000), 1700000000000, jest.fn(), env)).resolves.toMatchObject({ access_token: 'a' });
        await expect(AT.freshLogin(mk(1600000000), 1700000000000, jest.fn(), env)).rejects.toThrow(/sign in on the site again/i);
    });
});

describe('the bot\'s own profit calculation', () => {
    test('is the price move x multiplier x stake, from exactly zero, and falls back to Deriv when the prices are missing', () => {
        const up = { contract_type: 'MULTUP', entry_spot: 100, current_spot: 100.35, multiplier: 100 };
        expect(AT.ownProfit(up, 2)).toBeCloseTo(0.7, 6);
        expect(AT.ownProfit({ ...up, current_spot: 100 }, 2)).toBeCloseTo(0, 9);
        expect(AT.ownProfit({ ...up, contract_type: 'MULTDOWN' }, 2)).toBeCloseTo(-0.7, 6);
        expect(AT.ownProfit({ contract_type: 'MULTUP', multiplier: 100 }, 2)).toBe(null);
    });
});

describe('the waiting line for signals', () => {
    const sig = { symbol: 'frxUSDCHF', side: 'BUY', name: 'US 500' };
    const deriv = script => async () => ({ send: async req => script(req), close() {} });

    it('keeps a signal when Deriv refuses, then opens it on the next try, once only', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, record());
        await AT.enqueueSignal(sql, sig, NOW);
        let fail = true; let buys = 0;
        const session = async () => { if (fail) throw new Error('429 Too Many Requests'); return { send: async () => { buys++; return { buy: { contract_id: 9 } }; }, close() {} }; };
        await AT.processQueue(sql, { now: () => NOW + 1000, env: {}, session });
        expect([...sql.store.keys()].filter(k => k.startsWith('auto_queue:')).length).toBe(1);
        fail = false;
        await AT.processQueue(sql, { now: () => NOW + 61000, env: {}, session });
        await AT.processQueue(sql, { now: () => NOW + 121000, env: {}, session });
        expect(buys).toBe(1);
        expect([...sql.store.keys()].filter(k => k.startsWith('auto_queue:')).length).toBe(0);
        expect((await AT.loadRecord(sql, 'VRTC1')).tradesToday).toBe(1);
    });

    it('gives up after 5 minutes and says so', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, record());
        await AT.enqueueSignal(sql, sig, NOW);
        const session = async () => { throw new Error('429 Too Many Requests'); };
        await AT.processQueue(sql, { now: () => NOW + 6 * 60000, env: {}, session });
        expect([...sql.store.keys()].some(k => k.startsWith('auto_queue:'))).toBe(false);
        expect((await AT.loadRecord(sql, 'VRTC1')).note).toMatch(/would not connect/);
    });

    it('when Deriv says how long to wait, nobody asks again before that time', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, record());
        await AT.enqueueSignal(sql, sig, NOW);
        let asks = 0;
        const session = async () => { asks++; throw new Error('Could not connect to Deriv (Deriv answered 429 instead of opening the connection (asks to wait 30s): rate limit'); };
        await AT.processQueue(sql, { now: () => NOW + 1000, env: {}, session });
        expect(asks).toBe(1);
        const rep = await AT.processQueue(sql, { now: () => NOW + 10000, env: {}, session });
        expect(asks).toBe(1);
        expect(rep[0].waiting).toMatch(/Deriv asked to wait/);
        await AT.processQueue(sql, { now: () => NOW + 40000, env: {}, session });
        expect(asks).toBe(2);
    });

    it('a skipped account is settled and not tried again', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, record({ enabled: false }));
        await AT.enqueueSignal(sql, sig, NOW);
        const rep = await AT.processQueue(sql, { now: () => NOW + 1000, env: {}, session: deriv(() => { throw new Error('no'); }) });
        expect(rep[0].results[0].skipped).toBe('off');
        expect([...sql.store.keys()].some(k => k.startsWith('auto_queue:'))).toBe(false);
    });
});
