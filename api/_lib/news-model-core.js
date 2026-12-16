// The site's own news analysis engine, shared by the trainer (scripts/train-news-engine.js) and the server.
//
// It learns from history: for every past release it knows the surprise (actual above / below / equal to the forecast)
// and how the currency moved 5, 15 and 60 minutes later (measured in MT5 by mt5/EpmNewsHistory.mq5).
// "Currency strength move" = the percent move of a pair, signed so that + means the currency got stronger.
// Nothing here is AI: it is counting, and the counts are shown with their sample size.

const { kindOf, leadPattern, liftsOnAbove } = require('./news-rules');

const HORIZONS = ['5', '15', '60'];
const MIN_SAMPLES = 3;      // fewer releases than this are not shown
const FX = /^[A-Z]{6}$/;
const METALS = new Set(['XAU', 'XAG', 'XPT', 'XPD']);

/** "Non-Farm Employment Change (MoM)" -> "non farm employment change mom" */
function normTitle(t) {
    return String(t || '')
        .toLowerCase()
        .replace(/[^a-z0-9%]+/g, ' ')
        .trim();
}

/** Percent move of a pair -> strength move of `currency` (+ = the currency got stronger). null when the pair does not contain it. */
function strengthMove(symbol, currency, pct) {
    const sym = String(symbol || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!FX.test(sym.slice(0, 6)) || !Number.isFinite(pct)) return null;
    const base = sym.slice(0, 3);
    const quote = sym.slice(3, 6);
    if (METALS.has(base) || METALS.has(quote)) return null; // gold and silver swing much wider than currencies, they would swamp the averages
    if (base === currency) return pct;
    if (quote === currency) return -pct;
    return null;
}

const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

/** "2025.12.04 13:30" (MT5) or "2025-12-04 13:30" -> milliseconds, or 0. */
function tsOf(t) {
    const m = /(\d{4})\D(\d{2})\D(\d{2})\D+(\d{2}):(\d{2})/.exec(String(t || ''));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : 0;
}

const LEAD_WINDOW = 10 * 86400000; // a lead counts when it came out in the 10 days before
const MIN_LEAD = 5;                // a lead needs this many pairs of releases before it is shown
const RECENT = 6;                  // how many past numbers are kept to show the trend

/** One release: { currency, event, surprise (-1|0|1), moves: { '5': [strength per pair], '15': [...], '60': [...] } } -> { '5': avg, ... } */
function releaseMoves(rel) {
    const out = {};
    for (const h of HORIZONS) out[h] = mean(rel.moves[h] || []);
    return out;
}

function emptyBucket() {
    return { n: 0, up: 0, sum: { 5: 0, 15: 0, 60: 0 }, abs15: 0, m15: 0 };
}

function addTo(bucket, mv) {
    if (mv['15'] === null || mv['15'] === undefined) return;
    bucket.n++;
    if (mv['15'] > 0) bucket.up++;
    for (const h of HORIZONS) bucket.sum[h] += mv[h] === null || mv[h] === undefined ? 0 : mv[h];
    bucket.abs15 += Math.abs(mv['15']);
}

function finish(b) {
    if (!b.n) return null;
    const r = x => Math.round(x * 10000) / 10000;
    return { n: b.n, up: b.up, avg5: r(b.sum[5] / b.n), avg15: r(b.sum[15] / b.n), avg60: r(b.sum[60] / b.n), typical15: r(b.abs15 / b.n) };
}

