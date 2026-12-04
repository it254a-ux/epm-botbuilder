import type { Side } from './trade-engine';

/** The two prices the Sweep Sniper watches: the "Sell SL" line (a SELL when price touches it) and the "Buy SL" line (a BUY). */
export interface GuardLevels {
    sell: number | null;
    buy: number | null;
}

/**
 * What the sniper does at a line. 'reverse': trade back from the line (a SELL at the Sell SL line, a BUY at the Buy SL line).
 * 'breakout': trade through the line (a BUY when price breaks the Sell SL line, a SELL when it breaks the Buy SL line).
 */
export type SniperMode = 'reverse' | 'breakout';

/** The side of the trade for a touched line. */
export const tradeFor = (line: Side, mode: SniperMode): Side => (mode === 'breakout' ? (line === 'SELL' ? 'BUY' : 'SELL') : line);

/** The levels being watched, with the side of each that the price was on when it was set. */
export interface ArmedLevels extends GuardLevels {
    sellFrom?: 'below' | 'above';
    buyFrom?: 'below' | 'above';
}

export const hasLevel = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/**
 * Sets the levels to watch. A level is "touched" when price reaches it from the side it is on now, whichever
 * direction that is: a line above the price is touched on the way up, a line below it on the way down. A price
 * exactly on a line is left out (nothing to wait for), so switching on can never open a trade straight away.
 */
export function armLevels(levels: GuardLevels, price: number | null): ArmedLevels {
    const one = (level: number | null, fallback: 'below' | 'above') => {
        if (!hasLevel(level)) return { level: null, from: undefined };
        if (price === null) return { level, from: fallback };
        if (level === price) return { level: null, from: undefined };
        return { level, from: price < level ? ('below' as const) : ('above' as const) };
    };
    const sell = one(levels.sell, 'below');
    const buy = one(levels.buy, 'above');
    return { sell: sell.level, buy: buy.level, sellFrom: sell.from, buyFrom: buy.from };
}

/**
 * Which side (if any) the price has just touched. A tick is every price move, so a thin wick counts exactly like
 * a full candle. Each side fires once (`done` holds the sides already used).
 */
export function touched(armed: ArmedLevels, price: number, done: ReadonlySet<Side>): Side | null {
    if (!Number.isFinite(price)) return null;
    const hit = (level: number | null, from: 'below' | 'above' | undefined) =>
        hasLevel(level) && from !== undefined && (from === 'below' ? price >= level : price <= level);
    if (!done.has('SELL') && hit(armed.sell, armed.sellFrom)) return 'SELL';
    if (!done.has('BUY') && hit(armed.buy, armed.buyFrom)) return 'BUY';
    return null;
}

/**
 * A price the person marked by hand (on the chart or by typing it), with the side to trade when the chart reaches it.
 * `from` is the side of the price the market was on when the target was armed.
 */
export interface TargetMark {
    price: number;
    side: Side;
    from: 'below' | 'above';
}

/**
 * Arms a hand-marked target. Like the sweep lines, it is touched from the side it is on now: a target above the price is
 * reached on the way up, one below it on the way down. Nothing is armed when there is no target, no live price yet, or the
 * price is exactly on the target (nothing to wait for), so arming can never open a trade straight away.
 */
export function armTarget(target: number | null | undefined, side: Side, price: number | null): TargetMark | null {
    if (!hasLevel(target) || price === null || !Number.isFinite(price) || price === target) return null;
    return { price: target, side, from: price < target ? 'below' : 'above' };
}

/** True when the price has just reached the armed target (a thin wick counts, like a full candle). */
export function targetReached(mark: TargetMark | null, price: number): boolean {
    if (!mark || !Number.isFinite(price)) return false;
    return mark.from === 'below' ? price >= mark.price : price <= mark.price;
}

/** A bell that rings again and again until stopped. Needs a tap on the page first (browsers insist), which the guard's own switch is. */
export function createBell() {
    let ctx: AudioContext | null = null;
    let timer = 0;
    const ring = () => {
        if (!ctx) return;
        const t = ctx.currentTime;
        [880, 1318].forEach((hz, i) => {
            const osc = ctx!.createOscillator();
            const gain = ctx!.createGain();
            osc.type = 'sine';
            osc.frequency.value = hz;
            gain.gain.setValueAtTime(0.0001, t + i * 0.18);
            gain.gain.exponentialRampToValueAtTime(0.5, t + i * 0.18 + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 1.1);
            osc.connect(gain).connect(ctx!.destination);
            osc.start(t + i * 0.18);
            osc.stop(t + i * 0.18 + 1.2);
        });
    };
    return {
        /** Call from a tap so the browser allows sound later. */
        unlock() {
            try {
                const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
                if (!ctx && AC) ctx = new AC();
                void ctx?.resume();
            } catch {
                /* no sound available */
            }
        },
        start() {
            this.unlock();
            window.clearInterval(timer);
            ring();
            timer = window.setInterval(ring, 1500);
            try {
                navigator.vibrate?.([300, 150, 300]);
            } catch {
                /* not on this device */
            }
        },
        stop() {
            window.clearInterval(timer);
            timer = 0;
        },
        get ringing() {
            return timer !== 0;
        },
    };
}

/** How many trades one touch of a line can open. */
export const GUARD_COUNTS = [1, 2, 3, 4, 5, 6, 7];

