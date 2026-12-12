/**
 * REAL traded volume for crypto (BTC, ETH), read from Binance's free public market data.
 * Deriv's own candles carry no volume, so this is joined to them by candle time. Binance also tells how much of each
 * candle was bought by market buyers ("taker buy"), so the real split between buyers and sellers is known.
 * Anything that is not on Binance (gold, forex, indices, synthetics) simply has no real volume and keeps the old method.
 */
import type { Candle } from './engine';

export interface RealVolume {
    /** Total traded (base currency), or the number of price updates for tick volume. */
    volume: number;
    /** Part of it bought by market buyers (the rest was sold by market sellers). Only crypto has it. */
    buyVolume?: number;
}

const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];

const INTERVALS: Record<number, string> = {
    60: '1m',
    180: '3m',
    300: '5m',
    900: '15m',
    1800: '30m',
    3600: '1h',
    7200: '2h',
    14400: '4h',
    28800: '8h',
    86400: '1d',
};

/** The Binance market for a Deriv symbol, or null when it is not crypto we can read. */
export function binanceSymbol(derivSymbol: string): string | null {
    const m = /^cry([A-Z]{2,6})USD$/.exec(derivSymbol);
    if (!m) return null;
    return ['BTC', 'ETH', 'LTC', 'BCH', 'XRP', 'SOL', 'DOGE', 'ADA', 'BNB', 'LINK', 'DOT', 'AVAX'].includes(m[1]) ? `${m[1]}USDT` : null;
}

export const binanceInterval = (tfSec: number): string | null => INTERVALS[tfSec] ?? null;

