// News page: this week's economic calendar, plus a short AI note for each high-impact event.
//
// Calendar: the same free ForexFactory feed (published by Fair Economy) that the signal machine uses.
// The AI note comes from Gemini (GEMINI_API_KEY, same key as the chart review). Both are cached,
// because the feed rate-limits and the AI costs quota. Everything fails open: no feed = an empty list
// with a message, no AI = the calendar without notes.
//
// Plain CommonJS, same as the other api/ files.

const { ruleNote, kindOf } = require('./_lib/news-rules');
const { learnedFor } = require('./_lib/news-model-core');
const { loadHeadlines } = require('./_lib/headlines');
const { predict } = require('./_lib/news-predict');
const track = require('./_lib/news-track');
const { loadPosts } = require('./_lib/trump-posts');
const { getDb, dbConfigured } = require('./_lib/db');
const { authorised } = require('./_lib/signals-auth');

/** The back-tested past releases (made by scripts/build-news-backtest.js), newest first. */
function backtestRows() {
    try {
        return require('./_lib/news-backtest.json').slice().sort((a, b) => b.time - a.time);
    } catch (err) {
        return [];
    }
}
const model = require('./_lib/news-model.json');

const DEFAULT_FEED = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const FALLBACK_MODEL = 'gemini-3.5-flash-lite';
const FEED_TTL_MS = 15 * 60 * 1000;
const AI_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_AI_EVENTS = 30;

let feedCache = { at: 0, events: null };
let aiCache = { at: 0, key: '', notes: null };

/** Raw feed rows -> [{ id, title, currency, time (epoch seconds), impact, forecast, previous }]. Bad rows are dropped. */
function normalize(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const e of raw) {
        if (!e || typeof e !== 'object') continue;
        const ms = Date.parse(e.date);
        const currency = String(e.country || e.currency || '').toUpperCase();
        if (!Number.isFinite(ms) || !/^[A-Z]{3}$/.test(currency)) continue;
        const impact = String(e.impact || '').toLowerCase();
        out.push({
            id: `${currency}|${Math.floor(ms / 1000)}|${String(e.title || '').slice(0, 60)}`,
            title: String(e.title || 'Event').slice(0, 120),
            currency,
            time: Math.floor(ms / 1000),
            impact: ['high', 'medium', 'low'].includes(impact) ? impact : 'low',
            forecast: String(e.forecast || '').slice(0, 30),
            previous: String(e.previous || '').slice(0, 30),
        });
    }
    return out.sort((a, b) => a.time - b.time);
}

async function loadFeed(now) {
    if (feedCache.events && now - feedCache.at < FEED_TTL_MS) return { events: feedCache.events, status: 'cache' };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
        const res = await fetch(process.env.NEWS_FEED_URL || DEFAULT_FEED, { signal: ctl.signal, headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`the news feed answered ${res.status}`);
        const events = normalize(await res.json());
        feedCache = { at: now, events };
        return { events, status: 'fresh' };
    } catch (err) {
        const why = err && err.name === 'AbortError' ? 'timed out' : (err && err.message) || 'failed';
        if (feedCache.events) return { events: feedCache.events, status: `old data (${why})` };
        return { events: [], status: `unavailable: ${why}` };
    } finally {
        clearTimeout(timer);
    }
}

const SYSTEM = `You are a careful economic-calendar explainer for forex traders. You never promise profit and never claim to know the result before it is released.
You receive upcoming high-impact events as JSON rows: id, currency, title, forecast, previous.
For EACH row write:
- "lean": what the forecast says compared with the previous number, in at most 14 words (for example "Inflation expected to rise from 0.2% to 0.3%"). If forecast or previous is empty, say "No forecast published yet".
- "above": at most 18 words, what usually happens to that currency (and to the pair against USD) if the real number comes out ABOVE the forecast.
- "below": the same if it comes out BELOW the forecast.
- "tip": at most 14 words of practical advice (for example "Wait for the first 5-minute candle to close").
- "why": at most 22 words, what this number measures and why traders care about it.
- "pairs": up to 4 markets that usually react, such as ["USD/CAD","CAD/JPY","Gold"].
Rules: do not invent numbers; a higher inflation, growth or jobs number usually makes the currency stronger (traders expect higher interest rates), except unemployment and jobless claims, where higher is weaker. Plain English.
Answer ONLY with a JSON array: [{"id": string, "lean": string, "above": string, "below": string, "tip": string, "why": string, "pairs": string[]}]`;

