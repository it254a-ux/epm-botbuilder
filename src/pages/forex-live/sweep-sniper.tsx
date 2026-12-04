import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDerivWS } from '@deriv/core';
import type { PickPrice } from '../forex-trader/chart-view';
import { useMeasureContext } from '../forex-trader/measure-context';
import {
    GUARD_COUNTS,
    armLevels,
    armTarget,
    createBell,
    targetReached,
    touched,
    tradeFor,
    type ArmedLevels,
    type SniperMode,
    type TargetMark,
} from './price-guard';
import type { GuardLevels } from './price-guard';
import { loadSniper, loadTargets, saveSniper, saveTargets } from './sniper-storage';
import { watchTicks } from './tick-feed';
import './sweep-sniper.scss';
import { BUY_COLOR, SELL_COLOR, type Side } from './trade-engine';

/** A plain price line for the chart (the same shape the chart takes for the open trades). */
export interface TargetLine {
    key: string;
    title: string;
    price: number;
    color: string;
}

/** One more hand-marked target (besides "My target"): its own price and side, fires once. */
interface ExtraTarget {
    id: number;
    text: string;
    side: Side;
    done: boolean;
}
const MAX_EXTRA_TARGETS = 8;

interface Props {
    symbol: string;
    currency: string;
    /** The multipliers Deriv allows for this market. */
    multipliers: number[];
    /** The "Sell SL (if High swept)" and "Buy SL (if Low swept)" prices from the chart's analysis. */
    levels: GuardLevels;
    /** Opens the trades (the Trade panel's own stake, multiplier and options are used). */
    onTrigger: (
        side: Side,
        settings: { count: number; stake: number | null; multiplier: number | null; takeProfit: number | null; stopLoss: number | null; trailStart: number | null; trailGap: number | null; partialAt: number | null; partialCount: number | null; ladder?: boolean }
    ) => void;
    /** Live line about the trades the sniper opened, e.g. "3 open · total +2.40 / target 5". */
    status?: string;
    disabled: boolean;
    /** Waits for a click on the chart and gives the price there (the "Mark" button of My target). Without it the price is typed. */
    pickPrice?: PickPrice;
    /** Tells the page the line to draw on the chart for My target (null when there is none). */
    onTargetLine?: (line: TargetLine | null) => void;
    /** Tells the page the lines to draw on the chart for the extra targets (an empty list when there are none). */
    onExtraLines?: (lines: TargetLine[]) => void;
    /** The entry price of the strategy being used on the chart (null when there is none): what the "Auto entry" switch follows. */
    autoEntry?: { side: Side; price: number; confirmed: boolean; zone?: number } | null;
}

const CLOSE_MS = 200;
/** A level this far (in percent of the price) or more away shows an empty meter; touching it shows a full one. */
const METER_RANGE_PCT = 0.5;

const Crosshair = () => (
    <svg viewBox='0 0 24 24' width='16' height='16' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' aria-hidden>
        <circle cx='12' cy='12' r='6.5' />
        <circle cx='12' cy='12' r='1.6' fill='currentColor' stroke='none' />
        <path d='M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4' />
    </svg>
);

/**
 * Sweep Sniper: an auto-entry bot, switched on by hand while you are on the site. It watches every price tick of the
 * market (a wick counts like a full candle). When price reaches the "Sell SL" line it opens SELL trades, and when it
 * reaches the "Buy SL" line it opens BUY trades, then a bell rings until you stop it. The trades it opens are watched
 * together: an optional total take profit / stop loss closes them all.
 *
 * My target: the person can also mark a price of their own (by clicking the chart or typing it) and choose BUY or SELL.
 * When the chart reaches that price, that trade opens, the same way and through the same Arm switch.
 */