/** The trades one touch of a line opened, watched together. */
export interface GuardGroup {
    uid?: number;
    /** When the group was opened (so an old one is forgotten). */
    at?: number;
    /** False while the person has switched this group's watching off. */
    active?: boolean;
    side: Side;
    ids: number[];
    /** Close them all when their total profit reaches this (optional). */
    takeProfit: number | null;
    /** Close them all when their total loss reaches this (optional). */
    stopLoss: number | null;
    /** Trailing stop: once the total profit has reached trailStart, close all when it falls trailGap below its best (peak). */
    trailStart?: number | null;
    trailGap?: number | null;
    peak?: number | null;
    /** Partial close: when the total profit reaches partialAt, close partialCount of the trades; the rest keep running. */
    partialAt?: number | null;
    partialCount?: number | null;
    partialDone?: boolean;
    /** Profit ladder: each trade closes on its own when its profit falls back to its lock (see ladderPick). `room` is a multiple of the stake. */
    ladder?: { room: number } | null;
    ladderState?: Record<number, { peak: number; lock: number | null }>;
    done: boolean;
}

interface Row {
    id: number;
    profit: number | null;
    result: number | null;
    closed: boolean;
    stake?: number;
}

/** Total profit of the group: open trades at their live profit, closed ones at their final result. */
export function groupTotal(group: Pick<GuardGroup, 'ids'>, rows: Row[]): number {
    const byId = new Map(rows.map(r => [r.id, r]));
    const sum = group.ids.reduce((t, id) => {
        const r = byId.get(id);
        if (!r) return t;
        return t + (r.closed ? r.result ?? r.profit ?? 0 : r.profit ?? 0);
    }, 0);
    return Math.round(sum * 100) / 100;
}

/** 'tp' when the combined profit reached the target, 'sl' when the combined loss reached the limit. */
export function groupVerdict(group: GuardGroup, rows: Row[]): 'tp' | 'sl' | null {
    if (group.done || group.active === false || !group.ids.length) return null;
    const total = groupTotal(group, rows);
    if (hasLevel(group.takeProfit) && total >= group.takeProfit) return 'tp';
    if (hasLevel(group.stopLoss) && total <= -group.stopLoss) return 'sl';
    return null;
}

/**
 * Trailing stop on the group's total profit. Remembers the best total (peak) once it is at or above trailStart, and
 * returns true when the total has then fallen trailGap below that peak. Changes group.peak.
 */
export function trailHit(group: GuardGroup, rows: Row[]): boolean {
    if (group.done || group.active === false || !group.ids.length) return false;
    if (!hasLevel(group.trailStart) || !hasLevel(group.trailGap)) return false;
    const total = groupTotal(group, rows);
    if (total >= group.trailStart && (group.peak === null || group.peak === undefined || total > group.peak)) group.peak = total;
    return hasLevel(group.peak) && total <= group.peak - group.trailGap;
}

/**
 * Partial close: the ids of the open trades to close now (the ones doing best first), or [] when it is not time.
 * It only happens once, and it always leaves at least one trade running.
 */
export function partialPick(group: GuardGroup, rows: Row[]): number[] {
    if (group.done || group.active === false || group.partialDone) return [];
    if (!hasLevel(group.partialAt) || !hasLevel(group.partialCount)) return [];
    if (groupTotal(group, rows) < group.partialAt) return [];
    const open = rows.filter(r => group.ids.includes(r.id) && !r.closed);
    const k = Math.min(Math.floor(group.partialCount), open.length - 1);
    if (k < 1) return [];
    return [...open].sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0)).slice(0, k).map(r => r.id);
}

// ---- Profit ladder (the same rule the server's auto-trade uses: api/_lib/auto-trade.js) ----
export const LADDER_LEVELS = [0.35, 0.5, 0.7, 1.0];
/** The most a laddered trade can lose, as a multiple of its stake: 1 = the whole stake (no stop loss order, Deriv's own stop-out). */
export const LADDER_STOP = 1;
export const LADDER_ROOM = 0.15;

/** The highest ladder level this profit (a multiple of the stake) has reached, or null. Beyond +1.0x a level every +0.5x. */
export function levelReached(frac: number): number | null {
    let level: number | null = null;
    for (const l of LADDER_LEVELS) if (frac >= l - 1e-9) level = l;
    if (frac >= 1.5 - 1e-9) level = Math.floor(frac * 2 + 1e-9) / 2;
    return level;
}

/**
 * Looks at every open trade of a ladder group. A trade that has reached +0.35x locks (level - room); the lock only goes up;
 * when its profit falls back to the lock the trade's id is returned, to be closed at the market price.
 */
export function ladderPick(group: GuardGroup, rows: Row[]): number[] {
    if (group.done || group.active === false || !group.ladder) return [];
    const state = (group.ladderState = group.ladderState || {});
    const out: number[] = [];
    for (const r of rows) {
        if (!group.ids.includes(r.id) || r.closed || r.profit === null || !r.stake) continue;
        const st = state[r.id] || (state[r.id] = { peak: 0, lock: null });
        st.peak = Math.max(st.peak, r.profit);
        const level = levelReached(st.peak / r.stake);
        if (level !== null) {
            const lock = Math.round((level - group.ladder.room) * 10000) / 10000;
            if (st.lock === null || lock > st.lock) st.lock = lock;
        }
        if (st.lock !== null && r.profit / r.stake <= st.lock + 1e-9) out.push(r.id);
    }
    return out;
}
