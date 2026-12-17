#!/usr/bin/env node
// Trains the site's own news engine from the file made by the MT5 script mt5/EpmNewsHistory.mq5.
//
//   node scripts/train-news-engine.js [file.csv ...]
//
// With no file it reads every .csv in data/news-history/ (put each new EpmNewsHistory.csv there, with a different name:
// files are merged and a release that is in two files is counted once, so the engine grows with every run).
// It writes api/_lib/news-model.json. The numbers only ever come from the files.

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
            rel = { time, currency, event, importance: num('importance'), surprise: Number(f[col('surprise')]) || 0, previous: num('previous'), forecast: num('forecast'), actual: num('actual'), moves: { 5: [], 15: [], 60: [] } };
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
    const dir = path.join(__dirname, '..', 'data', 'news-history');
    let files = process.argv.slice(2);
    if (!files.length && fs.existsSync(dir)) files = fs.readdirSync(dir).filter(f => /\.csv$/i.test(f)).map(f => path.join(dir, f));
    if (!files.length) {
        console.error('Usage: node scripts/train-news-engine.js path/to/EpmNewsHistory.csv  (or put files in data/news-history/)');
        process.exit(1);
    }
    const seen = new Map();
    for (const file of files) {
        for (const rel of parse(fs.readFileSync(file, 'utf8'))) {
            const key = `${rel.time}|${rel.currency}|${rel.event}`;
            if (!seen.has(key)) seen.set(key, rel);
        }
    }
    const releases = Array.from(seen.values());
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
    console.log(`Learned from ${out.releases} releases (${out.from} to ${out.to}) in ${files.length} file(s): ${Object.keys(out.events).length} events, ${Object.keys(out.kinds).length} kinds.`);
}

if (require.main === module) main();
module.exports = { parse };