const SweepSniper = ({ symbol, currency, multipliers, levels, onTrigger, status, disabled, pickPrice, onTargetLine, onExtraLines, autoEntry: strategyEntry }: Props) => {
    const { ws, isConnected } = useDerivWS();
    const [open, setOpen] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [on, setOn] = useState(false);
    const [armed, setArmed] = useState<ArmedLevels | null>(null);
    const [fired, setFired] = useState<Side[]>([]);
    const [ringing, setRinging] = useState(false);
    const [last, setLast] = useState<number | null>(null);
    const [dir, setDir] = useState<'up' | 'down' | null>(null);
    const [digits, setDigits] = useState<number | null>(null);
    // the settings from before the page was refreshed. The sniper itself always starts OFF: it only switches on when you press Arm.
    const saved = useRef(loadSniper());
    const [mode, setMode] = useState<SniperMode>(saved.current?.mode ?? 'reverse');
    const modeRef = useRef(mode);
    modeRef.current = mode;
    const [count, setCount] = useState(saved.current?.count ?? 1);
    const [stake, setStake] = useState(saved.current?.stake ?? '');
    const [mult, setMult] = useState(saved.current?.mult ?? '');
    const panel = useMeasureContext();
    const [tp, setTp] = useState(saved.current?.tp ?? '');
    const [sl, setSl] = useState(saved.current?.sl ?? '');
    const [tStart, setTStart] = useState(saved.current?.tStart ?? '');
    const [tGap, setTGap] = useState(saved.current?.tGap ?? '');
    const [pAt, setPAt] = useState(saved.current?.pAt ?? '');
    const [pCount, setPCount] = useState(saved.current?.pCount ?? '');
    const [lad, setLad] = useState(saved.current?.lad === '1');
    // My target: a price marked by hand, the side to trade when it is reached, and whether it already fired
    const [targetText, setTargetText] = useState('');
    const [targetSide, setTargetSide] = useState<Side>('BUY');
    const [targetDone, setTargetDone] = useState(false);
    const [picking, setPicking] = useState(false);
    // More targets: any number of extra marked prices, each with its own side, each fires once (read in the price feed through refs)
    // "Auto entry": the Sniper picks the strategy's entry price by itself and follows it as the analysis updates
    const [auto, setAuto] = useState<boolean>(() => {
        try {
            return localStorage.getItem('epm_sniper_auto_v1') === '1';
        } catch {
            return false;
        }
    });
    // where Auto entry buys / sells: at the edge of the zone (early, like entering inside the marked zone) or at the strategy's own entry
    const [autoAt, setAutoAt] = useState<'zone' | 'strategy'>(() => {
        try {
            return localStorage.getItem('epm_sniper_auto_at_v1') === 'strategy' ? 'strategy' : 'zone';
        } catch {
            return 'zone';
        }
    });
    useEffect(() => {
        try {
            localStorage.setItem('epm_sniper_auto_at_v1', autoAt);
        } catch {
            /* not critical */
        }
    }, [autoAt]);
    const autoEntry: Props['autoEntry'] =
        autoAt === 'zone' && strategyEntry && strategyEntry.zone !== undefined
            ? { side: strategyEntry.side, price: strategyEntry.zone, confirmed: false, zone: strategyEntry.zone }
            : strategyEntry;
    const autoRef = useRef(auto);
    autoRef.current = auto;
    const autoEntryRef = useRef<Props['autoEntry']>(null);
    autoEntryRef.current = autoEntry ?? null;
    const autoMark = useRef<{ mark: TargetMark; price: number } | null>(null);
    const autoDone = useRef(false);
    const [extras, setExtras] = useState<ExtraTarget[]>(() => loadTargets(symbol).map(t => ({ ...t, done: false })));
    const [autoFired, setAutoFired] = useState(false);
    const [pickingExtra, setPickingExtra] = useState<number | null>(null);
    const extrasRef = useRef<ExtraTarget[]>([]);
    extrasRef.current = extras;
    const extraMarks = useRef<Map<number, TargetMark>>(new Map());
    const extraDone = useRef<Set<number>>(new Set());
    const nextExtraId = useRef(extras.reduce((m, e) => Math.max(m, e.id), 0) + 1);
    const root = useRef<HTMLDivElement>(null);
    // the panel is never taller than the room under its button: it scrolls inside itself instead of running off the screen
    const [room, setRoom] = useState<number | null>(null);
    useLayoutEffect(() => {
        if (!open) return;
        const fit = () => {
            const r = root.current?.getBoundingClientRect();
            if (r) setRoom(Math.max(220, Math.floor(window.innerHeight - r.bottom - 22)));
        };
        fit();
        window.addEventListener('resize', fit);
        window.addEventListener('scroll', fit, true);
        return () => {
            window.removeEventListener('resize', fit);
            window.removeEventListener('scroll', fit, true);
        };
    }, [open]);
    const bell = useRef<ReturnType<typeof createBell> | null>(null);
    if (!bell.current) bell.current = createBell();
    const wake = useRef<WakeLockSentinel | null>(null);
    const levelsRef = useRef(levels);
    levelsRef.current = levels;
    const triggerRef = useRef(onTrigger);
    triggerRef.current = onTrigger;
    const onTargetLineRef = useRef(onTargetLine);
    onTargetLineRef.current = onTargetLine;
    const onExtraLinesRef = useRef(onExtraLines);
    onExtraLinesRef.current = onExtraLines;
    const price = useRef<number | null>(null);
    // the check runs straight inside the price feed's callback (through these refs), not after a screen redraw,
    // so a touch is acted on the instant the tick arrives
    const armedRef = useRef<ArmedLevels | null>(null);
    const firedRef = useRef<Set<Side>>(new Set());
    const onRef = useRef(false);
    const applyArmed = (a: ArmedLevels | null) => {
        armedRef.current = a;
        setArmed(a);
    };
    const num = (v: string) => (v.trim() && Number(v) > 0 ? Number(v) : null);
    const settingsRef = useRef({ count: 1, stake: null as number | null, multiplier: null as number | null, takeProfit: null as number | null, stopLoss: null as number | null, trailStart: null as number | null, trailGap: null as number | null, partialAt: null as number | null, partialCount: null as number | null, ladder: false });
    settingsRef.current = { count, stake: num(stake), multiplier: multipliers.includes(Number(mult)) ? Number(mult) : null, takeProfit: num(tp), stopLoss: num(sl), trailStart: num(tStart), trailGap: num(tGap), partialAt: num(pAt), partialCount: num(pCount), ladder: lad };

    // My target, read inside the price feed's callback through refs (same reason as above)
    const targetPrice = num(targetText);
    const targetRef = useRef<{ price: number | null; side: Side }>({ price: null, side: 'BUY' });
    targetRef.current = { price: targetPrice, side: targetSide };
    const targetMarkRef = useRef<TargetMark | null>(null);
    const targetDoneRef = useRef(false);
    const cancelPick = useRef<(() => void) | null>(null);

    // the live price of this market (one stream shared with the rest of the page)
    useEffect(() => {
        if (!ws || !isConnected) return;
        let off = false;
        price.current = null;
        const stop = watchTicks(ws, symbol, data => {
            const t = (data as { tick?: { quote?: number; bid?: number; pip_size?: number } }).tick;
            const p = Number(t?.quote ?? t?.bid);
            if (off || !Number.isFinite(p)) return;
            const before = price.current;
            price.current = p;
            if (onRef.current && armedRef.current) {
                const line = touched(armedRef.current, p, firedRef.current);
                if (line) {
                    firedRef.current.add(line);
                    setFired([...firedRef.current]);
                    triggerRef.current(tradeFor(line, modeRef.current), settingsRef.current);
                    bell.current!.start();
                    setRinging(true);
                }
            }
            // My target: armed from the side the price is on, then fires once when the price reaches it
            if (onRef.current && !targetDoneRef.current) {
                const tg = targetRef.current;
                if (!targetMarkRef.current) {
                    targetMarkRef.current = armTarget(tg.price, tg.side, p);
                } else if (targetReached(targetMarkRef.current, p)) {
                    const side = targetMarkRef.current.side;
                    targetDoneRef.current = true;
                    targetMarkRef.current = null;
                    setTargetDone(true);
                    triggerRef.current(side, settingsRef.current);
                    bell.current!.start();
                    setRinging(true);
                }
            }
            // More targets: each is armed from the side the price is on, then fires once when the price reaches it
            if (onRef.current) {
                for (const x of extrasRef.current) {
                    if (extraDone.current.has(x.id)) continue;
                    const m = extraMarks.current.get(x.id);
                    if (!m) {
                        const price = Number(x.text);
                        const armedMark = armTarget(Number.isFinite(price) && price > 0 ? price : null, x.side, p);
                        if (armedMark) extraMarks.current.set(x.id, armedMark);
                    } else if (targetReached(m, p)) {
                        extraDone.current.add(x.id);
                        extraMarks.current.delete(x.id);
                        setExtras(list => list.map(e => (e.id === x.id ? { ...e, done: true } : e)));
                        triggerRef.current(m.side, settingsRef.current);
                        bell.current!.start();
                        setRinging(true);
                    }
                }
            }
            // Auto entry: follows the strategy's entry price (armed from the side the price is on), fires once
            if (onRef.current && autoRef.current && !autoDone.current) {
                const ae = autoEntryRef.current;
                if (!ae) {
                    autoMark.current = null;
                } else if (!autoMark.current || autoMark.current.price !== ae.price || autoMark.current.mark.side !== ae.side) {
                    const m = armTarget(ae.price, ae.side, p);
                    autoMark.current = m ? { mark: m, price: ae.price } : null;
                } else if (targetReached(autoMark.current.mark, p)) {
                    const side = autoMark.current.mark.side;
                    autoDone.current = true;
                    autoMark.current = null;
                    setAutoFired(true);
                    triggerRef.current(side, settingsRef.current);
                    bell.current!.start();
                    setRinging(true);
                }
            }
            setLast(p);
            if (before !== null && p !== before) setDir(p > before ? 'up' : 'down');
            if (typeof t?.pip_size === 'number') setDigits(t.pip_size);
        });
        return () => {
            off = true;
            stop();
        };
    }, [ws, isConnected, symbol]);

    // the chart's lines move as the analysis updates: while armed, the sniper follows them, so it always watches
    // the price of the line you see (a side that already fired stays done)
    useEffect(() => {
        if (!on) return;
        applyArmed(armLevels(levels, price.current));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [levels.sell, levels.buy, on]);

    // the sniper belongs to one market: changing market disarms it (and a target price means nothing on another market)
    const firstSymbol = useRef(true);
    useEffect(() => {
        if (firstSymbol.current) {
            firstSymbol.current = false; // the first run is the page opening, not a market change
            return;
        }
        onRef.current = false;
        firedRef.current = new Set();
        targetMarkRef.current = null;
        targetDoneRef.current = false;
        autoMark.current = null;
        autoDone.current = false;
        setAutoFired(false);
        cancelPick.current?.();
        cancelPick.current = null;
        setPicking(false);
        setTargetText('');
        setTargetDone(false);
        extraMarks.current = new Map();
        extraDone.current = new Set();
        setExtras([]);
        setPickingExtra(null);
        setOn(false);
        applyArmed(null);
        setFired([]);
        setLast(null);
        setDir(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [symbol]);

    // the target is drawn on the chart as a line of its own (gone once it has fired)
    useEffect(() => {
        onTargetLineRef.current?.(
            targetPrice !== null && !targetDone
                ? {
                      key: 'sniper-target',
                      title: `TARGET ${targetSide}`,
                      price: targetPrice,
                      color: targetSide === 'BUY' ? BUY_COLOR : SELL_COLOR,
                  }
                : null
        );
    }, [targetPrice, targetSide, targetDone]);

    // the extra targets are drawn on the chart too, each as a line of its own (gone once it has fired)
    useEffect(() => {
        onExtraLinesRef.current?.(
            [
                ...extras
                    .filter(x => !x.done && Number(x.text) > 0)
                    .map((x, i) => ({
                        key: `sniper-extra-${x.id}`,
                        title: `TARGET ${x.side} #${i + 2}`,
                        price: Number(x.text),
                        color: x.side === 'BUY' ? BUY_COLOR : SELL_COLOR,
                    })),
                ...(auto && autoEntry && !autoFired
                    ? [{ key: 'sniper-auto', title: `AUTO ENTRY ${autoEntry.side}`, price: autoEntry.price, color: autoEntry.side === 'BUY' ? BUY_COLOR : SELL_COLOR }]
                    : []),
            ]
        );
    }, [extras, auto, autoEntry?.price, autoEntry?.side, autoFired]);

    // the strategy's entry is drawn on the chart while Auto entry is on (gone once it has fired)
    useEffect(() => {
        try {
            localStorage.setItem('epm_sniper_auto_v1', auto ? '1' : '0');
        } catch {
            /* not critical */
        }
    }, [auto]);

    // remember the extra targets for a refresh (the Sniper itself still starts off)
    useEffect(() => {
        saveTargets(symbol, extras);
    }, [symbol, extras]);

    // remember the settings for a refresh (never the armed state: the sniper stays off until you turn it on)
    useEffect(() => {
        saveSniper({
            symbol,
            count,
            stake,
            mult,
            tp,
            sl,
            tStart,
            tGap,
            pAt,
            pCount,
            lad: lad ? '1' : '',
            on: false,
            mode,
            fired: [...firedRef.current],
            savedAt: Date.now(),
        });
    }, [symbol, count, stake, mult, tp, sl, tStart, tGap, pAt, pCount, lad, on, mode, fired]);

    useEffect(
        () => () => {
            bell.current?.stop();
            void wake.current?.release?.();
            cancelPick.current?.();
            window.clearTimeout(closeTimer.current);
            onTargetLineRef.current?.(null);
            onExtraLinesRef.current?.([]);
        },
        []
    );

    const closeTimer = useRef(0);
    const close = () => {
        if (!open || leaving) return;
        setLeaving(true);
        closeTimer.current = window.setTimeout(() => {
            setOpen(false);
            setLeaving(false);
        }, CLOSE_MS);
    };
    const toggle = () => (open ? close() : setOpen(true));

    // Escape or a tap outside folds the panel away (the sniper stays armed)
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
        const onDown = (e: PointerEvent) => {
            if (root.current && !root.current.contains(e.target as Node)) close();
        };
        window.addEventListener('keydown', onKey);
        window.addEventListener('pointerdown', onDown);
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('pointerdown', onDown);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, leaving]);

    const arm = (restoredFired?: Side[]) => {
        bell.current!.unlock();
        firedRef.current = new Set(restoredFired ?? []);
        applyArmed(armLevels(levelsRef.current, price.current));
        setFired([...firedRef.current]);
        targetDoneRef.current = false;
        setTargetDone(false);
        targetMarkRef.current = armTarget(targetRef.current.price, targetRef.current.side, price.current);
        extraDone.current = new Set();
        extraMarks.current = new Map();
        autoMark.current = null;
        autoDone.current = false;
        setAutoFired(false);
        setExtras(list => list.map(e => ({ ...e, done: false })));
        for (const x of extrasRef.current) {
            const n = Number(x.text);
            const m = armTarget(Number.isFinite(n) && n > 0 ? n : null, x.side, price.current);
            if (m) extraMarks.current.set(x.id, m);
        }
        onRef.current = true;
        setOn(true);
        try {
            void navigator.wakeLock?.request('screen').then(l => (wake.current = l)).catch(() => {});
        } catch {
            /* the screen may sleep on this device */
        }
    };
    const disarm = () => {
        onRef.current = false;
        targetMarkRef.current = null;
        extraMarks.current = new Map();
        autoMark.current = null;
        setOn(false);
        applyArmed(null);
        void wake.current?.release?.();
        wake.current = null;
    };
    const silence = () => {
        bell.current!.stop();
        setRinging(false);
    };

    const fmt = (n: number | null) => (n === null ? '—' : digits !== null ? n.toFixed(digits) : String(Number(n.toPrecision(8))));

    // Mark on chart: the panel folds away so the whole chart can be clicked, then the clicked price comes back into the box
    const stopPick = () => {
        cancelPick.current?.();
        cancelPick.current = null;
        setPicking(false);
        setPickingExtra(null);
    };
    const startPickExtra = (id: number) => {
        if (!pickPrice || on) return;
        stopPick();
        setPickingExtra(id);
        cancelPick.current = pickPrice(p => {
            cancelPick.current = null;
            setPickingExtra(null);
            if (p !== null && Number.isFinite(p) && p > 0) {
                const text = digits !== null ? p.toFixed(digits) : String(Number(p.toPrecision(8)));
                setExtras(list => list.map(e => (e.id === id ? { ...e, text, done: false } : e)));
            }
            window.clearTimeout(closeTimer.current);
            setLeaving(false);
            setOpen(true);
        });
        close();
    };
    const startPick = () => {
        if (!pickPrice || on) return;
        stopPick();
        setPicking(true);
        cancelPick.current = pickPrice(p => {
            cancelPick.current = null;
            setPicking(false);
            if (p !== null && Number.isFinite(p) && p > 0) setTargetText(digits !== null ? p.toFixed(digits) : String(Number(p.toPrecision(8))));
            // bring the panel back (a click that came before it had finished folding away must not let it close afterwards)
            window.clearTimeout(closeTimer.current);
            setLeaving(false);
            setOpen(true);
        });
        close();
    };
    const shown = armed ?? levels;
    const have = levels.sell !== null || levels.buy !== null || targetPrice !== null || extras.some(x => num(x.text) !== null) || auto;

    // one small box per line: what it will trade, the line's price, and how close price is
    const card = (line: Side, delay: number) => {
        const side = tradeFor(line, mode);
        const level = line === 'SELL' ? shown.sell : shown.buy;
        const done = fired.includes(line);
        const from = line === 'SELL' ? armed?.sellFrom : armed?.buyFrom;
        const none = level === null;
        const away = level !== null && last !== null ? (Math.abs(level - last) / last) * 100 : null;
        const meter = done ? 1 : away === null ? 0 : Math.max(0.04, 1 - away / METER_RANGE_PCT);
        const near = !done && !none && away !== null && away < METER_RANGE_PCT * 0.2;
        const cls = `sn-lvl sn-lvl--${side === 'SELL' ? 'sell' : 'buy'}${done ? ' is-fired' : ''}${none ? ' is-off' : ''}${near && on ? ' is-near' : ''}${on && !none && !done ? ' is-live' : ''}`;
        const foot = done
            ? '✓ Fired'
            : none
              ? on
                  ? 'No line'
                  : 'Waiting…'
              : away !== null
                ? `${away.toFixed(2)}%${on && from ? (from === 'above' ? ' ↓' : ' ↑') : ''}`
                : '…';
        return (
            <div className={cls} style={{ ['--d' as string]: `${delay}s` }} title={`${side} when price touches the ${line === 'SELL' ? 'Sell' : 'Buy'} SL line`}>
                <div className='sn-lvl__row'>
                    <b>{side}</b>
                    <span className='sn-lvl__price'>{fmt(level)}</span>
                </div>
                <div className='sn-lvl__meter'>
                    <i style={{ transform: `scaleX(${meter})` }} />
                </div>
                <div className='sn-lvl__foot'>
                    <span>{line === 'SELL' ? 'Sell SL' : 'Buy SL'}</span>
                    <span>{foot}</span>
                </div>
            </div>
        );
    };

    // My target: the price you marked, the side to trade there, and how close price is
    const targetCard = (delay: number) => {
        const tone = targetSide === 'BUY' ? 'buy' : 'sell';
        const away = targetPrice !== null && last !== null ? (Math.abs(targetPrice - last) / last) * 100 : null;
        const meter = targetDone ? 1 : away === null ? 0 : Math.max(0.04, 1 - away / METER_RANGE_PCT);
        const near = !targetDone && away !== null && away < METER_RANGE_PCT * 0.2;
        const from = targetMarkRef.current?.from;
        const foot = targetDone
            ? `✓ ${targetSide} opened`
            : picking
              ? 'Click the chart…'
              : targetPrice === null
                ? 'Mark it on the chart, or type a price'
                : away !== null
                  ? `${away.toFixed(2)}% away${on && from ? (from === 'above' ? ' ↓' : ' ↑') : ''}`
                  : '…';
        return (
            <div
                className={`sn-target sn-target--${tone}${targetDone ? ' is-fired' : ''}${near && on ? ' is-near' : ''}${on && targetPrice !== null && !targetDone ? ' is-live' : ''}${picking ? ' is-picking' : ''}`}
                style={{ ['--d' as string]: `${delay}s` }}
            >
                <div className='sn-target__head'>
                    <span>My target</span>
                    <div className='sn-side' role='radiogroup' aria-label='Trade to open at the target'>
                        <button type='button' role='radio' aria-checked={targetSide === 'BUY'} className={targetSide === 'BUY' ? 'is-on is-buy' : ''} disabled={on} onClick={() => setTargetSide('BUY')}>
                            Buy
                        </button>
                        <button type='button' role='radio' aria-checked={targetSide === 'SELL'} className={targetSide === 'SELL' ? 'is-on is-sell' : ''} disabled={on} onClick={() => setTargetSide('SELL')}>
                            Sell
                        </button>
                    </div>
                </div>
                <div className='sn-target__row'>
                    <label className='sn-target__price'>
                        <em>@</em>
                        <input
                            type='number'
                            min='0'
                            step='any'
                            inputMode='decimal'
                            aria-label='Target price'
                            placeholder='Price to reach'
                            value={targetText}
                            disabled={on}
                            onChange={e => {
                                setTargetText(e.target.value);
                                setTargetDone(false);
                            }}
                        />
                    </label>
                    <button
                        type='button'
                        className={`sn-target__mark${picking ? ' is-on' : ''}`}
                        disabled={(on && !picking) || !pickPrice}
                        onClick={picking ? stopPick : startPick}
                        title='Click the chart where you want the price to reach'
                    >
                        <Crosshair />
                        <span>{picking ? 'Cancel' : 'Mark'}</span>
                    </button>
                </div>
                <div className='sn-lvl__meter'>
                    <i style={{ transform: `scaleX(${meter})` }} />
                </div>
                <div className='sn-lvl__foot'>
                    <span>{targetPrice !== null ? `${targetSide} at ${fmt(targetPrice)}` : 'No target yet'}</span>
                    <span>{foot}</span>
                </div>
            </div>
        );
    };

    // one more target: its side, its price (typed or marked on the chart), how close price is, and a button to remove it
    const extraCard = (x: ExtraTarget, i: number) => {
        const price = num(x.text);
        const tone = x.side === 'BUY' ? 'buy' : 'sell';
        const away = price !== null && last !== null ? (Math.abs(price - last) / last) * 100 : null;
        const meter = x.done ? 1 : away === null ? 0 : Math.max(0.04, 1 - away / METER_RANGE_PCT);
        const near = !x.done && away !== null && away < METER_RANGE_PCT * 0.2;
        const from = extraMarks.current.get(x.id)?.from;
        const isPicking = pickingExtra === x.id;
        const foot = x.done
            ? `✓ ${x.side} opened`
            : isPicking
              ? 'Click the chart…'
              : price === null
                ? 'Mark it on the chart, or type a price'
                : away !== null
                  ? `${away.toFixed(2)}% away${on && from ? (from === 'above' ? ' ↓' : ' ↑') : ''}`
                  : '…';
        const patch = (change: Partial<ExtraTarget>) => setExtras(list => list.map(e => (e.id === x.id ? { ...e, ...change } : e)));
        return (
            <div
                key={x.id}
                className={`sn-target sn-target--${tone}${x.done ? ' is-fired' : ''}${near && on ? ' is-near' : ''}${on && price !== null && !x.done ? ' is-live' : ''}${isPicking ? ' is-picking' : ''}`}
            >
                <div className='sn-target__head'>
                    <span>Target {i + 2}</span>
                    <div className='sn-side' role='radiogroup' aria-label={`Trade to open at target ${i + 2}`}>
                        <button type='button' role='radio' aria-checked={x.side === 'BUY'} className={x.side === 'BUY' ? 'is-on is-buy' : ''} disabled={on} onClick={() => patch({ side: 'BUY' })}>
                            Buy
                        </button>
                        <button type='button' role='radio' aria-checked={x.side === 'SELL'} className={x.side === 'SELL' ? 'is-on is-sell' : ''} disabled={on} onClick={() => patch({ side: 'SELL' })}>
                            Sell
                        </button>
                    </div>
                </div>
                <div className='sn-target__row'>
                    <label className='sn-target__price'>
                        <em>@</em>
                        <input
                            type='number'
                            min='0'
                            step='any'
                            inputMode='decimal'
                            aria-label={`Price of target ${i + 2}`}
                            placeholder='Price to reach'
                            value={x.text}
                            disabled={on}
                            onChange={e => patch({ text: e.target.value, done: false })}
                        />
                    </label>
                    <button
                        type='button'
                        className={`sn-target__mark${isPicking ? ' is-on' : ''}`}
                        disabled={(on && !isPicking) || !pickPrice}
                        onClick={isPicking ? stopPick : () => startPickExtra(x.id)}
                        title='Click the chart where you want the price to reach'
                    >
                        <Crosshair />
                        <span>{isPicking ? 'Cancel' : 'Mark'}</span>
                    </button>
                    <button
                        type='button'
                        className='sn-target__mark'
                        disabled={on}
                        onClick={() => {
                            if (isPicking) stopPick();
                            setExtras(list => list.filter(e => e.id !== x.id));
                        }}
                        title='Remove this target'
                        aria-label={`Remove target ${i + 2}`}
                    >
                        <span>×</span>
                    </button>
                </div>
                <div className='sn-lvl__meter'>
                    <i style={{ transform: `scaleX(${meter})` }} />
                </div>
                <div className='sn-lvl__foot'>
                    <span>{price !== null ? `${x.side} at ${fmt(price)}` : 'No target yet'}</span>
                    <span>{foot}</span>
                </div>
            </div>
        );
    };

    return (
        <div ref={root} className={`sniper${on ? ' is-armed' : ''}${ringing ? ' is-ringing' : ''}${open ? ' is-open' : ''}`}>
            <button
                type='button'
                className='sniper__trigger'
                onClick={toggle}
                aria-expanded={open}
                data-state={on ? 'armed' : 'off'}
                title={`Sniper: ${on ? 'armed' : 'off'}${on && status ? ` · ${status}` : ''}`}
            >
                <span className='sniper__led' />
                <span className='sniper__icon'>
                    <Crosshair />
                </span>
                <span className='sniper__name'>Sniper</span>
                <svg className='sniper__chev' viewBox='0 0 12 12' width='10' height='10' aria-hidden>
                    <path d='M2 4.2 6 8l4-3.8' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round' />
                </svg>
            </button>

            <button
                type='button'
                role='switch'
                aria-checked={on}
                className={`sniper__switch${on ? ' is-on' : ''}`}
                onClick={() => (on ? disarm() : arm())}
                title={on ? 'Sniper is ON: click to switch off' : 'Sniper is OFF: click to switch on'}
                aria-label='Sniper on or off'
            >
                <i />
            </button>

            {(picking || pickingExtra !== null) && !open && (
                <div className='sniper__pick' role='status'>
                    <Crosshair />
                    <span>Click the chart where the price should reach</span>
                    <button type='button' onClick={stopPick}>
                        Esc
                    </button>
                </div>
            )}

            {open && (
                <div className={`sniper__pop${leaving ? ' is-leaving' : ''}`} role='dialog' aria-label='Sniper' style={room ? { maxHeight: room } : undefined}>
                    <header className='sn-head'>
                        <span className='sn-head__icon'>
                            <Crosshair />
                        </span>
                        <div>
                            <h4>Sniper</h4>
                            <p>Auto-entry at a sweep line or your own target</p>
                        </div>
                        <button type='button' className='sn-head__x' onClick={close} aria-label='Close'>
                            ×
                        </button>
                    </header>

                    <div className={`sn-live${dir ? ` is-${dir}` : ''}${on ? ' is-on' : ''}`} aria-live='off'>
                        <span className='sn-live__dot' />
                        <span className='sn-live__sym'>{symbol.replace(/^frx/, '')}</span>
                        <b key={String(last)} className='sn-live__px'>
                            {fmt(last)}
                        </b>
                        <i className='sn-live__arrow' aria-hidden />
                    </div>

                    {ringing && (
                        <button type='button' className='sn-alert' onClick={silence}>
                            <span>🔔</span> Trades opened — tap to silence the bell
                        </button>
                    )}

                    <div className='sn-mode' role='radiogroup' aria-label='What to trade at a line'>
                        <button type='button' role='radio' aria-checked={mode === 'reverse'} className={mode === 'reverse' ? 'is-on' : ''} disabled={on} onClick={() => setMode('reverse')}>
                            Reversal
                        </button>
                        <button type='button' role='radio' aria-checked={mode === 'breakout'} className={mode === 'breakout' ? 'is-on' : ''} disabled={on} onClick={() => setMode('breakout')}>
                            Breakout
                        </button>
                    </div>
                    <p className='sn-mode__hint'>
                        {mode === 'reverse' ? 'Trades back from the line: SELL at the Sell SL, BUY at the Buy SL.' : 'Trades through the line: BUY when the Sell SL breaks, SELL when the Buy SL breaks.'}
                    </p>

                    <div className='sn-levels'>
                        {card('SELL', 0.06)}
                        {card('BUY', 0.12)}
                    </div>

                    {targetCard(0.15)}

                    {extras.map((x, i) => extraCard(x, i))}
                    <button
                        type='button'
                        className={`sn-auto${auto ? ' is-on' : ''}`}
                        disabled={on}
                        aria-pressed={auto}
                        onClick={() => setAuto(v => !v)}
                        title="The Sniper picks the strategy's entry price by itself and follows it as the analysis updates. It fires once."
                    >
                        <span className='sn-auto__dot' />
                        <span className='sn-auto__text'>
                            Auto entry
                            <small>
                                {autoFired
                                    ? 'done'
                                    : autoEntry
                                      ? `${autoEntry.side} at ${autoEntry.price}${autoAt === 'zone' ? ' (zone edge)' : autoEntry.confirmed ? '' : ' (entry area)'}`
                                      : 'no strategy entry yet'}
                            </small>
                        </span>
                    </button>
                    {auto && (
                        <div className='sn-auto-at' role='group' aria-label='Where Auto entry trades'>
                            <button type='button' disabled={on} className={autoAt === 'zone' ? 'is-on' : ''} onClick={() => setAutoAt('zone')} title='Trades as soon as price reaches the zone, before the confirmation (the early entry)'>
                                Zone entry
                            </button>
                            <button type='button' disabled={on} className={autoAt === 'strategy' ? 'is-on' : ''} onClick={() => setAutoAt('strategy')} title="Trades at the strategy's own entry price (after the confirmation, once it forms)">
                                Strategy entry
                            </button>
                        </div>
                    )}
                    <button
                        type='button'
                        className='sn-target__mark sn-add'
                        disabled={on || extras.length >= MAX_EXTRA_TARGETS}
                        onClick={() => setExtras(list => [...list, { id: nextExtraId.current++, text: '', side: 'BUY', done: false }])}
                        title='Add another price for the Sniper to trade at'
                    >
                        + Add another target
                    </button>

                    {status && (
                        <div className='sn-total' style={{ ['--d' as string]: '0.16s' }}>
                            <i /> {status}
                        </div>
                    )}

                    <div className='sn-set' style={{ ['--d' as string]: '0.18s' }}>
                        <div className='sn-set__row'>
                            <span>Trades per trigger</span>
                            <div className='sn-chips' role='radiogroup' aria-label='Trades per trigger'>
                                {GUARD_COUNTS.map(c => (
                                    <button key={c} type='button' role='radio' aria-checked={count === c} className={count === c ? 'is-on' : ''} disabled={on} onClick={() => setCount(c)}>
                                        {c}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <label className='sn-stake' title='The amount put into each trade. Leave it empty to use the stake of the Trade panel.'>
                            <span>Stake per trade</span>
                            <div>
                                <em>{currency || '$'}</em>
                                <input
                                    type='number'
                                    min='0'
                                    step='any'
                                    inputMode='decimal'
                                    placeholder={panel ? `${panel.stake} (Trade panel)` : 'Trade panel stake'}
                                    value={stake}
                                    disabled={on}
                                    onChange={e => setStake(e.target.value)}
                                />
                                {(num(stake) ?? panel?.stake) ? (
                                    <b>
                                        {count} × {num(stake) ?? panel?.stake} = {Math.round(count * (num(stake) ?? panel?.stake ?? 0) * 100) / 100}
                                    </b>
                                ) : null}
                            </div>
                        </label>
                        <label className='sn-stake sn-mult' title='The multiplier of each trade. Leave it on the Trade panel to use the panel multiplier.'>
                            <span>Multiplier</span>
                            <div>
                                <select value={multipliers.includes(Number(mult)) ? mult : ''} disabled={on} onChange={e => setMult(e.target.value)}>
                                    <option value=''>Trade panel</option>
                                    {multipliers.map(m => (
                                        <option key={m} value={String(m)}>
                                            x{m}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </label>
                        <div className='sn-set__pair'>
                            <label title='Optional: when all the trades together are at this profit, every one of them closes'>
                                <span>Total take profit</span>
                                <div>
                                    <em>{currency || '$'}</em>
                                    <input type='number' min='0' step='any' inputMode='decimal' placeholder='Off' value={tp} onChange={e => setTp(e.target.value)} />
                                </div>
                            </label>
                            <label title='Optional: when all the trades together are at this loss, every one of them closes'>
                                <span>Total stop loss</span>
                                <div>
                                    <em>{currency || '$'}</em>
                                    <input type='number' min='0' step='any' inputMode='decimal' placeholder='Off' value={sl} onChange={e => setSl(e.target.value)} />
                                </div>
                            </label>
                        </div>
                        <div className='sn-set__pair'>
                            <label title='Trailing stop: it starts once all the trades together are at this profit'>
                                <span>Trail start</span>
                                <div>
                                    <em>{currency || '$'}</em>
                                    <input type='number' min='0' step='any' inputMode='decimal' placeholder='Off' value={tStart} onChange={e => setTStart(e.target.value)} />
                                </div>
                            </label>
                            <label title='Trailing stop: when the total profit falls this far below its best, every trade closes'>
                                <span>Trail gap</span>
                                <div>
                                    <em>{currency || '$'}</em>
                                    <input type='number' min='0' step='any' inputMode='decimal' placeholder='Off' value={tGap} onChange={e => setTGap(e.target.value)} />
                                </div>
                            </label>
                        </div>
                        <div className='sn-set__pair'>
                            <label title='Partial close: when all the trades together reach this profit, some of them close and the rest keep running'>
                                <span>Close part at</span>
                                <div>
                                    <em>{currency || '$'}</em>
                                    <input type='number' min='0' step='any' inputMode='decimal' placeholder='Off' value={pAt} onChange={e => setPAt(e.target.value)} />
                                </div>
                            </label>
                            <label title='Partial close: how many of the trades to close (needs more than one trade per trigger)'>
                                <span>How many</span>
                                <div>
                                    <input type='number' min='1' step='1' inputMode='numeric' placeholder='Off' value={pCount} onChange={e => setPCount(e.target.value)} />
                                </div>
                            </label>
                        </div>
                        <label className='sn-ladder' title='Each trade can lose at most its stake. At +0.35x it locks +0.20x, at +0.50x +0.35x, at +0.70x +0.55x, at +1x +0.85x, and so on every +0.5x. It closes when the profit falls back to the lock.'>
                            <input type='checkbox' checked={lad} disabled={on} onChange={e => setLad(e.target.checked)} />
                            <span>Profit ladder: stop at the stake, locks profit as it climbs</span>
                        </label>
                    </div>

                    <button
                        type='button'
                        className={`sn-go${on ? ' is-on' : ''}`}
                        disabled={disabled || (!on && !have)}
                        onClick={on ? disarm : () => arm()}
                        style={{ ['--d' as string]: '0.24s' }}
                    >
                        <span className='sn-go__shine' />
                        {disabled && !on ? 'Sign in to arm' : on ? 'Disarm Sniper' : have ? `Arm Sniper · ${count} trade${count === 1 ? '' : 's'}` : 'Waiting for analysis levels…'}
                    </button>

                    <p className='sn-foot'>Uses the stake and multiplier set here, or in the Trade panel when left on it. Works only while this page stays open.</p>
                </div>
            )}
        </div>
    );
};

export default SweepSniper;
