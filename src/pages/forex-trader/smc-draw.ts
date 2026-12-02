/**
 * Draws the Smart Money markings on the chart, named the way the two videos name them:
 * BOS, SUPPLY / DEMAND ZONE (unmitigated / mitigated), SELL / BUY SIDE LIQUIDITY 🎯, MINOR INDUCEMENT, MAJOR INDUCEMENT ( TRAP ),
 * LS, MSS, IL-1, IL-2 and the trade box (risk above / reward below an entry, flipped for a BUY).
 * Pure drawing: it only reads the overlay that smc.ts calculated.
 */
import type {
    IChartApi,
    IPriceLine,
    ISeriesApi,
    SeriesMarker,
    SeriesType,
    Time,
    UTCTimestamp,
} from 'lightweight-charts';
import type { Candle } from './engine';
import type { SmcOverlay } from './smc';
import type { Control } from './smc-control';

export interface SmcDrawTarget {
    chart: IChartApi;
    series: ISeriesApi<SeriesType>;
    /** Every extra series created here is added to this list, so the chart can remove them on the next redraw. */
    extra: ISeriesApi<SeriesType>[];
    /** Every price line created here is added to this list, for the same reason. */
    lines: IPriceLine[];
}

const C = {
    supplyFill: 'rgba(248,152,136,0.26)',
    supplyEdge: '#f89888',
    supplyText: '#ff9a88',
    demandFill: 'rgba(112,216,184,0.24)',
    demandEdge: '#70d8b8',
    demandText: '#6ee7c8',
    line: '#cbd5e1',
    lineText: '#e2e8f0',
    bos: '#22d3ee',
    mss: '#f9a8d4',
    poc: '#f0abfc',
    minor: '#ffffff',
    major: '#fbbf24',
    target: '#fcd34d',
    sweep: '#a855f7',
    broken: '#94a3b8',
    entry: '#3b82f6',
    sl: '#ef4444',
    tp: '#22c55e',
    riskFill: 'rgba(245,158,11,0.18)',
    rewardFill: 'rgba(45,212,191,0.22)',
    riskFaint: 'rgba(245,158,11,0.08)',
    rewardFaint: 'rgba(45,212,191,0.10)',
};

/** The drawing runs this many candle slots to the right of the last candle: the empty space where the names of the current setup are listed. */
export const SMC_GUTTER_BARS = 40;

/** Past setups drawn at most this many at once (each one is about a dozen small series). */
const MAX_HISTORY_DRAWN = 24;

/**
 * @param o       the current setup (null when there is none right now)
 * @param history earlier setups, each already fixed (they end where their own trade ended)
 * @param view    only past setups that touch this time window are drawn, so scrolling back draws more, and the chart stays light
 */
