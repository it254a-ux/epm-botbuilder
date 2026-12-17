#!/usr/bin/env node
// Builds the "back-tested" part of the History panel: for every past release in data/news-history/*.csv it makes the
// prediction the site would have made using ONLY the releases before it, and compares it with what price did.
//
//   node scripts/build-news-backtest.js
//
// Writes api/_lib/news-backtest.json. Run it again whenever a new history file is added.

const fs = require('fs');
const path = require('path');
const { parse } = require('./train-news-engine');
const { train, learnedFor, releaseMoves, tsOf, normTitle } = require('../api/_lib/news-model-core');
const { kindOf } = require('../api/_lib/news-rules');
const { predict } = require('../api/_lib/news-predict');
const { PAIRS } = require('../api/_lib/news-track');

const WARM_UP = 40; // the first releases only teach the engine
const dir = path.join(__dirname, '..', 'data', 'news-history');
const seen = new Map();
for (const f of fs.readdirSync(dir).filter(x => /\.csv$/i.test(x))) {
    for (const rel of parse(fs.readFileSync(path.join(dir, f), 'utf8'))) {
        const key = `${rel.time}|${rel.currency}|${rel.event}`;
        if (!seen.has(key)) seen.set(key, rel);
    }
}
const all = Array.from(seen.values())
    .map(r => ({ ...r, ms: tsOf(r.time) }))
    .filter(r => r.ms)
    .sort((a, b) => a.ms - b.ms);

// the calendar as it looked: forecast and previous of every release, for the "related releases" factor
const calendar = all.map((r, i) => ({ id: `bt${i}`, currency: r.currency, title: r.event, forecast: r.forecast, previous: r.previous, time: Math.floor(r.ms / 1000) }));

const rows = [];
let model = null;
let modelUpTo = -1;
all.forEach((r, i) => {
    if (i < WARM_UP || !PAIRS[r.currency] || r.importance === 1) return;
    // everything strictly earlier than this release (releases at the same minute share one price move, so they are left out)
    let upTo = i;
    while (upTo > 0 && all[upTo - 1].ms >= r.ms) upTo--;
    if (upTo < WARM_UP) return;
    if (upTo !== modelUpTo) {
        model = train(all.slice(0, upTo));
        modelUpTo = upTo;
    }
    const mv = releaseMoves(r);
    if (mv['60'] === null || mv['60'] === undefined || mv['15'] === null || mv['15'] === undefined) return;
    const ev = { id: calendar[i].id, currency: r.currency, title: r.event, kind: kindOf(r.event), forecast: r.forecast, previous: r.previous, time: calendar[i].time };
    ev.learned = learnedFor(model, ev);
    const pred = predict(ev, { events: calendar, headlines: [], now: ev.time - 3600 });
    const round = x => Math.round(x * 10000) / 10000;
    const path5 = new Array(16).fill(null);
    path5[3] = 0;
    if (mv['5'] !== null && mv['5'] !== undefined) path5[4] = round(mv['5']);
    path5[6] = round(mv['15']);
    path5[15] = round(mv['60']);
    rows.push({
        id: `bt:${r.time}|${r.currency}|${normTitle(r.event)}`,
        currency: r.currency,
        title: r.event,
        kind: ev.kind,
        impact: r.importance === 3 ? 'high' : 'medium',
        time: ev.time,
        dir: pred.dir,
        level: pred.level,
        head: pred.head,
        factors: pred.factors,
        symbol: PAIRS[r.currency][0],
        path: path5,
        move15: round(mv['15']),
        move60: round(mv['60']),
        outcome: round(mv['60']) * pred.dir > 0 ? 'hit' : 'miss',
        backtest: true,
    });
});

fs.writeFileSync(path.join(__dirname, '..', 'api', '_lib', 'news-backtest.json'), JSON.stringify(rows));
const hits = rows.filter(r => r.outcome === 'hit').length;
console.log(`Back-tested ${rows.length} releases: right ${hits} (${Math.round((hits / rows.length) * 100)}%).`);
const by = {};
rows.forEach(r => {
    const b = (by[r.kind] = by[r.kind] || [0, 0]);
    b[1]++;
    if (r.outcome === 'hit') b[0]++;
});
console.log(JSON.stringify(by));
