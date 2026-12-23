/** @jest-environment node */
// Tests the client signal mailbox: only the owner can post signals and manage codes, a client sees signals only with a good
// access code, codes can be switched off or run out, and old signals are not handed out.
const { PGlite } = require('@electric-sql/pglite');

jest.mock('../_lib/db', () => ({ getDb: () => global.__sql }));

const handler = require('../_lib/routes/client-signals');

jest.setTimeout(60000);
let sharedDb;
function makeSql() {
    const db = sharedDb || (sharedDb = new PGlite());
    const sql = async (strings, ...vals) => {
        let q = '';
        strings.forEach((s, i) => { q += s; if (i < vals.length) q += `$${i + 1}`; });
        return (await db.query(q, vals.map(v => (v === undefined ? null : v)))).rows;
    };
    sql.db = db;
    return sql;
}

function call({ method = 'GET', headers = {}, query = {}, body } = {}) {
    return new Promise(resolve => {
        const res = {
            code: 200,
            setHeader() {},
            status(c) { this.code = c; return this; },
            json(b) { resolve({ status: this.code, body: b }); },
        };
        handler({ method, headers, query, body }, res);
    });
}

const OWNER = { authorization: 'Bearer s3cret' };
const sig = (over = {}) => ({ id: 'US 500|M5|1', name: 'US 500', side: 'BUY', entry: 7000.5, stop: 6990.25, target: 7030, tf: 300, ideaFails: 6995, ...over });
const ENV = { ...process.env };

beforeEach(async () => {
    global.__sql = makeSql();
    await global.__sql.db.exec('DROP TABLE IF EXISTS client_signals, client_codes');
    process.env = { ...ENV, SIGNALS_SECRET: 's3cret' };
});
afterEach(() => { process.env = ENV; });

async function newCode(days = 7, name = 'Tester') {
    const r = await call({ method: 'POST', headers: OWNER, body: { action: 'add', name, days } });
    expect(r.status).toBe(200);
    return r.body.code;
}

describe('posting signals (the owner only)', () => {
    test('no key -> 401', async () => {
        expect((await call({ method: 'POST', body: sig() })).status).toBe(401);
    });
    test('a client code cannot post', async () => {
        const code = await newCode();
        expect((await call({ method: 'POST', headers: { authorization: `Bearer ${code}` }, body: sig() })).status).toBe(401);
    });
    test('a good signal is saved once, a repeat is ignored', async () => {
        expect((await call({ method: 'POST', headers: OWNER, body: sig() })).status).toBe(200);
        expect((await call({ method: 'POST', headers: OWNER, body: sig() })).status).toBe(200);
        const rows = await global.__sql`SELECT id FROM client_signals`;
        expect(rows).toHaveLength(1);
    });
    test.each([
        ['side', { side: 'HOLD' }],
        ['entry', { entry: 'abc' }],
        ['name', { name: '' }],
        ['tf', { tf: 5 }],
    ])('a bad %s is refused', async (_k, over) => {
        const r = await call({ method: 'POST', headers: OWNER, body: sig(over) });
        expect(r.status).toBe(400);
        const code = await newCode();
        expect((await call({ headers: { authorization: `Bearer ${code}` } })).body.signals).toHaveLength(0);
    });
});

describe('the plan to draw', () => {
    test('the zone, break and liquidity levels come back with the signal', async () => {
        await call({ method: 'POST', headers: OWNER, body: sig({ zoneTop: 7001, zoneBottom: 6995, zoneStart: 1766300000, bosLevel: 7010, bosFrom: 1766299000, bosTo: 1766299600, liq: 7040, sweep: 6990, sweepTime: 1766299800 }) });
        const code = await newCode();
        const r = await call({ headers: { authorization: `Bearer ${code}` } });
        expect(r.body.signals[0]).toMatchObject({ zoneTop: 7001, zoneBottom: 6995, zoneStart: 1766300000, bosLevel: 7010, bosFrom: 1766299000, bosTo: 1766299600, liq: 7040, sweep: 6990, sweepTime: 1766299800 });
    });
    test('a signal without a plan still works (the levels are 0)', async () => {
        await call({ method: 'POST', headers: OWNER, body: sig() });
        const code = await newCode();
        const r = await call({ headers: { authorization: `Bearer ${code}` } });
        expect(r.body.signals[0]).toMatchObject({ zoneTop: 0, zoneBottom: 0, bosLevel: 0, liq: 0 });
    });
    test('a table made before the plan existed gets the new columns', async () => {
        await global.__sql.db.exec('CREATE TABLE client_signals (id TEXT PRIMARY KEY, name TEXT NOT NULL, side TEXT NOT NULL, entry DOUBLE PRECISION NOT NULL, stop_loss DOUBLE PRECISION NOT NULL, target DOUBLE PRECISION NOT NULL, tf INTEGER NOT NULL, idea_fails DOUBLE PRECISION, created_at BIGINT NOT NULL)');
        await call({ method: 'POST', headers: OWNER, body: sig({ zoneTop: 7001 }) });
        const code = await newCode();
        expect((await call({ headers: { authorization: `Bearer ${code}` } })).body.signals[0].zoneTop).toBe(7001);
    });
});