export function drawSmc(
    t: SmcDrawTarget,
    o: SmcOverlay | null,
    candles: Candle[],
    history: SmcOverlay[] = [],
    view?: { from: number; to: number },
    controlFallback?: Control | null
): { markers: SeriesMarker<Time>[]; levels: number[] } {
    const { chart, extra, lines } = t;
    const len = candles[candles.length - 1].time - candles[candles.length - 2].time || 900;
    const lastT = candles[candles.length - 1].time;
    const defaultEndT = lastT + len * SMC_GUTTER_BARS;
    const markers: SeriesMarker<Time>[] = [];
    const levels: number[] = [];

    // The chart gives a slot to every time that has data, not to every minute: empty slots to the right of the last candle are made
    // here (invisible), so everything drawn there is spaced like real candles.
    const spacer = chart.addLineSeries({
        color: 'rgba(0,0,0,0)',
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
    });
    spacer.setData(
        Array.from({ length: SMC_GUTTER_BARS }, (_, k) => ({ time: (lastT + len * (k + 1)) as UTCTimestamp }))
    );
    extra.push(spacer);

    /** The candle time closest to `time`, so a label always sits on a real candle. */
    const nearest = (time: number) => {
        let best = candles[0].time;
        for (const c of candles) if (Math.abs(c.time - time) < Math.abs(best - time)) best = c.time;
        return best;
    };
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

    // ---- the names: written on their lines by the chart itself (so they stay fixed when the chart is dragged or zoomed).
    // Names of two or more words are shortened (the ABR button lists them) and no name is written twice for the same level.
    const SHORT: [RegExp, (m: RegExpMatchArray) => string][] = [
        [/^(SELL|BUY) ENTRY AREA · (SUPPLY|DEMAND) ZONE · (MITIGATED|UNMITIGATED)$/, m => m[0]], // the entry area is the key point of the picture: always written in full
        [/^MAJOR INDUCEMENT/, () => 'MIT'],
        [/^MINOR INDUCEMENT/, () => 'MI'],
        [/^(SELL|BUY) SIDE LIQUIDITY/, m => `${m[1] === 'SELL' ? 'SSL' : 'BSL'} 🎯`],
        [/^POC \+ ZONE$/, () => 'POC+Z'],
        [/^(IL-\d) broken$/, m => `${m[1]} ✗`],
        [/^LAST HIGHER LOW/, () => 'LHL'],
        [/^LAST LOWER HIGH/, () => 'LLH'],
        [/^LAST LOW/, () => 'LSL'],
        [/^LAST HIGH/, () => 'LSH'],
    ];
    const short = (text: string) => {
        for (const [re, f] of SHORT) {
            const m = text.match(re);
            if (m) return f(m);
        }
        return text;
    };
    const named = new Set<string>();

    // ---- every name drawn goes in these lists; decluttering (below) hides the less important one when two would touch.
    interface Cand {
        series: ISeriesApi<SeriesType> | null; // null = a marker of the candle series itself
        marker: SeriesMarker<Time>;
        prio: number;
        time: number;
        price: number | null;
        hi?: number;
        lo?: number;
        shown?: boolean;
    }
    interface AxisTag {
        line: IPriceLine;
        price: number;
        prio: number;
        shown?: boolean;
    }
    const cands: Cand[] = [];
    const axes: AxisTag[] = [];
    /** 1 = never hidden (entry, exit) ... 6 = first to go (small swing tags). */
    const prioOf = (text: string) => {
        if (/^(ES|EB|TARGET|SL)/.test(text)) return 1;
        if (/^(BOS|SEA|BEA|MSS|SELL ENTRY|BUY ENTRY)/.test(text)) return 2;
        if (/^(MIT|MI$|SSL|BSL|LS$|LSL|LSH|LHL|LLH)/.test(text)) return 3;
        if (/^IL-/.test(text)) return 4;
        if (/^(HH|HL|LH|LL|BC|RL)$/.test(text)) return 6;
        return 5;
    };

    /** A horizontal line from t0 to t1 with its name written on it. */
    const segment = (
        price: number,
        t0: number,
        t1: number,
        color: string,
        text: string | null,
        textColor: string,
        labelAt: number,
        opts: { width?: 1 | 2 | 3 | 4; dashed?: boolean; hidden?: boolean } = {}
    ) => {
        const to = Math.max(t1, t0 + len);
        if (text) {
            const key = `${short(text)}|${price.toFixed(2)}`;
            text = named.has(key) ? null : short(text);
            if (text) named.add(key);
        }
        // a name placed after the last candle stays exactly there (the open space on the right), others snap to a candle
        const labelT = text ? clamp(labelAt > lastT ? labelAt : nearest(labelAt), t0, to) : t0;
        const times = Array.from(new Set([t0, labelT, to])).sort((a, b) => a - b);
        const s = chart.addLineSeries({
            color: opts.hidden ? 'rgba(0,0,0,0)' : color,
            lineWidth: opts.width ?? 1,
            lineStyle: opts.dashed ? 2 : 0,
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
        });
        // a drawn line must not stretch the price scale: the candles (and the levels near them) decide the view
        s.applyOptions({ autoscaleInfoProvider: () => null } as never);
        s.setData(times.map(time => ({ time: time as UTCTimestamp, value: price })));
        if (text) {
            cands.push({
                series: s,
                marker: { time: labelT as UTCTimestamp, position: 'inBar', shape: 'circle', size: 0, color: textColor, text },
                prio: prioOf(text),
                time: labelT,
                price,
            });
        }
        extra.push(s);
    };
    /** Shaded area between two prices, from t0 to t1. */
    const zone = (t0: number, t1: number, base: number, edge: number, fill: string) => {
        const z = chart.addBaselineSeries({
            baseValue: { type: 'price', price: base },
            topLineColor: 'rgba(0,0,0,0)',
            topFillColor1: fill,
            topFillColor2: fill,
            bottomLineColor: 'rgba(0,0,0,0)',
            bottomFillColor1: fill,
            bottomFillColor2: fill,
            lineWidth: 1,
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
        });
        // a far stop-loss zone must not flatten the candles on the first load
        z.applyOptions({ autoscaleInfoProvider: () => null } as never);
        z.setData([
            { time: t0 as UTCTimestamp, value: edge },
            { time: t1 as UTCTimestamp, value: edge },
        ]);
        extra.push(z);
    };
    /** Name boxes on the price scale: white text on a strong colour. A light colour (white, pink) is darkened so white text stays sharp. */
    const boxOf = (hex: string) => {
        const n = parseInt(hex.replace('#', ''), 16);
        const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        if (lum <= 0.55) return hex;
        const k = 0.4; // keep 40% of the brightness
        const h = (v: number) => Math.round(v * k).toString(16).padStart(2, '0');
        return `#${h(r)}${h(g)}${h(b)}`;
    };
    const axisLine = (price: number, title: string, color: string, dashed = false, prio = 1) => {
        const line = t.series.createPriceLine({
            price,
            color,
            lineWidth: 2,
            lineStyle: dashed ? 2 : 0,
            axisLabelVisible: true,
            axisLabelColor: boxOf(color),
            axisLabelTextColor: '#ffffff',
            title,
        });
        lines.push(line);
        axes.push({ line, price, prio });
    };
    /** Only the name box on the price scale (like SELL ENTRY AREA); the line itself is drawn separately. */
    const axisTag = (price: number, title: string, color: string, prio = 2) => {
        const line = t.series.createPriceLine({
            price,
            color,
            lineWidth: 1,
            lineStyle: 2,
            lineVisible: false,
            axisLabelVisible: true,
            axisLabelColor: boxOf(color),
            axisLabelTextColor: '#ffffff',
            title,
        });
        lines.push(line);
        axes.push({ line, price, prio });
    };

    /** Draws one setup. The current one runs on to the right edge; a past one stops where its own trade stopped. */
    const one = (o: SmcOverlay, main: boolean) => {
        const sell = o.side === 'SELL';
        const endT = o.endTime != null ? o.endTime : defaultEndT;
        const anchor = o.endTime != null ? o.endTime : lastT;
        // ---- the zone (SUPPLY ZONE for a SELL, DEMAND ZONE for a BUY), named UNMITIGATED until price touches it
        const zFill = sell ? C.supplyFill : C.demandFill;
        const zEdge = sell ? C.supplyEdge : C.demandEdge;
        const zText = sell ? C.supplyText : C.demandText;
        zone(o.zone.startTime, endT, o.zone.bottom, o.zone.top, zFill);
        segment(o.zone.top, o.zone.startTime, endT, zEdge, null, zEdge, anchor);
        segment(o.zone.bottom, o.zone.startTime, endT, zEdge, null, zEdge, anchor);
        // an earlier setup is drawn light: its zone, trade box and entry / exit marks only (no names), so old setups never cover the current one
        if (main)
            segment(
                (o.zone.top + o.zone.bottom) / 2,
                o.zone.startTime,
                endT,
                zEdge,
                o.zone.label,
                // the most important name: bright white, written in the open space to the right of the last candle (not over the candles)
                o.endTime == null ? '#ffffff' : zText,
                o.endTime == null ? lastT + len * 21 : anchor - len * 14,
                { hidden: true }
            );

        if (main) {
            // ---- BOS (the swing that was broken, up to the candle that closed through it)
            segment(
                o.bos.price,
                o.bos.fromTime,
                o.bos.toTime ?? anchor,
                C.bos,
                o.bos.label,
                C.bos,
                (o.bos.fromTime + (o.bos.toTime ?? anchor)) / 2,
                { width: 2 }
            );

            // ---- the target: SELL SIDE LIQUIDITY 🎯 (BUY: BUY SIDE LIQUIDITY 🎯)
            segment(o.target.price, o.target.fromTime, endT, C.target, o.target.label, C.target, anchor - len * 20, {
                width: 1,
            });

            // ---- inducements (minor, then the major trap) and the sweep (LS)
            if (o.minor) {
                const to = o.minor.toTime ?? (o.minor.pending ? endT : anchor);
                segment(
                    o.minor.price,
                    o.minor.fromTime,
                    to,
                    C.minor,
                    o.minor.label,
                    C.minor,
                    (o.minor.fromTime + to) / 2,
                    { dashed: o.minor.pending }
                );
            }
            if (o.major) {
                const to = o.major.toTime ?? (o.major.pending ? endT : anchor);
                segment(
                    o.major.price,
                    o.major.fromTime,
                    to,
                    C.major,
                    o.major.label,
                    C.major,
                    (o.major.fromTime + to) / 2,
                    { width: 2, dashed: o.major.pending }
                );
                if (!o.major.pending)
                    markers.push({
                        time: nearest(o.major.sweepTime) as UTCTimestamp,
                        position: sell ? 'aboveBar' : 'belowBar',
                        shape: sell ? 'arrowDown' : 'arrowUp',
                        color: C.sweep,
                        text: 'LS',
                    });
            }

            // ---- POC: the most-traded price of the drop (the volume-profile idea, measured in time at price). Bold when it sits in the zone.
            if (o.poc) {
                segment(o.poc.price, o.poc.fromTime, endT, C.poc, null, C.poc, anchor - len * 6, {
                    width: o.poc.nearZone ? 2 : 1,
                    dashed: !o.poc.nearZone,
                });
                axisTag(o.poc.price, o.poc.label, C.poc, 2);
                if (main) levels.push(o.poc.price);
            }

            // ---- MSS: the swing low (SELL) / high (BUY) whose break is the confirmation
            if (o.mss)
                segment(
                    o.mss.price,
                    o.mss.fromTime,
                    o.mss.toTime ?? endT,
                    C.mss,
                    o.mss.label,
                    C.mss,
                    (o.mss.fromTime + (o.mss.toTime ?? anchor)) / 2,
                    { width: 2 }
                );

            // ---- internal liquidity: IL-1 is the nearest to the entry. Once broken the line stops there and turns grey.
            o.internals.forEach(il => {
                segment(
                    il.price,
                    il.fromTime,
                    il.toTime ?? endT,
                    il.broken ? C.broken : C.line,
                    il.broken ? `${il.label} broken` : il.label,
                    il.broken ? C.broken : C.lineText,
                    anchor - len * 10,
                    { dashed: il.broken }
                );
            });
        }

        // ---- the line the OTHER side must close beyond to take control (named on the line)
        if (main && o.control?.flip) {
            const f = o.control.flip;
            segment(f.price, f.time, endT, '#ffffff', null, '#ffffff', anchor - len * 4, { width: 2, dashed: true });
            axisTag(f.price, f.label.split(' · ')[0], '#ffffff', 2);
            levels.push(f.price);
        }

        // ---- the trade box and its price tags
        if (main) levels.push(o.zone.top, o.zone.bottom, o.target.price, o.bos.price);
        if (main && o.mss) levels.push(o.mss.price);
        if (main) o.internals.forEach(i => levels.push(i.price));
        if (o.plan) {
            const p = o.plan;
            const faint = p.planned || !main;
            zone(p.fromTime, endT, p.entry, p.takeProfit, faint ? C.rewardFaint : C.rewardFill);
            zone(p.fromTime, endT, p.entry, p.stopLoss, faint ? C.riskFaint : C.riskFill);
            const rr = Math.abs(p.takeProfit - p.entry) / (Math.abs(p.stopLoss - p.entry) || 1);
            if (main)
                axisLine(
                    p.entry,
                    faint ? `Entry ${o.side} (planned, on MSS break)` : `ENTRY ${o.side}`,
                    C.entry,
                    faint
                );
            if (main) axisLine(p.stopLoss, 'SL', C.sl);
            if (main) axisLine(p.takeProfit, `TP · RR 1:${rr.toFixed(1)}`, C.tp);
            if (main) levels.push(p.entry, p.stopLoss, p.takeProfit);
        }
        if (main && !o.plan && o.area) {
            // no entry yet: the zone is where the entry is expected. Faint box = expected reward above/below, expected risk beyond the zone.
            const q = o.area;
            zone(q.fromTime, endT, q.entry, q.takeProfit, C.rewardFaint);
            zone(q.fromTime, endT, q.entry, q.stopLoss, C.riskFaint);
            const rr = Math.abs(q.takeProfit - q.entry) / (Math.abs(q.stopLoss - q.entry) || 1);
            axisLine(q.entry, `${o.side} ENTRY AREA`, C.entry, true);
            axisLine(q.stopLoss, 'SL (idea fails)', C.sl, true);
            axisLine(q.takeProfit, `TP · RR 1:${rr.toFixed(1)}`, C.tp, true);
            levels.push(q.entry, q.stopLoss, q.takeProfit);
        }
        // the POC between the entry and the target: the first (partial) take profit
        if (main && o.partialTp != null) {
            axisLine(o.partialTp, 'TP1 · POC', C.poc, true, 3);
            levels.push(o.partialTp);
        }
        if (o.entryTime !== null) {
            markers.push({
                time: nearest(o.entryTime) as UTCTimestamp,
                position: sell ? 'aboveBar' : 'belowBar',
                shape: sell ? 'arrowDown' : 'arrowUp',
                color: C.entry,
                text: sell ? 'ES' : 'EB',
            });
        }
        if (o.exit) {
            markers.push({
                time: nearest(o.exit.time) as UTCTimestamp,
                position: o.exit.kind === 'target' ? (sell ? 'belowBar' : 'aboveBar') : sell ? 'aboveBar' : 'belowBar',
                shape: 'circle',
                color: o.exit.kind === 'target' ? C.tp : C.sl,
                text: o.exit.kind === 'target' ? 'TARGET ✓' : 'SL',
            });
        }
    };

    // past setups first (older underneath), the current one on top
    const from = view ? view.from : -Infinity;
    const to = view ? view.to : Infinity;
    history
        .filter(h => h.zone.startTime <= to && (h.endTime ?? Infinity) >= from)
        .slice(-MAX_HISTORY_DRAWN)
        .forEach(h => one(h, false));
    if (o) one(o, true);
    // who is in control: the signs read from the candles (confirmed, sweep, reaction, strong move, retest), and, when no setup exists, its flip line
    const ctl = o ? (o.control ?? null) : (controlFallback ?? null);
    if (ctl) {
        if (!o && ctl.flip) {
            segment(ctl.flip.price, ctl.flip.time, defaultEndT, '#ffffff', null, '#ffffff', lastT - len * 4, {
                width: 2,
                dashed: true,
            });
            axisTag(ctl.flip.price, ctl.flip.label.split(' · ')[0], '#ffffff', 2);
            levels.push(ctl.flip.price);
        }
        ctl.events.forEach(ev => {
            markers.push({
                time: nearest(ev.time) as UTCTimestamp,
                position: ev.position,
                shape: ev.position === 'belowBar' ? 'arrowUp' : 'arrowDown',
                color: ev.color,
                text: ev.text,
            });
        });
    }
    // the market's swings: HH / HL (rising) in green, LH / LL (falling) in red; the newest one also tells the sentiment
    if (o?.trend) {
        const tr = o.trend;
        tr.swings.forEach(sw => {
            const rising = sw.tag === 'HH' || sw.tag === 'HL';
            markers.push({
                time: nearest(sw.time) as UTCTimestamp,
                position: sw.high ? 'aboveBar' : 'belowBar',
                shape: 'circle',
                size: 0,
                color: rising ? '#4ade80' : '#f87171',
                text: sw.tag,
            });
        });
    }
    // the same mark twice in a row (two candles close together) is shown once
    const seen = new Map<string, number>();
    const single = markers
        .slice()
        .sort((a, b) => (a.time as number) - (b.time as number))
        .filter(m => {
            if (!m.text || !/^(ES|EB|TARGET ✓|SL)$/.test(m.text)) return true;
            const last = seen.get(m.text);
            seen.set(m.text, m.time as number);
            return last === undefined || (m.time as number) - last > len * 3;
        });
    markers.length = 0;
    markers.push(...single);
    markers.sort((a, b) => (a.time as number) - (b.time as number));

    // main-series markers (arrows, swing tags, entry / exit) join the list, with their candle's high / low to place them
    const byTime = new Map<number, Candle>();
    candles.forEach(c => byTime.set(c.time, c));
    markers.forEach(m => {
        const c = byTime.get(m.time as number);
        cands.push({
            series: null,
            marker: m,
            prio: prioOf(m.text ?? ''),
            time: m.time as number,
            price: null,
            hi: c?.high,
            lo: c?.low,
        });
    });
    startDecluttering(t, cands, axes);
    return { markers, levels };
}

