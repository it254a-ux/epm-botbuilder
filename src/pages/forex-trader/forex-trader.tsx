import { binanceInterval, binanceSymbol, hasTickVolume, loadTickVolume, loadVolumeHistory, loadVolumeLatest, withVolume, type RealVolume } from './real-volume';
import { createPortal } from 'react-dom';
import { useSharedPick } from './shared-picks';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { useDerivWS } from '@deriv/core';
import MarketPicker from './market-picker';
import ChartView, { type ChartViewHandle, type PickPrice } from './chart-view';
import ChartStudies from './chart-studies';
import { loadStudies, type StudyState } from './indicators';
import { analyse, marketKind, MIN_RR, type Analysis, type Candle, type SweepStrategyId } from './engine';
import { STRATEGIES, STRATEGY_CATEGORIES } from './strategies';
import { analyseSmc, SMC_ID } from './smc';
import { analyseVolumeProfile, VP_ID } from './volume-profile';
import { analyseMtf, M15_SEC, M5_SEC, type MtfResult } from './mtf';
import MtfPanel from './mtf-panel';
import PdhPanel from './pdh-panel';
import { analysePreviousDay, type PdhResult } from './pdh';
import './forex-trader.scss';
import './forex-trader-premium.scss';

const loadImage = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });

/** The TradingView name of a Deriv market (forex, metals and the big cryptos); anything else opens TradingView's own default. */
const tvSymbol = (symbol: string): string => {
    if (/^frx[A-Z]{6}$/.test(symbol)) return `OANDA:${symbol.slice(3)}`;
    const cry = /^cry([A-Z]{3,5})USD$/.exec(symbol);
    if (cry) return `BITSTAMP:${cry[1]}USD`;
    return 'OANDA:XAUUSD';
};
const TV_INTERVAL: Record<number, string> = {
    60: '1',
    120: '2',
    180: '3',
    300: '5',
    600: '10',
    900: '15',
    1800: '30',
    3600: '60',
    7200: '120',
    14400: '240',
    28800: '480',
    86400: 'D',
};

interface SymbolInfo {
    underlying_symbol: string;
    underlying_symbol_name: string;
    market: string;
    market_display_name?: string;
    submarket_display_name?: string;
    pip_size: number;
    exchange_is_open: number;
    is_trading_suspended: number;
}

interface AiResult {
    status: 'waiting_for_market' | 'waiting_for_pov' | 'buy_ready' | 'sell_ready' | 'invalidated';
    confidence: number;
    reasoning: string;
    warnings: string[];
    model?: string;
}

interface Outcome {
    analysis: Analysis;
    ai: AiResult | null;
    aiError: string | null;
    /** The analysis state the AI answer belongs to; a different key means the AI answer is out of date. */
    aiKey: string | null;
    /** The state key of the analysis currently shown. */
    key: string;
    at: number;
}

// every candle size Deriv offers; the toolbar shows the QUICK ones and keeps the rest in a menu
const TIMEFRAMES = [
    { label: '1m', sec: 60, group: 'Minutes' },
    { label: '2m', sec: 120, group: 'Minutes' },
    { label: '3m', sec: 180, group: 'Minutes' },
    { label: '5m', sec: 300, group: 'Minutes' },
    { label: '10m', sec: 600, group: 'Minutes' },
    { label: '15m', sec: 900, group: 'Minutes' },
    { label: '30m', sec: 1800, group: 'Minutes' },
    { label: '1h', sec: 3600, group: 'Hours' },
    { label: '2h', sec: 7200, group: 'Hours' },
    { label: '4h', sec: 14400, group: 'Hours' },
    { label: '8h', sec: 28800, group: 'Hours' },
    { label: '1D', sec: 86400, group: 'Days' },
];
const QUICK_TF = [60, 300, 900, 3600];
const TF_GROUPS = ['Minutes', 'Hours', 'Days'];

const STATUS_TEXT: Record<AiResult['status'], string> = {
    waiting_for_market: 'Waiting for the market to be good',
    waiting_for_pov: 'Waiting for the point of view',
    buy_ready: 'BUY setup ready',
    sell_ready: 'SELL setup ready',
    invalidated: 'Setup invalidated',
};

/** The words shown on the pill/badge: the five agreed statuses, with exact wording for finished or stale setups. */
function statusLabel(status: AiResult['status'], a: Analysis): string {
    if (a.state === 'target_reached') return 'Target reached: setup finished';
    if (a.state === 'expired') return 'Setup expired';
    if (a.state === 'stale') return 'Waiting for fresh data';
    return STATUS_TEXT[status];
}

/** Status shown when the AI is unavailable: based on the code's own result. */
function codeStatus(a: Analysis): AiResult['status'] {
    switch (a.state) {
        case 'ready':
            return a.plan?.side === 'BUY' ? 'buy_ready' : 'sell_ready';
        case 'waiting_for_sweep':
        case 'sweep_in_progress':
        case 'waiting_bos':
            return 'waiting_for_pov';
        case 'invalidated':
        case 'target_reached':
        case 'expired':
            return 'invalidated';
        default:
            return 'waiting_for_market';
    }
}

interface CheckItem {
    label: string;
    state: 'yes' | 'no' | 'wait';
}

function checklist(a: Analysis, marketClosed: boolean): CheckItem[] {
    const items: CheckItem[] = [
        { label: 'Market is open', state: marketClosed ? 'no' : 'yes' },
        { label: 'Data is fresh (new candles are arriving)', state: a.state === 'stale' ? 'no' : 'yes' },
    ];
    if (a.smc) {
        // Smart Money: the checklist is its own steps, in the order the strategy teaches them
        a.stages.forEach(s => items.push({ label: s.label, state: s.state === 'done' ? 'yes' : 'wait' }));
        if (a.plan) {
            items.push({
                label: `Reward at least 1 : ${MIN_RR} (now 1 : ${a.plan.rr.toFixed(2)})`,
                state: a.plan.rr >= MIN_RR ? 'yes' : 'no',
            });
        }
        return items;
    }
    if (a.plan) {
        items.push({
            label: `Reward at least 1 : ${MIN_RR} (now 1 : ${a.plan.rr.toFixed(2)})`,
            state: a.plan.rr >= MIN_RR ? 'yes' : 'no',
        });
        items.push({
            label: 'Market is not choppy and the range is wide enough',
            state: a.state === 'poor_market' ? 'no' : 'yes',
        });
        items.push({
            label: 'Setup still valid (sweep point not broken, target not reached, not expired)',
            state: ['invalidated', 'target_reached', 'expired'].includes(a.state) ? 'no' : 'yes',
        });
    } else {
        items.push({
            label: 'Entry, stop loss and take profit (they appear after the sweep and the BOS)',
            state: 'wait',
        });
    }
    return items;
}

const fmtTime = (t: number) => {
    const d = new Date(t * 1000);
    return `${d.toUTCString().slice(5, 11)} ${d.toISOString().slice(11, 16)} GMT`;
};

/** A planned trade, reported to a page that draws it on its own chart (Forex Live). */
export interface ReportedPlan {
    side: 'BUY' | 'SELL';
    entry: number;
    stopLoss: number;
    takeProfit: number;
    /** Other price levels the analysis found (support, resistance, previous day high / low), for a parent chart to draw. */
    levels?: { label: string; price: number }[];
}

interface ForexTraderProps {
    variant?: 'page' | 'panel';
    panelWidth?: number;
    /** When given, this market is shown and follows the value (a parent page owns the market choice). */
    controlledSymbol?: string;
    /** Called when the person picks a market inside the tool. */
    onSymbolChange?: (symbol: string) => void;
    /** Called whenever the plan (entry, stop loss, take profit) changes; null when there is none. */
    onPlan?: (plan: ReportedPlan | null, symbol: string) => void;
    /** The prices of the "Sell SL (if High swept)" and "Buy SL (if Low swept)" lines, for a parent page's Price Guard. */
    /** A control a parent page wants beside the Trade setup button (for example the Sweep Sniper). */
    toolbarExtra?: ReactNode;
    onWatch?: (levels: { sell: number | null; buy: number | null }, symbol: string) => void;
    /** The entry price of the strategy being used (the entry area until the real entry forms), for a parent page's bot. Null when there is none. */
    onEntry?: (entry: { side: 'BUY' | 'SELL'; price: number; confirmed: boolean; zone?: number } | null, symbol: string) => void;
    /** Start in the M15 analysis + M5 entry mode instead of the H1 strategies. */
    initialMode?: 'h1' | 'mtf';
    /** Keep the tool's own chart out of sight (it still runs, so the analysis is identical). */
    hideChart?: boolean;
    /** Plain price lines a parent page wants drawn on the tool's chart (for example the open trades). */
    extraLines?: { key: string; title: string; price: number; color: string }[];
    /** Tells a parent page the readable name of every market (symbol code -> name). */
    onMarkets?: (names: Record<string, string>) => void;
    /** When given, the analysis / results card is shown inside this element (a parent page's side column) instead of beside the chart. */
    resultHost?: HTMLElement | null;
    /** Computer layout of Forex Live: the setup (status, details, stages, checklist) lives in a strip under the chart toolbar instead of the side column. */
    resultInHeader?: boolean;
    /** When given, choosing "M15 analysis + M5 entry" opens this (a charts pop-up) instead of switching the tool into that mode. */
    onOpenCompare?: () => void;
    /** A plain price chart: no analysis lines, labels or signal badges, and only a small candle-size picker (phones). */
    noAnalysis?: boolean;
    /** Filled with a function that waits for a click on the chart and gives its price (a parent page's own "mark a price" control). */
    pickRef?: MutableRefObject<PickPrice | null>;
}