/** releases -> { events: { 'CAD|cpi m m': stats }, kinds: { 'CAD|inflation': stats } } where stats = { title, n, all, above, below, flat } */
function train(releases) {
    const events = new Map();
    const kinds = new Map();
    const bump = (map, key, label, rel, mv) => {
        let e = map.get(key);
        if (!e) {
            e = { label, all: emptyBucket(), above: emptyBucket(), below: emptyBucket(), flat: emptyBucket(), expUp: emptyBucket(), expDown: emptyBucket() };
            map.set(key, e);
        }
        addTo(e.all, mv);
        // trend: did the forecast expect a higher or a lower number than last time?
        if (Number.isFinite(rel.forecast) && Number.isFinite(rel.previous) && rel.forecast !== rel.previous) {
            addTo(rel.forecast > rel.previous ? e.expUp : e.expDown, mv);
        }
        addTo(rel.surprise > 0 ? e.above : rel.surprise < 0 ? e.below : e.flat, mv);
    };
    for (const rel of releases) rel.ts = rel.ts || tsOf(rel.time);
    const recent = new Map();   // event key -> last numbers [date, actual, forecast]
    const leadStats = new Map(); // target event key -> Map(lead key -> { label, n, agree })
    const sorted = releases.slice().sort((a, b) => a.ts - b.ts);
    const byCur = new Map();
    for (const rel of sorted) {
        if (!byCur.has(rel.currency)) byCur.set(rel.currency, []);
        byCur.get(rel.currency).push(rel);
    }
    for (const list of byCur.values()) {
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            const key = `${r.currency}|${normTitle(r.event)}`;
            if (Number.isFinite(r.actual)) {
                if (!recent.has(key)) recent.set(key, []);
                recent.get(key).push([new Date(r.ts).toISOString().slice(0, 10), r.actual, Number.isFinite(r.forecast) ? r.forecast : null]);
            }
            const re = leadPattern(r.event);
            if (!re || !r.surprise) continue;
            const mine = Math.sign(r.surprise) * (liftsOnAbove(r.event) ? 1 : -1);
            const latest = new Map(); // newest release of each lead inside the window
            for (let j = i - 1; j >= 0 && r.ts - list[j].ts <= LEAD_WINDOW; j--) {
                const l = list[j];
                const lk = normTitle(l.event);
                if (lk === normTitle(r.event) || latest.has(lk) || !l.surprise || !re.test(l.event) || l.ts >= r.ts) continue;
                latest.set(lk, l);
            }
            for (const [lk, l] of latest) {
                const theirs = Math.sign(l.surprise) * (liftsOnAbove(l.event) ? 1 : -1);
                if (!leadStats.has(key)) leadStats.set(key, new Map());
                const m = leadStats.get(key);
                const s = m.get(lk) || { label: l.event, n: 0, agree: 0 };
                s.n++;
                if (theirs === mine) s.agree++;
                m.set(lk, s);
            }
        }
    }
    for (const rel of releases) {
        const mv = releaseMoves(rel);
        bump(events, `${rel.currency}|${normTitle(rel.event)}`, rel.event, rel, mv);
        bump(kinds, `${rel.currency}|${kindOf(rel.event)}`, kindOf(rel.event), rel, mv);
    }
    const pack = map => {
        const out = {};
        for (const [k, e] of map) {
            const all = finish(e.all);
            if (!all || all.n < MIN_SAMPLES) continue;
            out[k] = { label: e.label, all, above: finish(e.above), below: finish(e.below), flat: finish(e.flat), expUp: finish(e.expUp), expDown: finish(e.expDown) };
            if (recent.has(k)) out[k].recent = recent.get(k).slice(-RECENT);
            const ls = leadStats.get(k);
            if (ls) {
                const top = Array.from(ls.values())
                    .filter(x => x.n >= MIN_LEAD)
                    .sort((a, b) => Math.abs(b.agree / b.n - 0.5) - Math.abs(a.agree / a.n - 0.5))
                    .slice(0, 3);
                if (top.length) out[k].leads = top;
            }
        }
        return out;
    };
    return { events: pack(events), kinds: pack(kinds) };
}

const tokens = t => new Set(normTitle(t).split(' ').filter(Boolean));
const jaccard = (a, b) => {
    let both = 0;
    a.forEach(x => b.has(x) && both++);
    return both / (a.size + b.size - both || 1);
};

/** The learned numbers for one calendar event: its own history if it has enough, otherwise its kind's. null when there is nothing. */
function learnedFor(model, event) {
    if (!model || !event) return null;
    const c = event.currency;
    const key = `${c}|${normTitle(event.title)}`;
    let hit = model.events && model.events[key];
    let level = 'event';
    if (!hit && model.events) {
        const want = tokens(event.title);
        let best = 0;
        for (const k of Object.keys(model.events)) {
            if (!k.startsWith(`${c}|`)) continue;
            const j = jaccard(want, tokens(k.slice(4)));
            if (j > best) {
                best = j;
                hit = model.events[k];
            }
        }
        if (best < 0.6) hit = null;
    }
    if (!hit) {
        hit = model.kinds && model.kinds[`${c}|${kindOf(event.title)}`];
        level = 'kind';
    }
    return hit
        ? { level, label: hit.label, all: hit.all, above: hit.above, below: hit.below, expUp: hit.expUp || null, expDown: hit.expDown || null, recent: hit.recent || null, leads: hit.leads || null }
        : null;
}

module.exports = { tsOf, normTitle, strengthMove, releaseMoves, train, learnedFor, HORIZONS, MIN_SAMPLES };