describe('a client asking for signals', () => {
    test('no code or a wrong code -> 401', async () => {
        expect((await call({})).status).toBe(401);
        expect((await call({ headers: { authorization: 'Bearer EPM-AAAA-BBBB' } })).status).toBe(401);
    });
    test('the owner key is not a client code', async () => {
        expect((await call({ headers: OWNER })).status).toBe(401);
    });
    test('a good code gets the latest signals, with the id first and the fields the bot reads', async () => {
        await call({ method: 'POST', headers: OWNER, body: sig() });
        const code = await newCode();
        const r = await call({ headers: { authorization: `Bearer ${code}` } });
        expect(r.status).toBe(200);
        expect(r.body.signals).toHaveLength(1);
        expect(Object.keys(r.body.signals[0])[0]).toBe('id');
        expect(r.body.signals[0]).toMatchObject({ name: 'US 500', side: 'BUY', status: 'open', entry: 7000.5, stop: 6990.25, target: 7030, tf: 300, ideaFails: 6995 });
        expect(r.body.signals[0].ageSeconds).toBeLessThan(5);
    });
    test('the code also works as ?code=', async () => {
        const code = await newCode();
        expect((await call({ query: { code } })).status).toBe(200);
    });
    test('signals older than 15 minutes are not handed out', async () => {
        await call({ method: 'POST', headers: OWNER, body: sig() });
        await global.__sql`UPDATE client_signals SET created_at = created_at - 1000`;
        const code = await newCode();
        const r = await call({ headers: { authorization: `Bearer ${code}` } });
        expect(r.body.signals).toHaveLength(0);
    });
    test('a switched-off code is refused, and works again when switched on', async () => {
        const code = await newCode();
        await call({ method: 'POST', headers: OWNER, body: { action: 'off', code } });
        const off = await call({ headers: { authorization: `Bearer ${code}` } });
        expect(off.status).toBe(401);
        expect(off.body.error).toMatch(/switched off/);
        await call({ method: 'POST', headers: OWNER, body: { action: 'on', code } });
        expect((await call({ headers: { authorization: `Bearer ${code}` } })).status).toBe(200);
    });
    test('the days start at the first use and the code ends after them', async () => {
        const code = await newCode(7);
        expect((await global.__sql`SELECT started_at FROM client_codes`)[0].started_at).toBeNull();
        expect((await call({ headers: { authorization: `Bearer ${code}` } })).status).toBe(200);
        const started = Number((await global.__sql`SELECT started_at FROM client_codes`)[0].started_at);
        expect(started).toBeGreaterThan(0);
        await global.__sql`UPDATE client_codes SET started_at = ${started - 8 * 86400}`;
        const r = await call({ headers: { authorization: `Bearer ${code}` } });
        expect(r.status).toBe(401);
        expect(r.body.error).toMatch(/ended/);
    });
    test('0 days means no end', async () => {
        const code = await newCode(0);
        await call({ headers: { authorization: `Bearer ${code}` } });
        await global.__sql`UPDATE client_codes SET started_at = 1000`;
        expect((await call({ headers: { authorization: `Bearer ${code}` } })).status).toBe(200);
    });
});