/** Time left on the forming candle (candles start on exact multiples of their length), counting down every second. */
function CandleClock({ seconds }: { seconds: number }) {
    const calc = () => seconds - (Math.floor(Date.now() / 1000) % seconds);
    const [left, setLeft] = useState(calc);
    useEffect(() => {
        setLeft(calc());
        const id = window.setInterval(() => setLeft(calc()), 1000);
        return () => window.clearInterval(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [seconds]);
    const h = Math.floor(left / 3600);
    const m = Math.floor((left % 3600) / 60);
    const sec = left % 60;
    const two = (n: number) => String(n).padStart(2, '0');
    return (
        <span className='forex-trader__clock'>{h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`}</span>
    );
}

/** TradingView-style candle size choice: the usual sizes as buttons, every size in a menu. */
const TfBar = ({ tf, mode, onPick }: { tf: number; mode: 'h1' | 'mtf'; onPick: (sec: number) => void }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return undefined;
        const away = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
        document.addEventListener('mousedown', away);
        document.addEventListener('keydown', esc);
        return () => {
            document.removeEventListener('mousedown', away);
            document.removeEventListener('keydown', esc);
        };
    }, [open]);
    const shown = TIMEFRAMES.filter(t => QUICK_TF.includes(t.sec) || t.sec === tf);
    return (
        <div className='forex-trader__tfs' ref={ref} role='group' aria-label='Candle size'>
            {shown.map(t => (
                <button
                    key={t.sec}
                    type='button'
                    className={tf === t.sec && mode === 'h1' ? 'is-on' : ''}
                    onClick={() => onPick(t.sec)}
                >
                    {t.label}
                </button>
            ))}
            <button
                type='button'
                className={`forex-trader__tfs-more${open ? ' is-open' : ''}`}
                aria-label='More candle sizes'
                aria-expanded={open}
                onClick={() => setOpen(o => !o)}
            >
                <i aria-hidden='true' />
            </button>
            {open && (
                <div className='forex-trader__tfs-menu'>
                    {TF_GROUPS.map(g => (
                        <div key={g} className='forex-trader__tfs-group'>
                            <span>{g}</span>
                            {TIMEFRAMES.filter(t => t.group === g).map(t => (
                                <button
                                    key={t.sec}
                                    type='button'
                                    className={tf === t.sec && mode === 'h1' ? 'is-on' : ''}
                                    onClick={() => {
                                        onPick(t.sec);
                                        setOpen(false);
                                    }}
                                >
                                    {t.label}
                                </button>
                            ))}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

const ForexTrader = ({
    variant = 'page',
    panelWidth,
    controlledSymbol,
    onSymbolChange,
    onPlan,
    onWatch,
    onEntry,
    toolbarExtra,
    initialMode,
    hideChart,
    extraLines,
    onMarkets,
    resultHost,
    resultInHeader,
    onOpenCompare,
    noAnalysis,
    pickRef,
}: ForexTraderProps) => {
    // persistent: the price feed reconnects for good by itself, so the chart never goes dead until a page refresh
    const { ws, isConnected } = useDerivWS({ persistent: true });
    const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
    // the two full pages (Forex Trader and Forex Live) keep the same picks; the small side panel keeps its own
    const shared = variant === 'page';
    const [symbol, setSymbol] = useSharedPick('symbol', controlledSymbol ?? 'R_25', shared);
    const [tf, setTf] = useSharedPick('tf', 3600, shared);
    const [category, setCategory] = useSharedPick('category', STRATEGY_CATEGORIES[0], shared);
    const [pickedStrategyId, setStrategyId] = useSharedPick('strategyId', 34, shared);
    // an old saved pick (a strategy that is no longer in the list) falls back to Smart Money
    const strategyId = STRATEGIES.some(st => st.id === pickedStrategyId) ? pickedStrategyId : 34;
    const [direction, setDirection] = useSharedPick('direction', 'auto', shared);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [outcome, setOutcome] = useState<Outcome | null>(null);
    const [lastPrice, setLastPrice] = useState<number | null>(null);
    const lastMsgAt = useRef(Date.now());
    const [live, setLive] = useState(true);
    const [aiBusy, setAiBusy] = useState(false);
    const [openCat, setOpenCat] = useState<string | null>(null);
    // 'h1' = the existing strategies exactly as before; 'mtf' = M15 direction + M5 entry (additional mode)
    const [rawMode, setMode] = useSharedPick('mode', initialMode ?? 'h1', shared);
    // with a charts pop-up on hand, the M15 + M5 mode lives in the pop-up and never switches this tool
    const mode: 'h1' | 'mtf' = rawMode === 'mtf' && onOpenCompare ? 'h1' : rawMode;
    const [mtf, setMtf] = useState<MtfResult | null>(null);
    // Previous Day High / Low rejection (inside the M15 + M5 mode)
    const [pdh, setPdh] = useState<PdhResult | null>(null);
    const pdhKey = useRef('');
    const [m15Ready, setM15Ready] = useState(false);
    const [m15Error, setM15Error] = useState<string | null>(null);
    const m15Ref = useRef<Candle[]>([]);
    const m15StreamRef = useRef('');

    const chartRef = useRef<ChartViewHandle>(null);
    if (pickRef) {
        pickRef.current = onPick => {
            if (chartRef.current) return chartRef.current.pickPrice(onPick);
            onPick(null);
            return () => undefined;
        };
    }
    // chart style + indicators: the toolbar row above the chart drives them (the chart saves them in the browser)
    const [studies, setStudies] = useState<StudyState>(loadStudies);
    const [snapped, setSnapped] = useState(false);
    // the toolbar row adapts to the width it is given (a zoomed-in browser or a narrow chart column): smaller steps drop labels, then less-used buttons
    const barRef = useRef<HTMLDivElement>(null);
    const [barSize, setBarSize] = useState<'xl' | 'l' | 'm' | 's'>('xl');
    // 'deriv' = our live Deriv chart (default, the bot works on it); 'all' = TradingView's chart with every market
    const [view, setView] = useState<'deriv' | 'all'>('deriv');
    // earlier candles for the chart, asked for when it is dragged back to its oldest one (only the chart gets them: the analysis keeps its own recent candles)
    const olderCtx = useRef({ symbol, sec: 0 });
    olderCtx.current = { symbol, sec: mode === 'mtf' ? M5_SEC : tf };
    const loadOlder = useCallback(
        async (before: number): Promise<Candle[]> => {
            if (!ws) return [];
            const { symbol: sym, sec } = olderCtx.current;
            const d = await ws.send<{
                candles?: Array<{ epoch: number; open: number; high: number; low: number; close: number }>;
            }>({
                ticks_history: sym,
                style: 'candles',
                granularity: sec,
                end: before - 1,
                count: 1000,
                adjust_start_time: 1,
            });
            return (d.candles ?? []).map(c => ({
                time: c.epoch,
                open: Number(c.open),
                high: Number(c.high),
                low: Number(c.low),
                close: Number(c.close),
            }));
        },
        [ws]
    );
    const candlesRef = useRef<Candle[]>([]);
    const streamRef = useRef('');
    const wrapRef = useRef<HTMLDivElement>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const [fitHeight, setFitHeight] = useState<number | null>(null);
    // on Forex Live the trade setup floats over the chart; this opens and closes it
    const [setupOpen, setSetupOpen] = useState(!resultHost);
    const [drawHost, setDrawHost] = useState<HTMLElement | null>(null);
    // the control beside the Trade setup button copies its exact top and height, so the two sit on one line
    const controlsRef = useRef<HTMLDivElement>(null);
    const [extraBox, setExtraBox] = useState<{ top: number; height: number } | null>(null);
    const collapsedHeight = useRef(0);
    useLayoutEffect(() => {
        const el = controlsRef.current;
        if (!el || !toolbarExtra) return;
        const measure = () => {
            if (!el.offsetHeight || getComputedStyle(el).position !== 'absolute') return setExtraBox(null);
            if (el.classList.contains('is-collapsed')) collapsedHeight.current = el.offsetHeight;
            const height = collapsedHeight.current || el.offsetHeight;
            setExtraBox(b => (b && b.top === el.offsetTop && b.height === height ? b : { top: el.offsetTop, height }));
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [setupOpen, !!toolbarExtra]);
    // Forex Live (phone and laptop): the chart gets the room, so the setup starts minimised (one tap opens it)
    const hostedHere = !!resultHost;
    useEffect(() => {
        if (hostedHere) setSetupOpen(false);
    }, [hostedHere]);

    // ---- keep the page exactly as tall as the visible area (same approach as the Analysis Tool)
    useEffect(() => {
        const measure = () => {
            const el = rootRef.current;
            if (variant === 'panel' || !el || window.innerWidth > 900) return setFitHeight(null);
            const vh = window.visualViewport?.height ?? window.innerHeight;
            setFitHeight(Math.max(320, Math.floor(vh - el.getBoundingClientRect().top)));
        };
        measure();
        const t = window.setTimeout(measure, 300);
        window.addEventListener('resize', measure);
        window.addEventListener('orientationchange', measure);
        window.visualViewport?.addEventListener('resize', measure);
        return () => {
            window.clearTimeout(t);
            window.removeEventListener('resize', measure);
            window.removeEventListener('orientationchange', measure);
            window.visualViewport?.removeEventListener('resize', measure);
        };
    }, [variant]);

    // ---- a parent page can own the market choice
    useEffect(() => {
        if (controlledSymbol && controlledSymbol !== symbol) setSymbol(controlledSymbol);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [controlledSymbol]);

    // ---- tell a parent page about the current plan (so it can draw it on its chart)
    const onPlanRef = useRef(onPlan);
    onPlanRef.current = onPlan;
    useEffect(() => {
        if (!onPlanRef.current) return;
        const p = mode === 'mtf' ? mtf?.plan : outcome?.analysis.plan;
        const usable = p && Number.isFinite(p.entry) && Number.isFinite(p.stopLoss) && Number.isFinite(p.takeProfit);
        const lv = mode === 'mtf' ? mtf?.levels : null;
        const levels = lv
            ? (
                  [
                      ['Resistance', lv.resistance],
                      ['Support', lv.support],
                      ['Prev day high', lv.prevDayHigh],
                      ['Prev day low', lv.prevDayLow],
                  ] as [string, number | null][]
              )
                  .filter(([, v]) => v !== null && Number.isFinite(v))
                  .map(([label, price]) => ({ label, price: price as number }))
            : [];
        onPlanRef.current(
            usable ? { side: p.side, entry: p.entry, stopLoss: p.stopLoss, takeProfit: p.takeProfit, levels } : null,
            symbol
        );
    }, [mode, mtf, outcome, symbol]);

    // ---- the Sell SL / Buy SL lines, for a parent page's Price Guard
    const onWatchRef = useRef(onWatch);
    onWatchRef.current = onWatch;
    // While the analysis is only watching, it draws both "if swept" stops. Once it has a plan it
    // draws one SL, which is used for its own side (a sell plan's SL is above, a buy plan's below).
    const watched = mode === 'mtf' ? null : (outcome?.analysis.watch ?? null);
    const planned = mode === 'mtf' ? null : (outcome?.analysis.plan ?? null);
    const watchSell = watched?.sell.stopLoss ?? (planned?.side === 'SELL' ? planned.stopLoss : null);
    const watchBuy = watched?.buy.stopLoss ?? (planned?.side === 'BUY' ? planned.stopLoss : null);
    useEffect(() => {
        const ok = (n: number | null) => (n !== null && Number.isFinite(n) ? n : null);
        onWatchRef.current?.({ sell: ok(watchSell), buy: ok(watchBuy) }, symbol);
    }, [watchSell, watchBuy, symbol]);

    // ---- the strategy's entry (for the bot's "Auto entry"): the real entry once it formed, else the entry area
    const onEntryRef = useRef(onEntry);
    onEntryRef.current = onEntry;
    const entryAnalysis = mode === 'mtf' ? null : (outcome?.analysis ?? null);
    const entryPick = (() => {
        const sm = entryAnalysis?.smc;
        if (sm) {
            const p = sm.plan && !sm.plan.planned ? sm.plan : null;
            // the edge of the zone price meets first (the top of a demand zone, the bottom of a supply zone): the early entry
            const zone = sm.side === 'BUY' ? sm.zone.top : sm.zone.bottom;
            if (p) return { side: sm.side, price: p.entry, confirmed: true, zone };
            const q = sm.area ?? (sm.plan ? sm.plan : null);
            return q ? { side: sm.side, price: q.entry, confirmed: false, zone } : { side: sm.side, price: zone, confirmed: false, zone };
        }
        const pl = entryAnalysis?.plan;
        return pl ? { side: pl.side, price: pl.entry, confirmed: !pl.planned } : null;
    })();
    const entryKey = entryPick ? `${entryPick.side}|${entryPick.price}|${entryPick.confirmed}|${'zone' in entryPick ? entryPick.zone : ''}` : '';
    useEffect(() => {
        const ok = entryPick && Number.isFinite(entryPick.price) && entryPick.price > 0 ? entryPick : null;
        onEntryRef.current?.(ok, symbol);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entryKey, symbol]);

    // ---- lines from a parent page (open trades) go on this chart too
    const onMarketsRef = useRef(onMarkets);
    onMarketsRef.current = onMarkets;
    const extraKey = (extraLines ?? []).map(l => `${l.key}:${l.price}:${l.title}:${l.color}`).join('|');
    useEffect(() => {
        chartRef.current?.drawLines(extraLines ?? []);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [extraKey, loading]);

    // ---- markets list
    useEffect(() => {
        if (!ws || !isConnected) return;
        let off = false;
        ws.send<{ active_symbols?: SymbolInfo[] }>({ active_symbols: 'full' })
            .then(res => {
                if (off) return;
                const list = (res.active_symbols ?? []).filter(s => s.underlying_symbol);
                setSymbols(list);
                if (onMarketsRef.current) {
                    const names: Record<string, string> = {};
                    list.forEach(a => {
                        if (a.underlying_symbol && a.underlying_symbol_name)
                            names[a.underlying_symbol] = a.underlying_symbol_name;
                    });
                    onMarketsRef.current(names);
                }
            })
            .catch(() => {});
        return () => {
            off = true;
        };
    }, [ws, isConnected]);

    const info = symbols.find(s => s.underlying_symbol === symbol);
    const marketPip = info ? Math.max(0, Math.round(-Math.log10(info.pip_size || 0.01))) : 2;
    // show only the decimals the prices really have (ETH/USD 2415.405, not 2415.40500)
    const [dataDp, setDataDp] = useState<number | null>(null);
    const pipSize = dataDp === null ? marketPip : Math.min(marketPip, dataDp);
    const kind = marketKind(info?.market);
    const closed = !!info && (info.exchange_is_open === 0 || info.is_trading_suspended === 1);

    // ---- candles (history + live)
    useEffect(() => {
        if (!ws || !isConnected || !symbol) return;
        let off = false;
        let unsub: (() => void) | null = null;
        // M15 + M5 mode draws the M5 chart (the entry timeframe) with about 2 days of history
        const effTf = mode === 'mtf' ? M5_SEC : tf;
        // The same market and candle size starting again (the connection dropped and came back) is not a new
        // chart: keep what is on screen (drawings, analysis, zoom) and only fill in what was missed.
        const streamKey = `${symbol}|${effTf}|${mode}`;
        const sameStream = streamRef.current === streamKey && candlesRef.current.length > 0;
        streamRef.current = streamKey;
        setLoadError(null);
        if (!sameStream) {
            setLoading(true);
            setOutcome(null);
            setMtf(null);
            setPdh(null);
            pdhKey.current = '';
            chartRef.current?.drawAnalysis(null, []);
            candlesRef.current = [];
        }
        const count = Math.min(
            5000,
            Math.max(mode === 'mtf' ? 0 : 300, Math.ceil(((mode === 'mtf' ? 2 : 15) * 86400) / effTf))
        );

        ws.subscribe(
            { ticks_history: symbol, style: 'candles', granularity: effTf, end: 'latest', count, adjust_start_time: 1 },
            data => {
                if (off) return;
                const d = data as {
                    error?: { message?: string };
                    candles?: Array<{ epoch: number; open: number; high: number; low: number; close: number }>;
                    ohlc?: {
                        open_time: number;
                        open: string | number;
                        high: string | number;
                        low: string | number;
                        close: string | number;
                    };
                };
                if (d.error) {
                    setLoadError(d.error.message ?? 'Could not load candles');
                    setLoading(false);
                    return;
                }
                if (d.candles) {
                    const list: Candle[] = d.candles.map(c => ({
                        time: c.epoch,
                        open: Number(c.open),
                        high: Number(c.high),
                        low: Number(c.low),
                        close: Number(c.close),
                    }));
                    if (sameStream && candlesRef.current.length) {
                        // after a reconnect: merge, so no candle is missed and nothing drawn is lost
                        const byTime = new Map<number, Candle>();
                        candlesRef.current.forEach(c => byTime.set(c.time, c));
                        list.forEach(c => byTime.set(c.time, c));
                        candlesRef.current = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
                        chartRef.current?.mergeCandles(list);
                    } else {
                        candlesRef.current = list;
                        chartRef.current?.setCandles(list);
                        drawKey.current = '';
                    }
                    setDataDp(
                        Math.max(
                            2,
                            ...candlesRef.current
                                .slice(-50)
                                .map(c => Math.min(6, (String(c.close).split('.')[1] ?? '').length))
                        )
                    );
                    setLastPrice(
                        candlesRef.current.length ? candlesRef.current[candlesRef.current.length - 1].close : null
                    );
                    setLoading(false);
                } else if (d.ohlc) {
                    const c: Candle = {
                        time: Number(d.ohlc.open_time),
                        open: Number(d.ohlc.open),
                        high: Number(d.ohlc.high),
                        low: Number(d.ohlc.low),
                        close: Number(d.ohlc.close),
                    };
                    const arr = candlesRef.current;
                    const last = arr[arr.length - 1];
                    if (last && last.time === c.time) arr[arr.length - 1] = c;
                    else if (!last || c.time > last.time) arr.push(c);
                    chartRef.current?.updateCandle(c);
                    setLastPrice(c.close);
                    lastMsgAt.current = Date.now();
                    liveTick.current();
                }
            }
        )
            .then(sub => {
                if (off) sub.unsubscribe();
                else unsub = sub.unsubscribe;
            })
            .catch(err => {
                if (!off) {
                    setLoadError(err instanceof Error ? err.message : 'Connection error');
                    setLoading(false);
                }
            });

        return () => {
            off = true;
            if (unsub) unsub();
        };
    }, [ws, isConnected, symbol, tf, mode]);

    // ---- M15 candles (only in the M15 + M5 mode): the direction timeframe, with its own live feed
    useEffect(() => {
        if (mode !== 'mtf' || !ws || !isConnected || !symbol) return;
        let off = false;
        let unsub: (() => void) | null = null;
        // the connection dropped and came back for the same market: keep the M15 candles, only fill in what was missed
        const m15Key = `${symbol}|m15`;
        const sameM15 = m15StreamRef.current === m15Key && m15Ref.current.length > 0;
        m15StreamRef.current = m15Key;
        if (!sameM15) {
            m15Ref.current = [];
            setM15Ready(false);
        }
        setM15Error(null);
        ws.subscribe(
            {
                ticks_history: symbol,
                style: 'candles',
                granularity: M15_SEC,
                end: 'latest',
                count: 400,
                adjust_start_time: 1,
            },
            data => {
                if (off) return;
                const d = data as {
                    error?: { message?: string };
                    candles?: Array<{ epoch: number; open: number; high: number; low: number; close: number }>;
                    ohlc?: {
                        open_time: number;
                        open: string | number;
                        high: string | number;
                        low: string | number;
                        close: string | number;
                    };
                };
                if (d.error) {
                    setM15Error(d.error.message ?? 'Could not load M15 candles');
                    return;
                }
                if (d.candles) {
                    const fresh = d.candles.map(c => ({
                        time: c.epoch,
                        open: Number(c.open),
                        high: Number(c.high),
                        low: Number(c.low),
                        close: Number(c.close),
                    }));
                    if (sameM15) {
                        const byTime = new Map<number, Candle>();
                        m15Ref.current.forEach(c => byTime.set(c.time, c));
                        fresh.forEach(c => byTime.set(c.time, c));
                        m15Ref.current = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
                    } else {
                        m15Ref.current = fresh;
                    }
                    setM15Ready(true);
                    liveTick.current();
                } else if (d.ohlc) {
                    const c: Candle = {
                        time: Number(d.ohlc.open_time),
                        open: Number(d.ohlc.open),
                        high: Number(d.ohlc.high),
                        low: Number(d.ohlc.low),
                        close: Number(d.ohlc.close),
                    };
                    const arr = m15Ref.current;
                    const last = arr[arr.length - 1];
                    if (last && last.time === c.time) arr[arr.length - 1] = c;
                    else if (!last || c.time > last.time) arr.push(c);
                }
            }
        )
            .then(sub => {
                if (off) sub.unsubscribe();
                else unsub = sub.unsubscribe;
            })
            .catch(err => {
                if (!off) setM15Error(err instanceof Error ? err.message : 'Connection error');
            });
        return () => {
            off = true;
            if (unsub) unsub();
        };
    }, [ws, isConnected, symbol, mode]);

    const strategy = STRATEGIES.find(s => s.id === strategyId);
    const canAnalyse = !!strategy?.ready && !loading && !loadError && !closed && !aiBusy && isConnected;

    // ---- live analysis -------------------------------------------------------
    // The latest values, readable from the candle stream callback below without
    // re-subscribing every time something changes.
    const ctx = useRef({ strategy, tf, kind, info, symbol, live, closed, mode, direction });
    ctx.current = { strategy, tf, kind, info, symbol, live, closed, mode, direction };
    const outcomeRef = useRef<Outcome | null>(null);
    outcomeRef.current = outcome;
    const drawKey = useRef('');
    const aiRun = useRef<{ lastCall: number; timer: number | null; lastKey: string }>({
        lastCall: 0,
        timer: null,
        lastKey: '',
    });
    const liveTick = useRef<() => void>(() => {});

    // real traded volume for crypto (Binance), joined to the candles by time; empty for every other market
    const volRef = useRef<Map<number, RealVolume>>(new Map());
    useEffect(() => {
        volRef.current = new Map();
        const sym = binanceSymbol(symbol ?? '');
        const effTf = mode === 'mtf' ? M5_SEC : tf;
        let off = false;
        // gold / forex / indices: no money volume exists, so the number of price updates in each candle stands in for it
        if (!sym && symbol && ws && isConnected && hasTickVolume(symbol)) {
            const load = (pages: number, redraw: boolean) =>
                loadTickVolume(ws as never, symbol, effTf, pages)
                    .then(m => {
                        if (off || !m.size) return;
                        m.forEach((v, t) => volRef.current.set(t, v));
                        if (redraw) {
                            drawKey.current = '';
                            liveTick.current();
                        }
                    })
                    .catch(() => undefined);
            void load(6, true);
            const tid = window.setInterval(() => void load(1, false), 30000);
            return () => {
                off = true;
                window.clearInterval(tid);
            };
        }
        if (!sym || !binanceInterval(effTf)) return;
        const refresh = (fresh: Map<number, RealVolume>, redraw: boolean) => {
            if (off || !fresh.size) return;
            fresh.forEach((v, t) => volRef.current.set(t, v));
            if (redraw) {
                drawKey.current = '';
                liveTick.current();
            }
        };
        loadVolumeHistory(sym, effTf, 3000)
            .then(m => refresh(m, true))
            .catch(() => undefined);
        const id = window.setInterval(() => {
            loadVolumeLatest(sym, effTf)
                .then(m => refresh(m, false))
                .catch(() => undefined);
        }, 20000);
        return () => {
            off = true;
            window.clearInterval(id);
        };
    }, [symbol, tf, mode, ws, isConnected]);

    const compute = () => {
        const c = ctx.current;
        if (!c.strategy?.ready) return null;
        const now = Math.floor(Date.now() / 1000);
        const all = candlesRef.current;
        const closedCandles = withVolume(
            all.filter(x => x.time + c.tf <= now),
            volRef.current
        );
        const forming = all.find(x => x.time + c.tf > now) ?? null;
        const analysis =
            c.strategy.id === SMC_ID
                ? analyseSmc(closedCandles, c.kind, forming, now, c.direction === 'auto' ? null : c.direction)
                : c.strategy.id === VP_ID
                  ? analyseVolumeProfile(closedCandles, c.kind, forming, now)
                  : analyse(c.strategy.id as SweepStrategyId, closedCandles, c.kind, forming, now);
        const lastClosed = closedCandles.length ? closedCandles[closedCandles.length - 1].time : 0;
        // changes when the situation really changes: new closed candle, new state, new sweep
        const key = `${c.symbol}|${c.tf}|${c.strategy.id}|${c.direction}|${analysis.state}|${analysis.sweep?.confirmTime ?? ''}|${lastClosed}`;
        return { analysis, closedCandles, key };
    };

    const drawIfChanged = (analysis: Analysis, closedCandles: Candle[]) => {
        const n = (v: number | undefined) => (v === undefined ? '' : v.toFixed(8));
        const sig = [
            analysis.state,
            n(analysis.range?.high),
            n(analysis.range?.low),
            analysis.sweep?.confirmTime,
            n(analysis.sweep?.extreme),
            n(analysis.plan?.stopLoss),
            n(analysis.watch?.sell.stopLoss),
            n(analysis.watch?.buy.stopLoss),
            analysis.smc?.key,
            closedCandles.length,
        ].join('|');
        if (sig !== drawKey.current) {
            drawKey.current = sig;
            if (!noAnalysis) chartRef.current?.drawAnalysis(analysis, closedCandles);
        }
    };

    const runAi = async () => {
        const r = compute();
        if (!r) return;
        const { analysis, closedCandles, key } = r;
        aiRun.current.lastKey = key;
        aiRun.current.lastCall = Date.now();
        setAiBusy(true);
        try {
            drawIfChanged(analysis, closedCandles);
            await new Promise(res => requestAnimationFrame(() => res(null)));
            const image = chartRef.current?.screenshot() ?? null;
            const c = ctx.current;
            let ai: AiResult | null = null;
            let aiError: string | null = null;
            try {
                const resp = await fetch('/api/forex-analyse', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        image,
                        // the last 100 closed candles as [time, open, high, low, close]
                        candles: closedCandles.slice(-100).map(k => [k.time, k.open, k.high, k.low, k.close]),
                        meta: {
                            market: c.info?.underlying_symbol_name ?? c.symbol,
                            symbol: c.symbol,
                            timeframe: TIMEFRAMES.find(t => t.sec === c.tf)?.label,
                            marketType: c.kind,
                            utcNow: new Date().toISOString(),
                        },
                        analysis: {
                            strategy: analysis.strategyName,
                            state: analysis.state,
                            status: analysis.statusText,
                            range: analysis.range,
                            sweep: analysis.sweep,
                            plan: analysis.plan,
                            lastPrice: analysis.lastPrice,
                            atr: analysis.atr,
                            warnings: analysis.warnings,
                            plannedTrades: analysis.watch,
                            bos: analysis.bos,
                            fairValueGap: analysis.fvg,
                            entryTime: analysis.entryTime,
                            stages: analysis.stages,
                            session: analysis.sessionNow,
                        },
                    }),
                });
                const json = await resp.json().catch(() => ({}));
                if (resp.ok) ai = json as AiResult;
                else aiError = `${json?.error ?? 'AI review unavailable.'} (code ${json?.code ?? resp.status})`;
            } catch {
                aiError = 'AI review unavailable (no connection to the server).';
            }
            setOutcome(o => (o ? { ...o, ai, aiError, aiKey: key } : o));
        } finally {
            setAiBusy(false);
        }
    };

    const scheduleAi = (force: boolean) => {
        const st = aiRun.current;
        const wait = Math.max(0, (force ? 3000 : 15000) - (Date.now() - st.lastCall));
        if (st.timer) window.clearTimeout(st.timer);
        st.timer = window.setTimeout(() => {
            st.timer = null;
            runAi();
        }, wait);
    };

    /** Recalculate everything from the live candles; ask the AI again only when the situation changed. */
    const refresh = (force: boolean) => {
        const r = compute();
        if (!r) return;
        const { analysis, closedCandles, key } = r;
        drawIfChanged(analysis, closedCandles);
        setOutcome(o => ({
            analysis,
            ai: o?.ai ?? null,
            aiError: o?.aiError ?? null,
            aiKey: o?.aiKey ?? null,
            key,
            at: Date.now(),
        }));
        if (force || key !== aiRun.current.lastKey) {
            aiRun.current.lastKey = key;
            scheduleAi(force);
        }
    };

    // Previous Day High / Low picture on the chart (levels, named arrows, trade plan); cleared by the chart whenever its candles reload
    useEffect(() => {
        if (noAnalysis || mode !== 'mtf' || loading) return;
        chartRef.current?.drawPdh(pdh);
    }, [pdh, mode, loading, noAnalysis]);

    // every price update from the feed (at most once a second)
    const lastTickAt = useRef(0);
    const tickTimer = useRef<number | null>(null);
    const mtfCompute = () => {
        if (ctx.current.mode !== 'mtf') return;
        const nowSec = Math.floor(Date.now() / 1000);
        setMtf(analyseMtf(m15Ref.current, candlesRef.current, nowSec));
        // only update (and redraw the chart) when something about the Previous Day setup really changed
        const r = analysePreviousDay(m15Ref.current, candlesRef.current, nowSec);
        const key = [
            r.stage,
            r.side,
            r.levelPrice,
            r.footprint.count,
            r.sweep?.time,
            r.sweep?.price,
            r.rejection?.time,
            r.plan?.entry,
            r.plan?.stopLoss,
            r.signalTime,
            r.dataProblem,
        ].join('|');
        if (key !== pdhKey.current) {
            pdhKey.current = key;
            setPdh(r);
        }
    };
    liveTick.current = () => {
        const c = ctx.current;
        if (c.mode === 'mtf') {
            // M15 + M5 mode: recalculate from the real closed candles, at most once a second
            if (!c.live || c.closed) return;
            const wait = 1000 - (Date.now() - lastTickAt.current);
            if (wait <= 0) {
                lastTickAt.current = Date.now();
                mtfCompute();
            } else if (!tickTimer.current) {
                tickTimer.current = window.setTimeout(() => {
                    tickTimer.current = null;
                    lastTickAt.current = Date.now();
                    mtfCompute();
                }, wait);
            }
            return;
        }
        if (!c.live || !c.strategy?.ready || c.closed) return;
        const wait = 1000 - (Date.now() - lastTickAt.current);
        if (wait <= 0) {
            lastTickAt.current = Date.now();
            refresh(false);
        } else if (!tickTimer.current) {
            tickTimer.current = window.setTimeout(() => {
                tickTimer.current = null;
                lastTickAt.current = Date.now();
                refresh(false);
            }, wait);
        }
    };

    // First analysis happens by itself as soon as candles are loaded, and again when the
    // person changes market, timeframe or strategy; no button press needed.
    useEffect(() => {
        if (mode !== 'h1') return;
        if (loading || loadError || closed || !strategy?.ready || !isConnected) return;
        aiRun.current.lastKey = '';
        drawKey.current = '';
        refresh(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, loadError, closed, strategyId, kind, symbol, tf, mode, direction]);

    // M15 + M5 mode: first calculation as soon as both timeframes are loaded
    useEffect(() => {
        if (mode !== 'mtf' || loading || loadError || closed || !m15Ready || !isConnected) return;
        mtfCompute();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, loading, loadError, closed, m15Ready, symbol]);

    useEffect(
        () => () => {
            if (aiRun.current.timer) window.clearTimeout(aiRun.current.timer);
            if (tickTimer.current) window.clearTimeout(tickTimer.current);
        },
        []
    );

    const runAnalysis = useCallback(() => {
        refresh(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const aiCurrent = !!outcome?.ai && outcome.aiKey === outcome.key;
    // The code's rules decide whether a trade is ready. The AI may only make the call more careful, never less.
    const codeSt: AiResult['status'] | null = outcome ? codeStatus(outcome.analysis) : null;
    const isReady = (st: AiResult['status'] | null) => st === 'buy_ready' || st === 'sell_ready';
    const aiSt = aiCurrent ? outcome!.ai!.status : null;
    const status: AiResult['status'] | null = !outcome ? null : aiSt && isReady(codeSt) ? aiSt : codeSt;
    const conflict =
        outcome && codeSt && aiSt && aiSt !== codeSt
            ? isReady(codeSt)
                ? ('careful' as const)
                : isReady(aiSt)
                  ? ('eager' as const)
                  : ('wait' as const)
            : null;
    const plan = outcome?.analysis.plan;
    const fmt = (n: number) => n.toFixed(pipSize);
    const tone =
        status === 'buy_ready' ? 'buy' : status === 'sell_ready' ? 'sell' : status === 'invalidated' ? 'bad' : 'wait';

    // the results card can live in a parent page's side column; it then has to carry the tool's own class so its styles still apply
    const headerMode = !!resultInHeader && !!resultHost && !noAnalysis && variant !== 'panel';
    const renderResult = (node: JSX.Element) =>
        headerMode ? null : resultHost ? createPortal(node, resultHost) : node;

    // the Trade setup button and its panel; on Forex Live it sits in the toolbar row above the chart
    const inBar = hostedHere && !noAnalysis && variant !== 'panel';
    const controlsBlock = (
        <div ref={controlsRef} className={`forex-trader__controls${setupOpen ? '' : ' is-collapsed'}`}>
            <button
                type='button'
                className='forex-trader__head'
                aria-expanded={setupOpen}
                onClick={() => setSetupOpen(o => !o)}
                title={setupOpen ? 'Minimise the trade setup' : 'Open the trade setup'}
            >
                <b>Trade setup</b>
                <small>
                    {info?.underlying_symbol_name ?? symbol} · {TIMEFRAMES.find(t => t.sec === tf)?.label}
                    {mode === 'h1' && STRATEGIES.find(st => st.id === strategyId)
                        ? ` · ${STRATEGIES.find(st => st.id === strategyId)?.name}`
                        : ''}
                </small>
                <i aria-hidden='true' />
            </button>
            <div className='forex-trader__body' aria-hidden={!setupOpen}>
                <div className='forex-trader__body-in'>
                    <div className='forex-trader__row'>
                        <MarketPicker
                            symbols={symbols}
                            value={symbol}
                            onChange={s => {
                                setSymbol(s);
                                onSymbolChange?.(s);
                            }}
                        />
                        <label className='forex-trader__tf'>
                            <span>Timeframe</span>
                            <select
                                value={tf}
                                onChange={e => {
                                    setTf(Number(e.target.value));
                                    if (mode !== 'h1') setMode('h1');
                                }}
                            >
                                {TIMEFRAMES.map(t => (
                                    <option key={t.sec} value={t.sec}>
                                        {t.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>

                    {mode === 'h1' && strategyId === SMC_ID && (
                        <div className='forex-trader__dir' role='group' aria-label='Direction'>
                            <span>Direction</span>
                            <div className={`forex-trader__dir-seg is-${direction.toLowerCase()}`}>
                                <i aria-hidden='true' />
                                {(['auto', 'BUY', 'SELL'] as const).map(d => (
                                    <button key={d} type='button' className={direction === d ? 'is-on' : ''} onClick={() => setDirection(d)}>
                                        {d === 'auto' ? 'Auto' : d === 'BUY' ? 'Buy' : 'Sell'}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className='forex-trader__cats' role='group' aria-label='Strategy categories'>
                        {STRATEGY_CATEGORIES.map(c => {
                            const open = openCat === c;
                            const chosen =
                                mode === 'h1' && category === c
                                    ? STRATEGIES.find(st => st.id === strategyId)?.name
                                    : undefined;
                            return (
                                <div
                                    key={c}
                                    className={`forex-trader__acc${open ? ' is-open' : ''}${chosen ? ' is-chosen' : ''}`}
                                >
                                    <button
                                        type='button'
                                        className='forex-trader__cat'
                                        aria-expanded={open}
                                        onClick={() => setOpenCat(o => (o === c ? null : c))}
                                    >
                                        <b>{c}</b>
                                        {chosen && <small>{chosen}</small>}
                                        <i aria-hidden='true' />
                                    </button>
                                    <div className='forex-trader__drop' aria-hidden={!open}>
                                        <ul className='forex-trader__strats'>
                                            {STRATEGIES.filter(st => st.category === c).map(st => (
                                                <li key={st.id}>
                                                    <button
                                                        type='button'
                                                        tabIndex={open ? 0 : -1}
                                                        disabled={!st.ready}
                                                        className={mode === 'h1' && strategyId === st.id ? 'is-on' : ''}
                                                        onClick={() => {
                                                            setCategory(c);
                                                            setStrategyId(st.id);
                                                            if (mode !== 'h1') setMode('h1');
                                                            // done choosing: fold the list, and tuck the floating setup card away
                                                            setOpenCat(null);
                                                            if (resultHost) setSetupOpen(false);
                                                        }}
                                                    >
                                                        <span>{st.name}</span>
                                                        {!st.ready && <em>soon</em>}
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <button
                        type='button'
                        className='forex-trader__analyse-btn'
                        disabled={!canAnalyse}
                        onClick={runAnalysis}
                    >
                        {aiBusy ? 'Reviewing…' : 'Re-analyse'}
                    </button>
                </div>
            </div>
        </div>
    );

    // the candle timer: on Forex Live it sits at the right end of the toolbar row, elsewhere over the chart's top-right corner
    const liveButton = (
        <button
            type='button'
            className={`forex-trader__live${!isConnected ? ' is-wait' : live ? ' is-on' : ' is-paused'}`}
            onClick={() => setLive(l => !l)}
            aria-label={
                !isConnected ? 'Reconnecting' : live ? 'Prices updating. Click to pause.' : 'Paused. Click to resume.'
            }
            title={
                !isConnected
                    ? 'Reconnecting to the price feed…'
                    : live
                      ? 'Prices are updating. Click to pause.'
                      : 'Paused. Click to resume.'
            }
        >
            <CandleClock seconds={mode === 'mtf' ? 300 : tf} />
        </button>
    );

    useEffect(() => {
        const el = barRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver(() => {
            const w = el.clientWidth;
            setBarSize(w >= 1030 ? 'xl' : w >= 890 ? 'l' : w >= 730 ? 'm' : 's');
        });
        ro.observe(el);
        return () => ro.disconnect();
    });

    /** Camera button: saves a picture of the chart as it looks now (candles, indicators and the drawn lines). */
    const takePicture = async () => {
        const url = chartRef.current?.screenshot({ full: true });
        if (!url) return;
        let out = url;
        try {
            // the lines you draw sit in a layer above the chart: paint it onto the picture too
            const svg = wrapRef.current?.querySelector<SVGSVGElement>('svg.fx-svg');
            if (svg) {
                const base = await loadImage(url);
                const box = svg.getBoundingClientRect();
                const scale = base.width / Math.max(box.width, 1);
                const clone = svg.cloneNode(true) as SVGSVGElement;
                const keep = [
                    'fill',
                    'stroke',
                    'stroke-width',
                    'stroke-dasharray',
                    'opacity',
                    'fill-opacity',
                    'stroke-opacity',
                    'font-size',
                    'font-family',
                    'font-weight',
                    'text-anchor',
                ];
                const src = [svg, ...Array.from(svg.querySelectorAll('*'))];
                const dst = [clone, ...Array.from(clone.querySelectorAll('*'))];
                src.forEach((el, i) => {
                    const cs = getComputedStyle(el);
                    const target = dst[i] as SVGElement;
                    keep.forEach(k => target.style.setProperty(k, cs.getPropertyValue(k)));
                });
                clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
                clone.setAttribute('width', String(box.width));
                clone.setAttribute('height', String(box.height));
                const layer = await loadImage(
                    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
                );
                const canvas = document.createElement('canvas');
                canvas.width = base.width;
                canvas.height = base.height;
                const g = canvas.getContext('2d');
                if (g) {
                    g.drawImage(base, 0, 0);
                    g.drawImage(layer, 0, 0, box.width * scale, box.height * scale);
                    out = canvas.toDataURL('image/png');
                }
            }
        } catch {
            /* the plain chart picture is still saved */
        }
        const name = (info?.underlying_symbol_name ?? symbol).replace(/[^\w]+/g, '_');
        const label = TIMEFRAMES.find(t => t.sec === tf)?.label ?? '';
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        const a = document.createElement('a');
        a.href = out;
        a.download = `${name}_${label}_${stamp}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setSnapped(true);
        window.setTimeout(() => setSnapped(false), 1600);
    };

    return (
        <div
            ref={rootRef}
            className={`forex-trader${resultHost ? ' forex-trader--result-out' : ''}${resultHost && !setupOpen ? ' forex-trader--setup-closed' : ''}${headerMode ? ' forex-trader--strip' : ''}${variant === 'panel' ? ' forex-trader--panel' : ''}${panelWidth && panelWidth >= 640 ? ' forex-trader--wide' : ''}${hideChart ? ' forex-trader--chart-hidden' : ''}${noAnalysis ? ' forex-trader--plain' : ''}`}
            style={fitHeight ? { height: `${fitHeight}px` } : undefined}
        >
            {noAnalysis && (
                <div className='forex-trader__tfbar' role='group' aria-label='Candle size'>
                    {TIMEFRAMES.filter(t => QUICK_TF.includes(t.sec) || t.sec === tf).map(t => (
                        <button
                            key={t.sec}
                            type='button'
                            className={tf === t.sec && mode === 'h1' ? 'is-on' : ''}
                            onClick={() => {
                                setTf(t.sec);
                                if (mode !== 'h1') setMode('h1');
                            }}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
            )}
            {inBar && (
                <div ref={barRef} className={`forex-trader__bar forex-trader__bar--${barSize}`}>
                    <MarketPicker
                        variant='bar'
                        symbols={symbols}
                        value={symbol}
                        onChange={sym => {
                            setSymbol(sym);
                            onSymbolChange?.(sym);
                        }}
                    />
                    {onOpenCompare && (
                        <button
                            type='button'
                            className='forex-trader__bar-plus'
                            onClick={onOpenCompare}
                            title='Compare: open 2 or 4 charts of this market, each with its own candle size'
                            aria-label='Compare charts'
                        >
                            <svg
                                viewBox='0 0 24 24'
                                width='18'
                                height='18'
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='1.7'
                                strokeLinecap='round'
                                aria-hidden='true'
                            >
                                <circle cx='12' cy='12' r='8.5' />
                                <path d='M12 8v8M8 12h8' />
                            </svg>
                        </button>
                    )}
                    <span className='forex-trader__bar-sep' aria-hidden='true' />
                    <TfBar
                        tf={tf}
                        mode={mode}
                        onPick={sec => {
                            setTf(sec);
                            if (mode !== 'h1') setMode('h1');
                        }}
                    />
                    <span className='forex-trader__bar-sep' aria-hidden='true' />
                    <ChartStudies variant='bar' state={studies} onChange={setStudies} />
                    <span className='forex-trader__bar-sep' aria-hidden='true' />
                    {headerMode && <span ref={setDrawHost} className='forex-trader__bar-draw' />}
                    <div className={`forex-trader__bar-setup${setupOpen ? ' is-open' : ''}`}>{controlsBlock}</div>
                    {headerMode && toolbarExtra && <div className='forex-trader__bar-extra'>{toolbarExtra}</div>}
                    <span className='forex-trader__bar-grow' aria-hidden='true' />
                    <div className='forex-trader__bar-view' role='group' aria-label='Chart source'>
                        <button
                            type='button'
                            className={view === 'all' ? 'is-on' : ''}
                            aria-pressed={view === 'all'}
                            title="TradingView's chart: search every market on TradingView"
                            onClick={() => setView('all')}
                        >
                            <span className='long'>All markets</span>
                            <span className='short'>All</span>
                        </button>
                        <button
                            type='button'
                            className={view === 'deriv' ? 'is-on' : ''}
                            aria-pressed={view === 'deriv'}
                            title='The live Deriv chart your bot and Sniper work on'
                            onClick={() => setView('deriv')}
                        >
                            <span className='long'>Deriv chart</span>
                            <span className='short'>Deriv</span>
                        </button>
                    </div>
                    <button
                        type='button'
                        className={`forex-trader__bar-cam${snapped ? ' is-done' : ''}`}
                        onClick={view === 'all' ? undefined : takePicture}
                        disabled={view === 'all'}
                        title={snapped ? 'Picture saved to your downloads' : 'Save a picture of the chart'}
                        aria-label='Save a picture of the chart'
                    >
                        {snapped ? (
                            <svg
                                viewBox='0 0 24 24'
                                width='18'
                                height='18'
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='2'
                                strokeLinecap='round'
                                strokeLinejoin='round'
                                aria-hidden='true'
                            >
                                <path d='M5 12.5l4.5 4.5L19 7.5' />
                            </svg>
                        ) : (
                            <svg
                                viewBox='0 0 24 24'
                                width='18'
                                height='18'
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='1.6'
                                strokeLinecap='round'
                                strokeLinejoin='round'
                                aria-hidden='true'
                            >
                                <path d='M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.2-2h6.6L16.5 7h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z' />
                                <circle cx='12' cy='13' r='3.4' />
                            </svg>
                        )}
                    </button>
                    {liveButton}
                </div>
            )}
            {toolbarExtra && !headerMode && (
                <div
                    className={`forex-trader__extra${inBar ? ' forex-trader__extra--below' : setupOpen ? ' is-setup-open' : ''}`}
                    style={!inBar && extraBox ? { top: extraBox.top, height: extraBox.height } : undefined}
                >
                    {toolbarExtra}
                </div>
            )}
            {!inBar && controlsBlock}

            <div
                className='forex-trader__chart-wrap'
                ref={wrapRef}
                style={
                    panelWidth && panelWidth > 380
                        ? (() => {
                              // a wider panel gets a taller chart too (never taller than 62% of the screen)
                              const h = Math.max(
                                  290,
                                  Math.min(Math.round(panelWidth * 0.62), Math.round(window.innerHeight * 0.62))
                              );
                              return { height: `${h}px`, minHeight: `${h}px` };
                          })()
                        : undefined
                }
            >
                <ChartView
                    ref={chartRef}
                    volRef={volRef}
                    pipSize={pipSize}
                    loadOlder={loadOlder}
                    studies={!inBar}
                    studyState={studies}
                    onStudyState={setStudies}
                    drawToggleHost={headerMode ? drawHost : null}
                />
                {view === 'all' && (
                    <iframe
                        key={`${symbol}-${tf}`}
                        className='forex-trader__tv'
                        title='TradingView, all markets'
                        allow='fullscreen'
                        src={`https://s.tradingview.com/widgetembed/?frameElementId=epm_fl&symbol=${encodeURIComponent(tvSymbol(symbol))}&interval=${TV_INTERVAL[tf] ?? '60'}&hidesidetoolbar=0&symboledit=1&saveimage=1&studies=%5B%5D&theme=dark&style=1&timezone=Africa%2FNairobi&withdateranges=1&allow_symbol_change=1&locale=en`}
                    />
                )}
                <div className='forex-trader__chart-info'>
                    <b>{info?.underlying_symbol_name ?? symbol}</b>
                    <span>{mode === 'mtf' ? 'M15 + M5' : TIMEFRAMES.find(t => t.sec === tf)?.label}</span>
                    {lastPrice !== null && <span>{fmt(lastPrice)}</span>}
                    <em>times in GMT</em>
                </div>
                {!inBar && liveButton}
                {loading && !loadError && <div className='forex-trader__overlay'>Loading chart…</div>}
                {loadError && <div className='forex-trader__overlay forex-trader__overlay--error'>{loadError}</div>}
                {closed && !loadError && (
                    <div className='forex-trader__overlay forex-trader__overlay--closed'>
                        Market closed — no live analysis. Pick an open market (Derived indices run all week).
                    </div>
                )}
                {mode === 'mtf' && mtf && !closed && !loadError && !noAnalysis && (
                    <div
                        className={`forex-trader__badge forex-trader__badge--${mtf.signal === 'BUY' ? 'buy' : mtf.signal === 'SELL' ? 'sell' : 'wait'}`}
                    >
                        {mtf.signal === 'WAIT' ? 'WAIT / NO SIGNAL' : `${mtf.signal} signal`}
                    </div>
                )}
            </div>

            {renderResult(
                <div className='forex-trader__result'>
                    {mode === 'mtf' && (
                        <>
                            <MtfPanel
                                result={mtf}
                                market={info?.underlying_symbol_name ?? symbol}
                                fmt={fmt}
                                loading={loading || !m15Ready}
                                error={loadError ?? m15Error}
                                marketClosed={closed}
                            />
                            <PdhPanel result={pdh} fmt={fmt} marketClosed={closed} />
                        </>
                    )}
                    {mode === 'h1' && !outcome && (
                        <p className='forex-trader__hint'>
                            Choose a market and a strategy, then tap <b>Analyse</b>. The tool calculates the exact
                            levels with code, draws them on the chart, and asks Gemini whether the setup looks clean.
                            Signals only — it never trades, and no strategy wins every time.
                        </p>
                    )}
                    {mode === 'h1' && outcome && (
                        <>
                            <div className='forex-trader__result-head'>
                                <span className={`forex-trader__pill forex-trader__pill--${tone}`}>
                                    {status && outcome && statusLabel(status, outcome.analysis)}
                                </span>
                                {aiCurrent && (
                                    <span className='forex-trader__conf'>Confidence {outcome.ai!.confidence}%</span>
                                )}
                                {!aiCurrent && !outcome.aiError && (
                                    <span className='forex-trader__muted'>
                                        AI review {aiBusy ? 'refreshing…' : 'queued…'}
                                    </span>
                                )}
                            </div>
                            {conflict && codeSt && aiSt ? (
                                <div className={`forex-trader__conflict forex-trader__conflict--${conflict}`}>
                                    <b>The code and the AI do not agree</b>
                                    <p>
                                        <span>Code (exact rules):</span>{' '}
                                        {outcome.analysis.statusText.startsWith(statusLabel(codeSt, outcome.analysis))
                                            ? outcome.analysis.statusText
                                            : `${statusLabel(codeSt, outcome.analysis)} — ${outcome.analysis.statusText}`}
                                    </p>
                                    <p>
                                        <span>AI (chart review):</span> {STATUS_TEXT[aiSt]}
                                    </p>
                                    <p className='forex-trader__conflict-verdict'>
                                        {conflict === 'careful'
                                            ? 'Do not enter yet. The rules are met, but the AI sees a problem (its reasoning is below). Wait until both agree.'
                                            : conflict === 'eager'
                                              ? 'The code decides: its rules are not met, so this is not a trade yet. The AI note below is advice only.'
                                              : 'The code decides the status. The AI sees the market differently (reasoning below).'}
                                    </p>
                                </div>
                            ) : (
                                status &&
                                statusLabel(status, outcome.analysis) !== outcome.analysis.statusText && (
                                    <p className='forex-trader__code-status'>{outcome.analysis.statusText}</p>
                                )
                            )}

                            <h4 className='forex-trader__h'>Setup details</h4>
                            <dl className='forex-trader__facts'>
                                <dt>Strategy</dt>
                                <dd>{outcome.analysis.strategyName}</dd>
                                <dt>Market</dt>
                                <dd>{info?.underlying_symbol_name ?? symbol}</dd>
                                <dt>Trade timeframe</dt>
                                <dd>{TIMEFRAMES.find(t => t.sec === tf)?.label} candles (enter on a candle close)</dd>
                                <dt>Session now</dt>
                                <dd>
                                    {outcome.analysis.sessionNow}
                                    {outcome.analysis.lastCandleTime
                                        ? ` · ${fmtTime(outcome.analysis.lastCandleTime)}`
                                        : ''}
                                </dd>
                                {outcome.analysis.lastPrice !== null && (
                                    <>
                                        <dt>Price now</dt>
                                        <dd>{fmt(outcome.analysis.lastPrice)}</dd>
                                    </>
                                )}
                                {outcome.analysis.smc?.facts.map(f => (
                                    <Fragment key={f.label}>
                                        <dt>{f.label}</dt>
                                        <dd>{f.value}</dd>
                                    </Fragment>
                                ))}
                                {outcome.analysis.range && (
                                    <>
                                        <dt>Reference range</dt>
                                        <dd>
                                            {outcome.analysis.range.label} High {fmt(outcome.analysis.range.high)} · Low{' '}
                                            {fmt(outcome.analysis.range.low)}
                                        </dd>
                                        <dt>Range measured</dt>
                                        <dd>
                                            {fmtTime(outcome.analysis.range.startTime)} →{' '}
                                            {fmtTime(outcome.analysis.range.endTime)}
                                            {outcome.analysis.range.note ? ` (${outcome.analysis.range.note})` : ''}
                                        </dd>
                                    </>
                                )}
                                {outcome.analysis.sweep && (
                                    <>
                                        <dt>Sweep</dt>
                                        <dd>
                                            {outcome.analysis.sweep.side === 'high' ? 'High' : 'Low'} swept to{' '}
                                            {fmt(outcome.analysis.sweep.extreme)}, closed back inside{' '}
                                            {fmtTime(outcome.analysis.sweep.confirmTime)}
                                        </dd>
                                    </>
                                )}
                                {outcome.analysis.bos && (
                                    <>
                                        <dt>Break of structure</dt>
                                        <dd>
                                            level {fmt(outcome.analysis.bos.level)}
                                            {outcome.analysis.bos.bosTime
                                                ? `, confirmed ${fmtTime(outcome.analysis.bos.bosTime)}`
                                                : ', not confirmed yet'}
                                        </dd>
                                    </>
                                )}
                                {outcome.analysis.fvg && (
                                    <>
                                        <dt>Fair value gap</dt>
                                        <dd>
                                            {fmt(outcome.analysis.fvg.bottom)} to {fmt(outcome.analysis.fvg.top)}
                                        </dd>
                                    </>
                                )}
                                {outcome.analysis.entryTime && (
                                    <>
                                        <dt>Entry reached</dt>
                                        <dd>{fmtTime(outcome.analysis.entryTime)}</dd>
                                    </>
                                )}
                                {outcome.analysis.candlesLeft !== null && outcome.analysis.state === 'ready' && (
                                    <>
                                        <dt>Valid for</dt>
                                        <dd>
                                            about {outcome.analysis.candlesLeft} more candles (
                                            {Math.round((outcome.analysis.candlesLeft * tf) / 60)} min)
                                        </dd>
                                    </>
                                )}
                            </dl>

                            {plan && (
                                <>
                                    <h4 className='forex-trader__h'>
                                        {plan.planned ? 'Planned trade' : 'Trade plan'} ({plan.side})
                                    </h4>
                                    <div className='forex-trader__grid'>
                                        <div className='is-entry'>
                                            <span>
                                                Entry{' '}
                                                {outcome.analysis.entryTime
                                                    ? '(reached)'
                                                    : outcome.analysis.smc
                                                      ? '(when the MSS level breaks)'
                                                      : '(pullback to BOS level)'}
                                            </span>
                                            <b>{fmt(plan.entry)}</b>
                                        </div>
                                        <div className='is-sl'>
                                            <span>Stop loss</span>
                                            <b>{fmt(plan.stopLoss)}</b>
                                        </div>
                                        <div className='is-tp'>
                                            <span>Take profit</span>
                                            <b>{fmt(plan.takeProfit)}</b>
                                        </div>
                                        <div>
                                            <span>Risk : Reward</span>
                                            <b>1 : {plan.rr.toFixed(2)}</b>
                                        </div>
                                        <div>
                                            <span>Risk (price)</span>
                                            <b>{fmt(plan.risk)}</b>
                                        </div>
                                        <div>
                                            <span>Midpoint</span>
                                            <b>{fmt(plan.midpoint)}</b>
                                        </div>
                                    </div>
                                </>
                            )}

                            {outcome.analysis.watch && outcome.analysis.range && (
                                <>
                                    <h4 className='forex-trader__h'>Planned trades (dashed lines, not active yet)</h4>
                                    <p className='forex-trader__muted'>
                                        Price is closer to the{' '}
                                        {outcome.analysis.watch.nearest === 'sell' ? 'HIGH' : 'LOW'}, so that side is
                                        the one to watch first.
                                    </p>
                                    {([outcome.analysis.watch.sell, outcome.analysis.watch.buy] as const).map(sc => (
                                        <div
                                            key={sc.side}
                                            className={`forex-trader__scenario forex-trader__scenario--${sc.side === 'SELL' ? 'sell' : 'buy'}${
                                                (sc.side === 'SELL') === (outcome.analysis.watch!.nearest === 'sell')
                                                    ? ' is-near'
                                                    : ''
                                            }`}
                                        >
                                            <b>
                                                If the {sc.side === 'SELL' ? 'HIGH' : 'LOW'} is swept → {sc.side}
                                            </b>
                                            <ol>
                                                <li>
                                                    Price pushes {sc.side === 'SELL' ? 'above' : 'below'}{' '}
                                                    {fmt(sc.trigger)}
                                                </li>
                                                <li>
                                                    A {TIMEFRAMES.find(t => t.sec === tf)?.label} candle closes back
                                                    inside the range
                                                </li>
                                                <li>
                                                    Enter {sc.side} at {fmt(sc.entry)}, stop loss {fmt(sc.stopLoss)}
                                                    {sc.slBasis === 'sweep'
                                                        ? ' (real sweep extreme + room)'
                                                        : ` (rule: ${sc.side === 'SELL' ? 'high' : 'low'} ${sc.side === 'SELL' ? '+' : '−'} 1 × ATR + ¼ ATR; moves to the real sweep extreme once price sweeps)`}
                                                    , take profit {fmt(sc.takeProfit)}
                                                </li>
                                            </ol>
                                            <span className='forex-trader__muted'>
                                                RR 1 : {sc.rr.toFixed(2)} · price is {fmt(sc.distance)} away
                                                {sc.distanceAtr !== null ? ` (${sc.distanceAtr.toFixed(1)} × ATR)` : ''}
                                            </span>
                                        </div>
                                    ))}
                                </>
                            )}

                            {outcome.analysis.stages.length > 0 && (
                                <>
                                    <h4 className='forex-trader__h'>Setup stages</h4>
                                    <ol className='forex-trader__stages'>
                                        {outcome.analysis.stages.map(st => (
                                            <li key={st.label} className={`is-${st.state}`}>
                                                <span>
                                                    {st.state === 'done' ? '✔' : st.state === 'now' ? '●' : '○'}
                                                </span>{' '}
                                                {st.label}
                                            </li>
                                        ))}
                                    </ol>
                                </>
                            )}

                            <h4 className='forex-trader__h'>Before you enter</h4>
                            <ul className='forex-trader__check'>
                                {checklist(outcome.analysis, closed).map(c => (
                                    <li key={c.label} className={`is-${c.state}`}>
                                        <span>{c.state === 'yes' ? '✔' : c.state === 'no' ? '✖' : '○'}</span> {c.label}
                                    </li>
                                ))}
                            </ul>

                            {aiCurrent && outcome.ai?.reasoning && (
                                <p className='forex-trader__reasoning'>{outcome.ai.reasoning}</p>
                            )}
                            {[
                                ...(outcome.analysis.warnings ?? []),
                                ...(aiCurrent ? (outcome.ai?.warnings ?? []) : []),
                            ].map((w, i) => (
                                <p key={i} className='forex-trader__warn'>
                                    ⚠ {w}
                                </p>
                            ))}
                            <p className='forex-trader__muted'>
                                Live: recalculated {new Date(outcome.at).toISOString().slice(11, 19)} GMT from the real
                                candles. Signals only: no strategy wins every time.
                            </p>
                        </>
                    )}
                </div>
            )}
        </div>
    );
};

export default ForexTrader;