async function askGemini(events, apiKey) {
    const rows = events.map(e => ({ id: e.id, currency: e.currency, title: e.title, forecast: e.forecast, previous: e.previous }));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    const ask = model =>
        fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
            method: 'POST',
            signal: ctl.signal,
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: SYSTEM }] },
                contents: [{ role: 'user', parts: [{ text: JSON.stringify(rows) }] }],
                generationConfig: { temperature: 0.2, responseMimeType: 'application/json', maxOutputTokens: 8192 },
            }),
        });
    try {
        let r = await ask(MODEL);
        if (r.status === 404 && MODEL !== FALLBACK_MODEL) r = await ask(FALLBACK_MODEL);
        if (!r.ok) {
            console.error('news: gemini error', r.status);
            return null;
        }
        const data = await r.json();
        const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
        const parsed = JSON.parse(text.replace(/^```json\s*|```$/g, '').trim());
        if (!Array.isArray(parsed)) return null;
        const notes = {};
        const cut = (v, n) => String(v || '').slice(0, n);
        for (const p of parsed) {
            if (p && typeof p.id === 'string') notes[p.id] = {
                lean: cut(p.lean, 120), above: cut(p.above, 160), below: cut(p.below, 160), tip: cut(p.tip, 120), why: cut(p.why, 180),
                pairs: (Array.isArray(p.pairs) ? p.pairs : []).slice(0, 4).map(x => cut(x, 14)).filter(Boolean),
            };
        }
        return notes;
    } catch (err) {
        console.error('news: gemini failed', err && err.message);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function loadNotes(events, now) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return { notes: null, status: 'off (no AI key)' };
    const wanted = events.filter(e => e.impact === 'high' && e.time > now - 3600).slice(0, MAX_AI_EVENTS);
    if (!wanted.length) return { notes: {}, status: 'no high-impact events ahead' };
    const key = wanted.map(e => `${e.id}|${e.forecast}|${e.previous}`).join(';');
    if (aiCache.notes && aiCache.key === key && now * 1000 - aiCache.at < AI_TTL_MS) return { notes: aiCache.notes, status: 'cache' };
    const notes = await askGemini(wanted, apiKey);
    if (!notes) return aiCache.notes ? { notes: aiCache.notes, status: 'old notes' } : { notes: null, status: 'unavailable' };
    aiCache = { at: now * 1000, key, notes };
    return { notes, status: 'fresh' };
}

module.exports = async function handler(req, res) {
    // MT5 sends the actual number of each release here the moment the calendar has it (mt5/EpmNewsActuals.mq5)
    if (req.method === 'POST') {
        res.setHeader('Cache-Control', 'no-store');
        if (!authorised(req)) {
            res.status(401).json({ error: 'Unauthorised' });
            return;
        }
        if (!dbConfigured()) {
            res.status(503).json({ error: 'No database' });
            return;
        }
        try {
            let body = req.body;
            if (typeof body === 'string') body = JSON.parse(body);
            const saved = await track.saveActuals(getDb(), body && body.items, Math.floor(Date.now() / 1000));
            res.status(200).json({ saved });
        } catch (err) {
            console.error('news actuals error:', err);
            res.status(400).json({ error: 'Could not save the numbers' });
        }
        return;
    }
    if (req.method !== 'GET') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }
    try {
        const nowMs = Date.now();
        // the track record (History button): saved predictions and how they went
        if (req.query && req.query.history) {
            if (!dbConfigured()) {
                res.status(200).json({ rows: [], backtest: backtestRows(), note: 'The live track record needs the database.' });
                return;
            }
            try {
                const sql = getDb();
                const now = Math.floor(nowMs / 1000);
                await track.resolve(sql, now).catch(err => console.error('news track resolve:', err && err.message));
                res.setHeader('Cache-Control', 'no-store');
                res.status(200).json({ rows: await track.history(sql), backtest: backtestRows(), now, note: track.lastResolveError() });
            } catch (err) {
                console.error('news history error:', err);
                res.status(500).json({ error: 'The track record could not be loaded.' });
            }
            return;
        }
        // Trump's public posts, read every minute by the page (not early access: everybody sees them at the same time)
        if (req.query && req.query.posts) {
            const { posts, ok } = await loadPosts(nowMs);
            res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
            res.status(200).json({ posts, ok, now: Math.floor(nowMs / 1000) });
            return;
        }
        const feed = await loadFeed(nowMs);
        const [ai, heads] = await Promise.all([
            loadNotes(feed.events, Math.floor(nowMs / 1000)),
            loadHeadlines(nowMs).catch(() => ({ items: [], feeds: 0 })),
        ]);
        // the AI note when there is one, otherwise the plain-rules outlook, so every high / medium release has content
        // plus what the site's own engine learned from history (scripts/train-news-engine.js), when it has enough releases
        // the real numbers MT5 has sent for releases that already happened (best effort)
        if (dbConfigured()) {
            try {
                const nowS = Math.floor(nowMs / 1000);
                const rows = await Promise.race([track.loadActuals(getDb(), nowS - 8 * 86400, nowS + 3600), new Promise(r => setTimeout(() => r([]), 2500))]);
                track.attachActuals(feed.events, rows);
            } catch (err) {
                console.error('news actuals load:', err && err.message);
            }
        }
        const events = feed.events.map(base => {
            const e = { ...base, kind: kindOf(base.title) };
            if (e.impact === 'low') return e;
            const row = { ...e, ai: ai.notes && ai.notes[e.id] ? ai.notes[e.id] : ruleNote(e) };
            const learned = model.releases ? learnedFor(model, e) : null;
            if (learned) row.learned = learned;
            row.pred = predict(row, { headlines: heads.items || [], events: feed.events, now: Math.floor(nowMs / 1000) });
            return row;
        });
        // remember what we predicted, so the History panel can show how it went (best effort, never blocks the page)
        if (dbConfigured()) {
            await Promise.race([
                track.record(getDb(), events, Math.floor(nowMs / 1000)).catch(err => console.error('news track record:', err && err.message)),
                new Promise(r => setTimeout(r, 4000)),
            ]);
        }
        res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
        res.status(200).json({ events, feed: feed.status, ai: ai.status, now: Math.floor(nowMs / 1000), headlines: heads.items || [], model: { releases: model.releases || 0, from: model.from || '', to: model.to || '' } });
    } catch (err) {
        console.error('news error:', err);
        res.status(500).json({ error: 'The news could not be loaded. Please try again.' });
    }
};
module.exports._normalize = normalize;
