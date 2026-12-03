import { useCallback, useEffect, useState } from 'react';

/**
 * What the person picked in the Forex Trader tool (market, mode, candle size, strategy). The Forex Trader page
 * and the Forex Live page both show the tool, and this keeps their picks the same: change one and the other follows.
 * The picks are also remembered in the browser, so they are still there after a reload.
 */
export type TPicks = {
    symbol: string;
    mode: 'h1' | 'mtf';
    tf: number;
    category: string;
    strategyId: number;
    /** Smart money strategy: which side to look for ('auto' = the best setup of either side). */
    direction: 'auto' | 'BUY' | 'SELL';
};

const STORAGE_KEY = 'epm-forex-picks';

const load = (): Partial<TPicks> => {
    try {
        return JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') || {};
    } catch {
        return {};
    }
};

/**
 * A signal link opens the site like  /?symbol=frxXAUUSD&side=SELL&strategy=34&mode=mtf#forex_live  and the market,
 * side and strategy are picked for the person. Only valid values are taken.
 */
export function picksFromUrl(search: string): Partial<TPicks> {
    const q = new URLSearchParams(search);
    const out: Partial<TPicks> = {};
    const symbol = q.get('symbol');
    if (symbol && /^[A-Za-z0-9_]{2,30}$/.test(symbol)) out.symbol = symbol;
    const side = q.get('side');
    if (side === 'BUY' || side === 'SELL') out.direction = side;
    const strategy = Number(q.get('strategy'));
    if (Number.isInteger(strategy) && strategy > 0) out.strategyId = strategy;
    const mode = q.get('mode');
    if (mode === 'h1' || mode === 'mtf') out.mode = mode;
    const tf = Number(q.get('tf'));
    if (Number.isInteger(tf) && tf >= 60) out.tf = tf;
    return out;
}

/** Applies the picks in the address (if any), remembers them, and takes them out of the address bar. */
function loadWithUrl(): Partial<TPicks> {
    const base = load();
    try {
        const fromUrl = picksFromUrl(window.location.search);
        if (!Object.keys(fromUrl).length) return base;
        const merged = { ...base, ...fromUrl };
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        const q = new URLSearchParams(window.location.search);
        ['symbol', 'side', 'strategy', 'mode', 'tf'].forEach(k => q.delete(k));
        const rest = q.toString();
        window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
        return merged;
    } catch {
        return base;
    }
}

let picks: Partial<TPicks> = loadWithUrl();
const listeners = new Set<() => void>();

/** Like useState, but when `shared` is true the value is the same on every page that shares it. */
export function useSharedPick<K extends keyof TPicks>(
    key: K,
    fallback: TPicks[K],
    shared: boolean
): [TPicks[K], (value: TPicks[K]) => void] {
    const [value, setValue] = useState<TPicks[K]>(() => ((shared ? picks[key] : undefined) ?? fallback) as TPicks[K]);

    useEffect(() => {
        if (!shared) return undefined;
        const onChange = () => {
            const v = picks[key];
            if (v !== undefined) setValue(v as TPicks[K]);
        };
        listeners.add(onChange);
        return () => {
            listeners.delete(onChange);
        };
    }, [key, shared]);

    const set = useCallback(
        (v: TPicks[K]) => {
            setValue(v);
            if (!shared) return;
            picks = { ...picks, [key]: v };
            try {
                window.localStorage.setItem(STORAGE_KEY, JSON.stringify(picks));
            } catch {
                /* private mode: the picks still follow between the pages, they are just not remembered */
            }
            listeners.forEach(l => l());
        },
        [key, shared]
    );

    return [value, set];
}
