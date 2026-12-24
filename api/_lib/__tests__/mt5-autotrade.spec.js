const AT = require('../auto-trade');
process.env.AUTOTRADE_SECRET = 'test-secret';

// a tiny in-memory stand-in for the database (the queries auto-trade uses)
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
const NOW = Date.UTC(2026, 11, 24, 9, 0, 0);
const acct = over => ({
    accountId: 'DOT1', accountType: 'demo', currency: 'USD', clientId: '1', enabled: true,
    settings: AT.cleanSettings({ groups: ['indices', 'europe', 'asia'], allDay: true }), trades: [], tradesToday: 0, lossStreak: 0,
    login: AT.encrypt({ access_token: 'a', refresh_token: 'r', expires_at: 9999999999 }), ...over,
});
const fakeSession = sent => async () => ({ send: async req => { sent.push(req); return { buy: { contract_id: 500 + sent.length } }; }, close() {} });

// what the MT5 route does for each new signal
async function mt5Signal(sql, name, side, sent) {
    const symbol = AT.symbolOfName(name);
    if (!symbol) { await AT.noteUnavailable(sql, { name: AT.canonName(name), side }, NOW); return null; }
    await AT.enqueueSignal(sql, { symbol, side, name: AT.canonName(name) }, NOW);
    return AT.processQueue(sql, { now: () => NOW, env: {}, session: fakeSession(sent) });
}

describe('MT5 signals are auto-traded', () => {
    it.each([
        ['US100.cash', 'OTC_NDX', 'MULTUP', 'BUY'],
        ['US500.cash', 'OTC_SPC', 'MULTDOWN', 'SELL'],
        ['Europe 50', 'OTC_SX5E', 'MULTUP', 'BUY'],
        ['France 40', 'OTC_FCHI', 'MULTUP', 'BUY'],
        ['Germany 40', 'OTC_GDAXI', 'MULTUP', 'BUY'],
        ['Australia 200', 'OTC_AS51', 'MULTUP', 'BUY'],
        ['Wall Street 30', 'OTC_DJI', 'MULTDOWN', 'SELL'],
    ])('%s opens a $1 trade on %s', async (name, symbol, type, side) => {
        const sql = fakeSql();
        await AT.saveRecord(sql, acct());
        const sent = [];
        await mt5Signal(sql, name, side, sent);
        expect(sent).toHaveLength(1);
        expect(sent[0].parameters).toMatchObject({ underlying_symbol: symbol, contract_type: type, amount: 1, multiplier: 100 });
        const rec = await AT.loadRecord(sql, 'DOT1');
        expect(rec.trades[0]).toMatchObject({ status: 'open', side });
    });
    it('a market that is not ticked is skipped with a reason', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, acct({ settings: AT.cleanSettings({ groups: ['indices'], allDay: true }) }));
        const sent = [];
        await mt5Signal(sql, 'France 40', 'BUY', sent);
        expect(sent).toHaveLength(0);
        expect((await AT.loadRecord(sql, 'DOT1')).lastSkip.why).toMatch(/ticked/);
    });
    it('a market Deriv does not offer says so on the card', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, acct());
        const sent = [];
        await mt5Signal(sql, 'US Mid Cap 400', 'BUY', sent);
        expect(sent).toHaveLength(0);
        expect((await AT.loadRecord(sql, 'DOT1')).lastSkip.why).toMatch(/does not offer/);
    });
    it('the same signal twice does not double the trade', async () => {
        const sql = fakeSql();
        await AT.saveRecord(sql, acct());
        const sent = [];
        await mt5Signal(sql, 'US100.cash', 'BUY', sent);
        await mt5Signal(sql, 'US100.cash', 'BUY', sent);
        expect(sent).toHaveLength(1);
    });
});