async function klines(symbol: string, interval: string, limit: number, endTime?: number): Promise<Array<RealVolume & { time: number }>> {
    let lastErr: unknown = null;
    for (const host of HOSTS) {
        try {
            const url = `${host}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}${endTime ? `&endTime=${endTime}` : ''}`;
            const res = await fetch(url);
            if (!res.ok) throw new Error(String(res.status));
            const rows = (await res.json()) as unknown[][];
            return rows.map(r => ({ time: Math.floor(Number(r[0]) / 1000), volume: Number(r[5]), buyVolume: Number(r[9]) }));
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Binance not reachable');
}

/** About `bars` candles of volume ending now (Binance gives 1000 per request). */
export async function loadVolumeHistory(symbol: string, tfSec: number, bars: number): Promise<Map<number, RealVolume>> {
    const interval = binanceInterval(tfSec);
    const out = new Map<number, RealVolume>();
    if (!interval) return out;
    let end: number | undefined;
    for (let got = 0; got < bars; got += 1000) {
        const rows = await klines(symbol, interval, 1000, end);
        if (!rows.length) break;
        rows.forEach(r => out.set(r.time, { volume: r.volume, buyVolume: r.buyVolume }));
        end = rows[0].time * 1000 - 1;
        if (rows.length < 1000) break;
    }
    return out;
}

/** The latest few candles (the newest one is still forming and keeps changing). */
export async function loadVolumeLatest(symbol: string, tfSec: number): Promise<Map<number, RealVolume>> {
    const interval = binanceInterval(tfSec);
    const out = new Map<number, RealVolume>();
    if (!interval) return out;
    (await klines(symbol, interval, 5)).forEach(r => out.set(r.time, { volume: r.volume, buyVolume: r.buyVolume }));
    return out;
}

/** The same candles with their real volume attached (candles without it are left as they are). */
export function withVolume(candles: Candle[], vols: Map<number, RealVolume> | null | undefined): Candle[] {
    if (!vols || !vols.size) return candles;
    return candles.map(c => {
        const v = vols.get(c.time);
        return v ? { ...c, volume: v.volume, ...(v.buyVolume !== undefined ? { buyVolume: v.buyVolume } : {}) } : c;
    });
}

/** True when most candles in the range carry volume, so the volume can be trusted for that stretch. */
export function hasVolume(c: Candle[], from: number, to: number): boolean {
    let have = 0;
    for (let k = from; k <= to; k++) if ((c[k]?.volume ?? 0) > 0) have++;
    return to >= from && have >= 0.8 * (to - from + 1);
}

// ---- TICK VOLUME (gold, forex, indices): no money volume exists for them, so the number of price updates in each candle stands in.

/** Only forex / gold (frx...) and indices (OTC_...): synthetic indices tick at a fixed pace, so counting their ticks says nothing. */
export const hasTickVolume = (derivSymbol: string): boolean => /^(frx|OTC_)/.test(derivSymbol);

interface TickSender {
    send: (payload: Record<string, unknown>) => Promise<unknown>;
}

/**
 * Counts Deriv price updates per candle over the last `pages` x 5000 updates (about 16 hours for gold with 6 pages).
 * The oldest candle in the window is incomplete, so it is dropped. Needs no volume feed: it uses the same Deriv connection.
 */
export async function loadTickVolume(ws: TickSender, symbol: string, tfSec: number, pages: number): Promise<Map<number, RealVolume>> {
    const counts = new Map<number, number>();
    let end: number | 'latest' = 'latest';
    let oldestBin = Infinity;
    for (let p = 0; p < pages; p++) {
        const res = (await ws.send({ ticks_history: symbol, style: 'ticks', count: 5000, end })) as { history?: { times?: number[] } };
        const times = res?.history?.times ?? [];
        if (!times.length) break;
        for (const t of times) {
            const bin = Math.floor(t / tfSec) * tfSec;
            counts.set(bin, (counts.get(bin) ?? 0) + 1);
        }
        oldestBin = Math.min(oldestBin, Math.floor(times[0] / tfSec) * tfSec);
        if (times.length < 5000) break;
        end = times[0] - 1;
    }
    const out = new Map<number, RealVolume>();
    counts.forEach((n, bin) => {
        if (bin !== oldestBin) out.set(bin, { volume: n });
    });
    return out;
}

// ---- FUTURES VOLUME (indices, gold, forex): the real traded volume of the matching CME futures, read from Yahoo's free chart data.
// Futures trade at (almost) the same prices as the cash market, so where most contracts changed hands is a good guide to the real POC.

const FUTURES: Record<string, string> = {
    OTC_NDX: 'NQ=F',
    OTC_SPC: 'ES=F',
    OTC_DJI: 'YM=F',
    frxXAUUSD: 'GC=F',
    frxXAGUSD: 'SI=F',
    frxEURUSD: '6E=F',
    frxGBPUSD: '6B=F',
    frxAUDUSD: '6A=F',
    frxNZDUSD: '6N=F',
    frxUSDJPY: '6J=F',
    frxUSDCHF: '6S=F',
    frxUSDCAD: '6C=F',
};
const YAHOO_INTERVALS: Record<number, string> = { 60: '1m', 300: '5m', 900: '15m', 1800: '30m', 3600: '60m' };

/** The CME futures ticker for a Deriv symbol, or null when there is none. */
export const futuresSymbol = (derivSymbol: string): string | null => FUTURES[derivSymbol] ?? null;

/** The last few days of futures volume, keyed by candle start time (seconds). Candles with no volume are left out. */
export async function loadFuturesVolume(derivSymbol: string, tfSec: number): Promise<Map<number, RealVolume>> {
    const out = new Map<number, RealVolume>();
    const ticker = futuresSymbol(derivSymbol);
    const interval = YAHOO_INTERVALS[tfSec];
    if (!ticker || !interval) return out;
    let lastErr: unknown = null;
    for (const host of ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com']) {
        try {
            const res = await fetch(`${host}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=5d`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (!res.ok) throw new Error(String(res.status));
            const j = (await res.json()) as { chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ volume?: Array<number | null> }> } }> } };
            const r = j.chart?.result?.[0];
            const ts = r?.timestamp ?? [];
            const vol = r?.indicators?.quote?.[0]?.volume ?? [];
            ts.forEach((t, i) => {
                const v = vol[i];
                if (typeof v === 'number' && v > 0) out.set(t, { volume: v });
            });
            return out;
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Yahoo not reachable');
}

/** Real volume for any Deriv symbol that has it (crypto from Binance, indices / gold / forex from CME futures), else an empty map. */
export async function loadRealVolume(derivSymbol: string, tfSec: number, bars: number): Promise<Map<number, RealVolume>> {
    const bin = binanceSymbol(derivSymbol);
    if (bin) return loadVolumeHistory(bin, tfSec, bars);
    return loadFuturesVolume(derivSymbol, tfSec);
}
