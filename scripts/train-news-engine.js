#!/usr/bin/env node
// Trains the site's own news engine from the file made by the MT5 script mt5/EpmNewsHistory.mq5.
//
//   node scripts/train-news-engine.js path/to/EpmNewsHistory.csv
//
// It writes api/_lib/news-model.json. Run it again with a newer file to retrain; the numbers only ever come from the file.

const fs = require('fs');
const path = require('path');
const { train, strengthMove, HORIZONS } = require('../api/_lib/news-model-core');

/** One CSV line -> fields (the MT5 script already replaced commas and quotes inside names). */
const split = line => line.split(',');

function parse(text) {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
    const head = split(lines[0]).map(h => h.trim());
    const col = n => head.indexOf(n);
    const need = ['time_server', 'currency', 'event', 'surprise', 'symbol', 'pct_5m', 'pct_15m', 'pct_60m'];
    for (const n of need) if (col(n) < 0) throw new Error(`The file has no "${n}" column. Is it EpmNewsHistory.csv?`);
    const byRelease = new Map();
    for (const line of lines.slice(1)) {
        const f = split(line);
        const currency = (f[col('currency')] || '').trim();
        const event = (f[col('event')] || '').trim();
        const time = (f[col('time_server')] || '').trim();
        if (!currency || !event || !time) continue;
        const key = `${time}|${currency}|${event}`;
        let rel = byRelease.get(key);
        if (!rel) {
            const num = n => {
                const raw = col(n) < 0 ? '' : (f[col(n)] || '').trim();
                return raw === '' || !Number.isFinite(Number(raw)) ? null : Number(raw);
            };
            rel = { time, currency, event, surprise: Number(f[col('surprise')]) || 0, previous: num('previous'), forecast: num('forecast'), actual: num('actual'), moves: { 5: [], 15: [], 60: [] } };
            byRelease.set(key, rel);
        }
        const sym = f[col('symbol')];
        for (const h of HORIZONS) {
            const raw = f[col(`pct_${h}m`)];
            const v = raw === '' || raw === undefined ? null : Number(raw);
            const s = v === null ? null : strengthMove(sym, currency, v);
            if (s !== null) rel.moves[h].push(s);
        }
    }
    return Array.from(byRelease.values());
}

function main() {
    const file = process.argv[2];
    if (!file) {
        console.error('Usage: node scripts/train-news-engine.js path/to/EpmNewsHistory.csv');
        process.exit(1);
    }
    const releases = parse(fs.readFileSync(file, 'utf8'));
    const model = train(releases);
    const times = releases.map(r => r.time).sort();
    const out = {
        trainedAt: new Date().toISOString().slice(0, 10),
        releases: releases.length,
        from: (times[0] || '').slice(0, 10),
        to: (times[times.length - 1] || '').slice(0, 10),
        ...model,
    };
    fs.writeFileSync(path.join(__dirname, '..', 'api', '_lib', 'news-model.json'), JSON.stringify(out));
    console.log(`Learned from ${out.releases} releases (${out.from} to ${out.to}): ${Object.keys(out.events).length} events, ${Object.keys(out.kinds).length} kinds.`);
}

if (require.main === module) main();
module.exports = { parse };