describe('managing codes (the owner only)', () => {
    test('a client cannot manage codes', async () => {
        const code = await newCode();
        expect((await call({ method: 'POST', headers: { authorization: `Bearer ${code}` }, body: { action: 'list' } })).status).toBe(401);
    });
    test('add needs a name, list shows the codes, remove deletes one', async () => {
        expect((await call({ method: 'POST', headers: OWNER, body: { action: 'add', name: '' } })).status).toBe(400);
        const a = await newCode(7, 'Canada tester');
        expect(a).toMatch(/^EPM-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
        const list = await call({ method: 'POST', headers: OWNER, body: { action: 'list' } });
        expect(list.body.codes).toHaveLength(1);
        expect(list.body.codes[0]).toMatchObject({ code: a, name: 'Canada tester', active: true, days: 7, startedAt: null });
        await call({ method: 'POST', headers: OWNER, body: { action: 'remove', code: a } });
        expect((await call({ method: 'POST', headers: OWNER, body: { action: 'list' } })).body.codes).toHaveLength(0);
    });
    test('an unknown code cannot be switched off', async () => {
        expect((await call({ method: 'POST', headers: OWNER, body: { action: 'off', code: 'EPM-NOPE-NOPE' } })).status).toBe(400);
    });
});

describe('Telegram copy of each new signal', () => {
    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });
    const withTelegram = () => { process.env.TELEGRAM_BOT_TOKEN = 'tok'; process.env.TELEGRAM_CHAT_ID = '-100'; };

    test('a new signal is sent to Telegram once, a repeat is not', async () => {
        withTelegram();
        const calls = [];
        global.fetch = jest.fn(async (url, opt) => { calls.push({ url, body: JSON.parse(opt.body) }); return { ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) }; });
        expect((await call({ method: 'POST', headers: OWNER, body: sig() })).status).toBe(200);
        expect((await call({ method: 'POST', headers: OWNER, body: sig() })).status).toBe(200);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toContain('api.telegram.org/bottok/sendMessage');
        expect(calls[0].body.chat_id).toBe('-100');
        expect(calls[0].body.text).toContain('BUY SIGNAL');
        expect(calls[0].body.text).toContain('US 500');
        expect(calls[0].body.text).toContain('7000.5');
    });
    test('a Telegram failure never stops the mailbox', async () => {
        withTelegram();
        global.fetch = jest.fn(async () => { throw new Error('network down'); });
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const r = await call({ method: 'POST', headers: OWNER, body: sig() });
        spy.mockRestore();
        expect(r.status).toBe(200);
        const code = await newCode();
        expect((await call({ headers: { authorization: `Bearer ${code}` } })).body.signals).toHaveLength(1);
    });
    test('nothing is sent without the Telegram settings, or when MT5_TELEGRAM=off', async () => {
        global.fetch = jest.fn();
        await call({ method: 'POST', headers: OWNER, body: sig() });
        withTelegram(); process.env.MT5_TELEGRAM = 'off';
        await call({ method: 'POST', headers: OWNER, body: sig({ id: 'other' }) });
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

describe('Chart pictures and results', () => {
    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });
    const withTelegram = () => { process.env.TELEGRAM_BOT_TOKEN = 'tok'; process.env.TELEGRAM_CHAT_ID = '-100'; };
    const candles = Array.from({ length: 60 }, (_, i) => [1700000000 + i * 300, 7000 + i * 0.2, 7002 + i * 0.2, 6998 + i * 0.2, 7001 + i * 0.2]);
    const hits = [];
    const fakeFetch = () => jest.fn(async (url, opt) => {
        hits.push({ url, body: opt.body });
        return { ok: true, json: async () => ({ ok: true, result: { message_id: 50 + hits.length } }) };
    });

    test('a signal with candles goes to Telegram as a picture; its result is a reply with a picture, once', async () => {
        withTelegram(); hits.length = 0; global.fetch = fakeFetch();
        const plan = { zoneTop: 7002, zoneBottom: 6998, zoneStart: 1700000300, bosLevel: 7005, bosFrom: 1700000600, bosTo: 1700001200 };
        expect((await call({ method: 'POST', headers: OWNER, body: sig({ candles, ...plan }) })).status).toBe(200);
        expect(hits).toHaveLength(1);
        expect(hits[0].url).toContain('/sendPhoto');
        expect(String(hits[0].body.get('caption'))).toContain('BUY SIGNAL');
        const ev = { action: 'result', id: 'US 500|M5|1', kind: 'LADDER', pct: 0.35, candles, time: 1700005000, signalTime: 1700002000 };
        const r1 = await call({ method: 'POST', headers: OWNER, body: ev });
        expect(r1.body.announced).toBe(true);
        expect(hits).toHaveLength(2);
        expect(hits[1].url).toContain('/sendPhoto');
        expect(String(hits[1].body.get('caption'))).toContain('LADDER STEP');
        expect(JSON.parse(hits[1].body.get('reply_parameters')).message_id).toBe(51);
        expect((await call({ method: 'POST', headers: OWNER, body: ev })).body.announced).toBe(false);
        expect(hits).toHaveLength(2);
        const stop = await call({ method: 'POST', headers: OWNER, body: { ...ev, kind: 'STOP', pct: -1 } });
        expect(stop.body.announced).toBe(true);
        expect(String(hits[2].body.get('caption'))).toContain('STOPPED');
    });
    test('without candles the text goes out; a result for an unknown signal says nothing; a bad kind is refused', async () => {
        withTelegram(); hits.length = 0; global.fetch = fakeFetch();
        await call({ method: 'POST', headers: OWNER, body: sig() });
        expect(hits[0].url).toContain('/sendMessage');
        const unknown = await call({ method: 'POST', headers: OWNER, body: { action: 'result', id: 'nope', kind: 'TARGET', pct: 0 } });
        expect(unknown.body.announced).toBe(false);
        expect((await call({ method: 'POST', headers: OWNER, body: { action: 'result', id: 'US 500|M5|1', kind: 'WIN', pct: 0 } })).status).toBe(400);
        expect((await call({ method: 'POST', headers: {}, body: { action: 'result', id: 'x', kind: 'TARGET' } })).status).toBe(401);
    });
});