// ---------------------------------------------------------------------------------------------------------------------
// Decluttering: when two names would be written over each other, the more important one stays and the other is hidden.
// It runs again whenever the chart is dragged or zoomed (the names that fit come back when you zoom in).
// ---------------------------------------------------------------------------------------------------------------------
let stopActive: (() => void) | null = null;

/** Stops the decluttering of the previous drawing (called before a redraw, and when the drawing is cleared). */
export function stopSmcDecluttering() {
    if (stopActive) stopActive();
    stopActive = null;
}

interface Box {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
}
const touches = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function startDecluttering(
    t: SmcDrawTarget,
    cands: {
        series: ISeriesApi<SeriesType> | null;
        marker: SeriesMarker<Time>;
        prio: number;
        time: number;
        price: number | null;
        hi?: number;
        lo?: number;
        shown?: boolean;
    }[],
    axes: { line: IPriceLine; price: number; prio: number; shown?: boolean }[]
) {
    stopSmcDecluttering();
    const { chart, series } = t;
    let lastMain = '\u0000';

    const run = () => {
        const ts = chart.timeScale();
        // ---- the names written on the chart
        const placed: Box[] = [];
        const order = [...cands].sort((a, b) => a.prio - b.prio || b.time - a.time);
        order.forEach(c => {
            const x = ts.timeToCoordinate(c.time as UTCTimestamp);
            let y: number | null = null;
            if (c.series) {
                y = c.price === null ? null : (c.series.priceToCoordinate(c.price) as number | null);
            } else if (c.marker.position === 'aboveBar' && c.hi !== undefined) {
                const base = series.priceToCoordinate(c.hi);
                y = base === null ? null : base - 24;
            } else if (c.lo !== undefined) {
                const base = series.priceToCoordinate(c.lo);
                y = base === null ? null : base + 24;
            }
            if (x === null || y === null) {
                c.shown = true; // cannot be measured (off screen): leave it as it is
                return;
            }
            const text = c.marker.text ?? '';
            const hw = Math.max(10, (text.length * 7.2 + 14) / 2);
            const hh = c.series ? 11 : 18;
            const box = { x0: x - hw - 6, x1: x + hw + 6, y0: y - hh, y1: y + hh };
            const clash = placed.some(p => touches(p, box));
            // entry / target names are never hidden; a stop-loss name only gives way to another name already written there
            c.shown = (c.prio === 1 && !/^SL/.test(c.marker.text ?? '')) || !clash;
            if (c.shown) placed.push(box);
        });
        cands.forEach(c => {
            if (c.series) c.series.setMarkers(c.shown ? [c.marker] : []);
        });
        const main = cands.filter(c => !c.series && c.shown).map(c => c.marker);
        main.sort((a, b) => (a.time as number) - (b.time as number));
        const key = main.map(m => `${m.time}|${m.text}`).join(',');
        if (key !== lastMain) {
            lastMain = key;
            series.setMarkers(main);
        }
        // ---- the name boxes on the price scale
        const taken: Box[] = [];
        [...axes]
            .sort((a, b) => a.prio - b.prio)
            .forEach(a => {
                const y = series.priceToCoordinate(a.price);
                const next = y === null ? true : a.prio === 1 || !taken.some(p => touches(p, { x0: 0, x1: 1, y0: y - 13.5, y1: y + 13.5 }));
                if (y !== null && next) taken.push({ x0: 0, x1: 1, y0: y - 13.5, y1: y + 13.5 });
                if (a.shown !== next) {
                    a.shown = next;
                    a.line.applyOptions({ axisLabelVisible: next });
                }
            });
    };

    const safe = () => {
        try {
            run();
        } catch (e) {
            stopSmcDecluttering(); // the chart was cleared or removed under it
        }
    };
    const ts = chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(safe);
    const timer = window.setInterval(safe, 400); // also catches dragging / zooming the price scale
    stopActive = () => {
        window.clearInterval(timer);
        try {
            ts.unsubscribeVisibleLogicalRangeChange(safe);
        } catch (e) {
            /* the chart is already gone */
        }
    };
    safe();
}
