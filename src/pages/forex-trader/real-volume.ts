/**
 * REAL traded volume for crypto (BTC, ETH), read from Binance's free public market data.
 * Deriv's own candles carry no volume, so this is joined to them by candle time. Binance also tells how much of each
 * candle was bought by market buyers ("taker buy"), so the real split between buyers and sellers is known.
 * Anything that is not on Binance (gold, forex, indices, synthetics) simply has no real volume and keeps the old method.
 */
import type { Candle } from './engine';

export interface RealVolume {
    /** Total traded (base currency). */
    volume: number;
    /** Part of it bought by market buyers (the rest was sold by market sellers). */
    buyVolume: number;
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
        return v ? { ...c, volume: v.volume, buyVolume: v.buyVolume } : c;
    });
}

/** True when most candles in the range carry volume, so the volume can be trusted for that stretch. */
export function hasVolume(c: Candle[], from: number, to: number): boolean {
    let have = 0;
    for (let k = from; k <= to; k++) if ((c[k]?.volume ?? 0) > 0) have++;
    return to >= from && have >= 0.8 * (to - from + 1);
}
