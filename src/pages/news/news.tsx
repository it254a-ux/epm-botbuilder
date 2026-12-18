import { CSSProperties, RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './news.scss';

/**
 * News: this week's economic calendar (the free ForexFactory feed, read by /api/news).
 * Three cards for the next big release: a live countdown, what is expected (previous -> forecast), and the
 * AI outlook (what usually happens if the real number is above or below the forecast).
 * Below them, the week as a list; a row opens to show every number of that release.
 * The AI outlook is a guide, never a promise: nobody knows the number before it is released.
 */
interface AiNote {
    why?: string;
    pairs?: string[];
    drivers?: string[];
    rules?: boolean;
    aboveLabel?: string;
    belowLabel?: string;
    lean: string;
    above: string;
    below: string;
    tip: string;
}
interface Bucket {
    n: number;
    up: number;
    avg5: number;
    avg15: number;
    avg60: number;
    typical15: number;
}
interface Learned {
    level: 'event' | 'kind';
    label: string;
    all: Bucket;
    above: Bucket | null;
    below: Bucket | null;
    expUp?: Bucket | null;
    expDown?: Bucket | null;
    recent?: Array<[string, number, number | null]> | null;
    leads?: Array<{ label: string; n: number; agree: number }> | null;
}
interface Factor {
    k: string;
    text: string;
    tone: 'up' | 'down' | 'flat';
    w: number;
}
interface Pred {
    dir: number;
    score: number;
    level: 'strong' | 'moderate' | 'slight' | 'none';
    head: string;
    basis: string;
    move: number;
    factors: Factor[];
}
interface NewsEvent {
    id: string;
    title: string;
    currency: string;
    time: number;
    impact: 'high' | 'medium' | 'low';
    forecast: string;
    previous: string;
    actual?: string; // the real number, sent by the MT5 robot when MT5's calendar has it
    actualAt?: number; // when the site received it (epoch seconds)
    kind?: string;
    ai?: AiNote;
    learned?: Learned;
    pred?: Pred;
}
interface Headline {
    title: string;
    link: string;
    src: string;
    time: number;
    tags: string[];
    mood: number;
}
interface NewsReply {
    headlines?: Headline[];
    events: NewsEvent[];
    feed: string;
    ai: string;
    now: number;
    model?: { releases: number; from: string; to: string };
}
interface Release {
    key: string;
    time: number;
    currency: string;
    impact: NewsEvent['impact'];
    events: NewsEvent[];
}

type ImpactFilter = 'high' | 'medium' | 'all';
const IMPACT_RANK = { high: 3, medium: 2, low: 1 } as const;
const LIVE_WINDOW = 1800; // a release counts as "just released" for 30 minutes

const dayLabel = (sec: number) =>
    new Date(sec * 1000).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = (sec: number) =>
    `${new Date(sec * 1000).toLocaleDateString(undefined, { weekday: 'short' })} ${new Date(sec * 1000).getDate()}`;
const gmtLabel = (sec: number) => `${new Date(sec * 1000).toISOString().slice(11, 16)} GMT`;
const timeLabel = (sec: number) => new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** The first number inside a calendar value such as "0.3%", "-1.2%", "225K" or "1.5|2.1". */
const numberOf = (s: string): number | null => {
    const m = /-?\d+(\.\d+)?/.exec((s || '').replace(/,/g, ''));
    return m ? parseFloat(m[0]) : null;
};

/** What the forecast says compared with the previous number. */
const expectation = (e: NewsEvent): { dir: 'up' | 'down' | 'flat' | 'none'; text: string } => {
    const f = numberOf(e.forecast);
    const p = numberOf(e.previous);
    if (f === null) return { dir: 'none', text: 'No forecast yet' };
    if (p === null) return { dir: 'flat', text: 'No previous number' };
    if (f > p) return { dir: 'up', text: 'Higher than last time' };
    if (f < p) return { dir: 'down', text: 'Lower than last time' };
    return { dir: 'flat', text: 'Same as last time' };
};

const pct = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;

/** What the site's own engine learned from past releases, as short lines. */
const historyLines = (e: NewsEvent): Array<{ tag: string; text: string; tone: 'up' | 'down' | 'flat' }> => {
    const l = e.learned;
    if (!l) return [];
    const c = e.currency;
    const line = (tag: string, b: Bucket | null) =>
        b && b.n >= 3
            ? {
                  tag,
                  text: `${c} got stronger in ${b.up} of ${b.n} (avg ${pct(b.avg15)} in 15 min)`,
                  tone: (b.up / b.n >= 0.65 ? 'up' : b.up / b.n <= 0.35 ? 'down' : 'flat') as 'up' | 'down' | 'flat',
              }
            : null;
    const rows = [line('Above forecast', l.above), line('Below forecast', l.below)].filter(Boolean) as Array<{
        tag: string;
        text: string;
        tone: 'up' | 'down' | 'flat';
    }>;
    const trend = (tag: string, b: Bucket | null | undefined) => {
        const r = line(tag, b || null);
        if (r) rows.push(r);
    };
    trend('Forecast higher than last time', l.expUp);
    trend('Forecast lower than last time', l.expDown);
    if (l.recent && l.recent.length >= 3) {
        const nums = l.recent.map(r => r[1]);
        const change = nums[nums.length - 1] - nums[0];
        const word = change > 0 ? 'rising' : change < 0 ? 'falling' : 'flat';
        rows.push({ tag: 'Last numbers', text: `${nums.join(' → ')} (${word})`, tone: 'flat' });
    }
    (l.leads || []).forEach(d => {
        const same = d.agree / d.n;
        rows.push({
            tag: 'Early hint',
            text: same >= 0.5 ? `Went the same way as ${d.label} in ${d.agree} of ${d.n} times` : `Went the opposite way to ${d.label} in ${d.n - d.agree} of ${d.n} times`,
            tone: same >= 0.65 || same <= 0.35 ? 'up' : 'flat',
        });
    });
    rows.push({
        tag: 'Typical move',
        text: `${l.all.typical15.toFixed(2)}% within 15 min (${l.all.n} releases${l.level === 'kind' ? ', similar releases' : ''})`,
        tone: 'flat',
    });
    return rows;
};

/** Headlines about a currency: how many were good / bad news for it, plus the newest few. */
const headlineMood = (list: Headline[] | undefined, currency: string) => {
    const mine = (list || []).filter(h => h.tags.includes(currency));
    return { good: mine.filter(h => h.mood > 0).length, bad: mine.filter(h => h.mood < 0).length, n: mine.length, top: mine.slice(0, 4) };
};
const ago = (sec: number, now: number) => {
    const m = Math.max(0, Math.floor((now - sec) / 60));
    return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
};

interface Post {
    id: string;
    text: string;
    link: string;
    time: number;
    topics: string[];
    tags: string[];
    note: string;
}

/** The real number against the forecast: which way it came in, and what that usually does to the currency. */
const surpriseOf = (e: NewsEvent): { dir: 'up' | 'down' | 'flat'; text: string } | null => {
    const a = numberOf(e.actual || '');
    const f = numberOf(e.forecast);
    if (a === null || f === null) return null;
    if (a === f) return { dir: 'flat', text: 'In line with the forecast' };
    const lifts = e.kind !== 'jobless';
    const higher = a > f;
    return { dir: higher === lifts ? 'up' : 'down', text: `${higher ? 'Above' : 'Below'} the forecast, usually ${higher === lifts ? 'good' : 'bad'} for ${e.currency}` };
};

// each currency gets its own tint, so a row can be told apart at a glance
const HUES: Record<string, number> = { USD: 152, EUR: 222, GBP: 278, JPY: 346, AUD: 42, NZD: 188, CAD: 8, CHF: 20 };
const tint = (c: string): CSSProperties => ({ ['--h' as string]: HUES[c] ?? 40 }) as CSSProperties;

// releases about the same subject, so a jobs number can sit beside the other jobs numbers
const GROUP: Record<string, string> = { jobs: 'work', jobless: 'work', inflation: 'prices', growth: 'growth', rate: 'rates', tone: 'rates' };

/** Number cells for the trend strip: the last real numbers (when the engine has them), then the expected one. */
const trendCells = (e: NewsEvent): Array<{ label: string; value: string; expected?: boolean }> => {
    const unit = (e.forecast || e.previous || '').replace(/[-\d.,\s]/g, '');
    const recent = e.learned && e.learned.recent ? e.learned.recent.slice(-4) : [];
    const cells: Array<{ label: string; value: string; expected?: boolean }> = recent.length >= 2
        ? recent.map(r => ({ label: new Date(r[0]).toLocaleDateString(undefined, { month: 'short' }), value: `${r[1]}${unit}` }))
        : [{ label: 'Last time', value: e.previous || '-' }];
    cells.push({ label: 'Expected', value: e.forecast || '-', expected: true });
    return cells;
};

const ARROW = { up: '↑', down: '↓', flat: '→', none: '–' } as const;

const parts = (delta: number) => {
    const abs = Math.abs(delta);
    const d = Math.floor(abs / 86400);
    const h = Math.floor((abs % 86400) / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const s = abs % 60;
    const two = (n: number) => String(n).padStart(2, '0');
    return [
        ...(d > 0 ? [{ v: String(d), l: d === 1 ? 'day' : 'days' }] : []),
        { v: two(h), l: 'hours' },
        { v: two(m), l: 'min' },
        { v: two(s), l: 'sec' },
    ];
};

const short = (delta: number) => {
    const abs = Math.abs(delta);
    const h = Math.floor(abs / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const text = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
    return delta >= 0 ? `in ${text}` : `${text} ago`;
};

const Bars = ({ impact }: { impact: NewsEvent['impact'] }) => (
    <span className={`news__bars news__bars--${impact}`} role='img' aria-label={`${impact} impact`}>
        <i />
        <i />
        <i />
    </span>
);

/** How many tile columns fit, nudged down a little so the last row is as full as possible (no big empty gap). */
const pickColumns = (width: number, count: number): number => {
    const min = width <= 700 ? 150 : 230;
    const max = Math.max(1, Math.floor((width + 8) / (min + 8)));
    if (count <= max) return Math.max(1, count);
    let best = max;
    let bestEmpty = (max - (count % max)) % max;
    for (let c = max - 1; c >= Math.max(2, Math.ceil(max * 0.6)); c--) {
        const empty = (c - (count % c)) % c;
        if (empty < bestEmpty) {
            best = c;
            bestEmpty = empty;
        }
    }
    return best;
};

/** Releases that share a time and a currency (for example the three Canadian CPI numbers) become one card. */
const groupReleases = (events: NewsEvent[]): Release[] => {
    const map = new Map<string, Release>();
    events.forEach(e => {
        const key = `${e.currency}|${e.time}`;
        const found = map.get(key);
        if (found) {
            found.events.push(e);
            if (IMPACT_RANK[e.impact] > IMPACT_RANK[found.impact]) found.impact = e.impact;
        } else map.set(key, { key, time: e.time, currency: e.currency, impact: e.impact, events: [e] });
    });
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
};

/** The pop-up card for one release: every number, what it measures, and how the market usually reacts. */
const ReleaseModal = ({ release, now, headlines, onClose }: { release: Release; now: number; headlines?: Headline[]; onClose: () => void }) => {
    const [closing, setClosing] = useState(false);
    const close = useCallback(() => {
        setClosing(true);
        setTimeout(onClose, 180);
    }, [onClose]);

    useEffect(() => {
        const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && close();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [close]);

    const delta = release.time - now;
    const live = delta <= 0 && delta > -LIVE_WINDOW;
    const when = live ? 'Just released' : delta > 0 ? `Releases ${short(delta)}` : 'Already released';
    return (
        <div className={`news__overlay${closing ? ' is-closing' : ''}`} onClick={close} role='presentation'>
            <div
                className='news__modal'
                role='dialog'
                aria-modal='true'
                aria-label={`${release.currency} ${release.events[0].title}`}
                onClick={ev => ev.stopPropagation()}
            >
                <button type='button' className='news__close' onClick={close} aria-label='Close'>
                    &times;
                </button>
                <div className='news__modal-head'>
                    <span className='news__ccy' style={tint(release.currency)}>{release.currency}</span>
                    <Bars impact={release.impact} />
                    <span className='news__modal-impact'>{release.impact} impact</span>
                </div>
                <h3 className='news__modal-title'>
                    {release.events.length === 1 ? release.events[0].title : `${release.events.length} releases at once`}
                </h3>
                <div className='news__modal-when'>
                    {dayLabel(release.time)} at {timeLabel(release.time)} ({gmtLabel(release.time)}) &middot;{' '}
                    <span className={live ? 'news__down' : ''}>{when}</span>
                </div>

                <div className='news__modal-body'>
                    {release.events.map(e => {
                        const x = expectation(e);
                        return (
                            <section key={e.id} className='news__block'>
                                {release.events.length > 1 && <h4 className='news__block-title'>{e.title}</h4>}
                                <div className='news__block-nums'>
                                    <span>
                                        <small>Previous</small>
                                        <b>{e.previous || '-'}</b>
                                    </span>
                                    <span className={`news__arrow news__arrow--${x.dir}`}>{ARROW[x.dir]}</span>
                                    <span>
                                        <small>Forecast</small>
                                        <b>{e.forecast || '-'}</b>
                                    </span>
                                    <span className={`news__expect-text news__expect-text--${x.dir}`}>{x.text}</span>
                                    {e.actual && (
                                        <span className={`news__actual news__actual--${surpriseOf(e)?.dir || 'flat'}`}>
                                            <small>Actual</small>
                                            <b>{e.actual}</b>
                                            <em>{surpriseOf(e)?.text || 'Released'}</em>
                                        </span>
                                    )}
                                </div>
                                {e.ai ? (
                                    <>
                                        {e.ai.why && (
                                            <p className='news__why'>
                                                <strong>What it is.</strong> {e.ai.why}
                                            </p>
                                        )}
                                        <p className='news__lean'>{e.ai.lean}</p>
                                        <div className='news__cases'>
                                            <div className='news__case news__case--up'>
                                                <span className='news__case-tag'>{ARROW.up} {e.ai.aboveLabel || 'Above forecast'}</span>
                                                <p>{e.ai.above}</p>
                                            </div>
                                            <div className='news__case news__case--down'>
                                                <span className='news__case-tag'>{ARROW.down} {e.ai.belowLabel || 'Below forecast'}</span>
                                                <p>{e.ai.below}</p>
                                            </div>
                                        </div>
                                        {historyLines(e).length > 0 && (
                                            <div className='news__history'>
                                                <strong>What history says</strong>
                                                {historyLines(e).map(h => (
                                                    <div key={h.tag} className='news__history-row'>
                                                        <span>{h.tag}</span>
                                                        <span className={`news__history-${h.tone}`}>{h.text}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                        {e.ai.pairs && e.ai.pairs.length > 0 && (
                                            <div className='news__pairs'>
                                                <small>Markets to watch</small>
                                                {e.ai.pairs.map(pr => (
                                                    <span key={pr} className='news__pair'>
                                                        {pr}
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                        {e.ai.drivers && e.ai.drivers.length > 0 && (
                                            <div className='news__history'>
                                                <strong>Also moves {e.currency}</strong>
                                                {e.ai.drivers.map(d => (
                                                    <div key={d} className='news__history-row news__history-row--one'>
                                                        <span>{d}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                        {(() => {
                                            const hm = headlineMood(headlines, e.currency);
                                            return hm.n > 0 ? (
                                                <div className='news__history'>
                                                    <strong>
                                                        Headlines this week: {hm.good} good, {hm.bad} bad for {e.currency}
                                                    </strong>
                                                    {hm.top.slice(0, 3).map(h => (
                                                        <div key={h.title} className='news__history-row news__history-row--one'>
                                                            <span>{h.link ? <a href={h.link} target='_blank' rel='noreferrer'>{h.title}</a> : h.title}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : null;
                                        })()}
                                    </>
                                ) : (
                                    <p className='news__muted'>The outlook for this number appears here once it is ready.</p>
                                )}
                            </section>
                        );
                    })}
                </div>
                <p className='news__modal-foot'>
                    Smart Money alerts on {release.currency} markets are held around this release.
                </p>
            </div>
        </div>
    );
};

/** A box's size, kept up to date: the parts that fill spare space need to know how much there is. */
const useBox = <T extends HTMLElement>(): [RefObject<T>, { w: number; h: number }] => {
    const ref = useRef<T>(null);
    const [box, setBox] = useState({ w: 0, h: 0 });
    useEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        const read = () =>
            setBox(b => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
        read();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', read);
            return () => window.removeEventListener('resize', read);
        }
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    return [ref, box];
};

/** true when the cards sit one under the other (phones): nothing is stretched, so nothing is spare. */
const useStacked = (): boolean => {
    const query = '(max-width: 700px)';
    const [stacked, setStacked] = useState(() => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(query).matches);
    useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return undefined;
        const m = window.matchMedia(query);
        const read = () => setStacked(m.matches);
        read();
        m.addEventListener('change', read);
        return () => m.removeEventListener('change', read);
    }, []);
    return stacked;
};

interface Direction {
    dir: number; // +1 the currency should get stronger, -1 weaker, 0 no clear lean
    head: string;
    basis: string;
    move: number; // typical move in percent, from history
    factors?: Factor[];
    level?: string;
}

/** The expected direction for a release: from history when there is enough, else from the plain rules. */
const directionFor = (e: NewsEvent | undefined): Direction => {
    if (!e) return { dir: 0, head: 'No clear lean yet', basis: 'Waiting for the forecast', move: 0 };
    if (e.pred) {
        const pr = e.pred;
        return { dir: pr.dir, head: pr.head, basis: pr.basis, move: pr.move, factors: pr.factors, level: pr.level };
    }
    const c = e.currency;
    const x = expectation(e);
    const move = e.learned && e.learned.all ? e.learned.all.typical15 : 0;
    if (x.dir === 'none' || x.dir === 'flat') {
        return { dir: 0, head: `No clear lean for ${c}`, basis: x.dir === 'none' ? 'No forecast yet' : 'Forecast is the same as last time', move };
    }
    const b = e.learned ? (x.dir === 'up' ? e.learned.expUp : e.learned.expDown) : null;
    if (b && b.n >= 3) {
        const share = b.up / b.n;
        const dir = share >= 0.6 ? 1 : share <= 0.4 ? -1 : 0;
        return {
            dir,
            head: dir > 0 ? `${c} likely stronger` : dir < 0 ? `${c} likely weaker` : `No clear lean for ${c}`,
            basis: `${c} got stronger in ${b.up} of ${b.n} similar releases`,
            move: b.typical15 || move,
        };
    }
    const lifts = e.kind !== 'jobless';
    const dir = (x.dir === 'up') === lifts ? 1 : -1;
    return {
        dir,
        head: dir > 0 ? `${c} likely stronger` : `${c} likely weaker`,
        basis: `${x.text} usually ${dir > 0 ? 'lifts' : 'weighs on'} ${c}`,
        move,
    };
};

interface Call {
    name: string;
    side: 'BUY' | 'SELL' | 'WAIT';
}

/** The markets a release moves, each with BUY / SELL / WAIT: the currency, its pairs, and for the dollar also gold and the US indices. */
const marketCalls = (cur: string, dir: number, kind: string | undefined, pairs: string[] | undefined): Call[] => {
    const side = (d: number): Call['side'] => (d > 0 ? 'BUY' : d < 0 ? 'SELL' : 'WAIT');
    const out: Call[] = [{ name: cur, side: side(dir) }];
    (pairs || []).forEach(p => {
        const [base, quote] = p.split('/');
        if (base && quote) out.push({ name: p, side: side(base === cur ? dir : quote === cur ? -dir : 0) });
    });
    if (cur === 'USD') {
        out.push({ name: 'Gold', side: side(-dir) });
        if (kind && kind !== 'other') {
            // hot prices and a tougher central bank hurt shares; good growth and jobs numbers help them
            const idx = kind === 'inflation' || kind === 'rate' || kind === 'tone' ? -dir : dir;
            ['Wall Street 30', 'US 500', 'US Tech 100'].forEach(n => out.push({ name: n, side: side(idx) }));
        }
    }
    return out.slice(0, 8);
};

/** The prediction: what the release is expected to do, market by market. */
const Prediction = ({ currency, direction, kind, pairs }: { currency: string; direction: Direction; kind: string | undefined; pairs: string[] | undefined }) => {
    const calls = marketCalls(currency, direction.dir, kind, pairs);
    const tone = direction.dir > 0 ? 'up' : direction.dir < 0 ? 'down' : 'flat';
    return (
        <div className='news__predict'>
            <div className='news__predict-head'>
                <span className='news__predict-title'>Prediction</span>
                <span className={`news__predict-call news__predict-call--${tone}`}>
                    {direction.dir > 0 ? ARROW.up : direction.dir < 0 ? ARROW.down : ARROW.flat}{' '}
                    {direction.dir > 0 ? `${currency} to be bought` : direction.dir < 0 ? `${currency} to be sold` : `No clear lean for ${currency}`}
                    {direction.level && direction.level !== 'none' ? <small> ({direction.level})</small> : null}
                </span>
            </div>
            {direction.factors && direction.factors.length > 0 ? (
                <ul className='news__why-list' aria-label='What the call is based on'>
                    {direction.factors.slice(0, 5).map(f => (
                        <li key={f.k} className={`news__why-item news__why-item--${f.tone}`}>
                            <i aria-hidden='true'>{f.tone === 'up' ? ARROW.up : f.tone === 'down' ? ARROW.down : ARROW.flat}</i>
                            {f.text}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className='news__predict-basis'>{direction.dir === 0 ? `${direction.basis}. Wait for the number and trade the reaction.` : direction.basis}</p>
            )}
            <ul className='news__predict-grid'>
                {calls.map(c => (
                    <li key={c.name}>
                        <span>{c.name}</span>
                        <b className={`news__side news__side--${c.side.toLowerCase()}`}>{c.side}</b>
                    </li>
                ))}
            </ul>
        </div>
    );
};

/** The rest of the "next release" card: the next releases and the currency's headlines, as many rows as the spare space allows. */
const HeroFill = ({
    heads,
    upNext,
    now,
    currency,
    stacked,
    onOpen,
}: {
    heads: Headline[];
    upNext: Release[];
    now: number;
    currency: string;
    stacked: boolean;
    onOpen: (key: string) => void;
}) => {
    const [ref, box] = useBox<HTMLDivElement>();
    const UP = 28; // one row of the next releases
    const HEAD = 42; // one headline (two lines)
    let budget = box.h;
    let ups = 0;
    let hs = 0;
    if (stacked) {
        ups = Math.min(3, upNext.length);
        hs = Math.min(3, heads.length);
    } else {
        while (ups < Math.min(3, upNext.length) && budget >= UP + 10) {
            budget -= UP;
            ups++;
        }
        if (heads.length && budget >= HEAD + 34) {
            budget -= 24;
            while (hs < heads.length && budget >= HEAD) {
                budget -= HEAD;
                hs++;
            }
        }
        while (ups < upNext.length && budget >= UP) {
            budget -= UP;
            ups++;
        }
    }
    return (
        <div ref={ref} className='news__mini'>
            {hs > 0 && (
                <div className='news__mini-in'>
                    <small>{currency} headlines</small>
                    {heads.slice(0, hs).map(h => {
                        const body = (
                            <>
                                <i className={h.mood > 0 ? 'is-up' : h.mood < 0 ? 'is-down' : ''} />
                                <span>{h.title}</span>
                            </>
                        );
                        return h.link ? (
                            <a key={h.title + h.time} href={h.link} target='_blank' rel='noreferrer'>
                                {body}
                            </a>
                        ) : (
                            <div key={h.title + h.time}>{body}</div>
                        );
                    })}
                </div>
            )}
            {ups > 0 && (
                <ul className='news__upnext'>
                    {upNext.slice(0, ups).map(r => (
                        <li key={r.key}>
                            <button type='button' onClick={() => onOpen(r.key)}>
                                <span className='news__upnext-time'>{timeLabel(r.time)}</span>
                                <b className='news__cc' style={tint(r.currency)}>{r.currency}</b>
                                <span className='news__upnext-name'>
                                    {r.events[0].title}
                                    {r.events.length > 1 ? ` +${r.events.length - 1}` : ''}
                                </span>
                                <span className='news__upnext-in'>{short(r.time - now)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};

const SESSIONS = [
    { name: 'Sydney', tz: 'Australia/Sydney' },
    { name: 'Tokyo', tz: 'Asia/Tokyo' },
    { name: 'London', tz: 'Europe/London' },
    { name: 'New York', tz: 'America/New_York' },
];
const sessionFormats = new Map<string, Intl.DateTimeFormat>();

/** true while a financial centre is in its trading day (8:00 to 17:00 local time, Monday to Friday), summer time included. */
const sessionOpen = (tz: string, sec: number): boolean => {
    try {
        let fmt = sessionFormats.get(tz);
        if (!fmt) {
            fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
            sessionFormats.set(tz, fmt);
        }
        const parts = fmt.formatToParts(new Date(sec * 1000));
        const get = (t: string) => (parts.find(x => x.type === t) || { value: '' }).value;
        const day = get('weekday');
        const hour = (Number(get('hour')) % 24) + Number(get('minute')) / 60;
        return day !== 'Sat' && day !== 'Sun' && hour >= 8 && hour < 17;
    } catch (e) {
        return false;
    }
};

/** The current time, the date and the time zone, for the header. */
const clockOf = (sec: number) => {
    const d = new Date(sec * 1000);
    const off = -d.getTimezoneOffset();
    const abs = Math.abs(off);
    const zoneName = (() => {
        try {
            return (Intl.DateTimeFormat().resolvedOptions().timeZone || '').split('/').pop()?.replace(/_/g, ' ') || '';
        } catch (e) {
            return '';
        }
    })();
    return {
        time: d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        date: d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }),
        zone: `${zoneName ? `${zoneName} · ` : ''}GMT${off >= 0 ? '+' : '-'}${Math.floor(abs / 60)}${abs % 60 ? `:${String(abs % 60).padStart(2, '0')}` : ''}`,
        gmt: d.toISOString().slice(11, 19),
    };
};

interface TrackRow {
    id: string;
    currency: string;
    title: string;
    kind: string;
    impact: string;
    time: number;
    dir: number;
    level: string;
    head: string;
    factors: Factor[];
    symbol: string;
    path: Array<number | null> | null;
    move15: number | null;
    move60: number | null;
    outcome: 'hit' | 'miss' | 'wait' | null;
    backtest?: boolean;
}

const KIND_LABEL: Record<string, string> = {
    inflation: 'Inflation (CPI, PPI)',
    jobs: 'Jobs and wages',
    jobless: 'Unemployment and jobless claims',
    rate: 'Interest rates',
    growth: 'Growth (GDP, PMI, retail)',
    tone: 'Speeches and minutes',
    other: 'Other releases',
};

const whenOf = (sec: number) =>
    new Date(sec * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** One prediction against what the price really did: 15 minutes before the release to 60 minutes after, the currency's strength in percent. */
const TrackChart = ({ row }: { row: TrackRow }) => {
    const W = 240;
    const H = 84;
    const PAD = 8;
    const path = row.path;
    if (!path) {
        return (
            <div className='news__track-chart news__track-chart--empty'>
                {row.time > Math.floor(Date.now() / 1000) ? 'Not released yet' : 'The price is read about an hour after the release'}
            </div>
        );
    }
    const vals = path.filter((v): v is number => v !== null);
    const lim = Math.max(0.05, ...vals.map(v => Math.abs(v))) * 1.15;
    const n = path.length - 1;
    const x = (i: number) => PAD + (i / n) * (W - PAD * 2);
    const y = (v: number) => H / 2 - (v / lim) * (H / 2 - PAD);
    const rel = 3; // the release is the 4th point (15 minutes in)
    const pts = path.map((v, i) => (v === null ? null : ([x(i), y(v)] as [number, number]))).filter((v): v is [number, number] => v !== null);
    const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
    const tone = row.outcome === 'hit' ? 'hit' : row.outcome === 'miss' ? 'miss' : 'neutral';
    const gx = x(rel);
    const gy0 = y(0);
    const gy1 = y(row.dir * lim * 0.75);
    const ex = x(n);
    return (
        <svg className={`news__track-chart news__track-chart--${tone}`} viewBox={`0 0 ${W} ${H}`} role='img' aria-label={`${row.currency} after the release`}>
            <line className='news__tc-zero' x1={PAD} x2={W - PAD} y1={gy0} y2={gy0} />
            <line className='news__tc-release' x1={gx} x2={gx} y1={PAD / 2} y2={H - PAD / 2} />
            {row.dir !== 0 && (
                <>
                    <line className='news__tc-guess' x1={gx} y1={gy0} x2={ex} y2={gy1} />
                    <path className='news__tc-head' d={`M${ex},${gy1} l${-6},${row.dir > 0 ? 3 : -3} m6,${row.dir > 0 ? -3 : 3} l${-6},${row.dir > 0 ? -7 : 7}`} transform={`translate(0,0)`} />
                </>
            )}
            <path className='news__tc-line' d={line} />
            <circle className='news__tc-dot' cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r='2.6' />
            <text className='news__tc-label' x={PAD} y={H - 1}>-15m</text>
            <text className='news__tc-label' x={gx} y={H - 1} textAnchor='middle'>news</text>
            <text className='news__tc-label' x={W - PAD} y={H - 1} textAnchor='end'>+60m</text>
        </svg>
    );
};

const callText = (r: TrackRow) => (r.dir > 0 ? `${r.currency} stronger ${ARROW.up}` : r.dir < 0 ? `${r.currency} weaker ${ARROW.down}` : 'No call');

const TrackItem = ({ row }: { row: TrackRow }) => {
    const moved = row.move60;
    return (
        <li className={`news__track-item news__track-item--${row.outcome || 'pending'}`}>
            <div className='news__track-info'>
                <b>
                    {row.currency} {row.title}
                </b>
                <span className='news__track-when'>{whenOf(row.time)}</span>
                <span className='news__track-call'>Predicted: {callText(row)}{row.level && row.level !== 'none' ? ` (${row.level})` : ''}</span>
                <span className='news__track-result'>
                    {row.outcome === 'hit' && <em className='is-hit'>Right</em>}
                    {row.outcome === 'miss' && <em className='is-miss'>Wrong</em>}
                    {row.outcome === 'wait' && <em>No call, not counted</em>}
                    {!row.outcome && <em>Waiting</em>}
                    {moved !== null && <> {row.currency} moved {pct(moved)} in 60 min</>}
                </span>
            </div>
            <TrackChart row={row} />
        </li>
    );
};

interface Reaction {
    dir: number; // 1 buy the currency, -1 sell it, 0 in line
    above: boolean;
    basis: string;
    move: number | null; // usual move in percent, 15 minutes after
}

/** The call the moment the real number is out: above or below the forecast, and what that usually did to the currency. */
const reactionFor = (e: NewsEvent): Reaction | null => {
    const a = numberOf(e.actual || '');
    const f = numberOf(e.forecast);
    if (a === null || f === null) return null;
    if (a === f) return { dir: 0, above: false, basis: 'In line with the forecast, so a quiet reaction is likely.', move: null };
    const above = a > f;
    const lifts = e.kind !== 'jobless';
    const bucket = e.learned ? (above ? e.learned.above : e.learned.below) : null;
    if (bucket && bucket.n >= 3) {
        const dir = bucket.up / bucket.n >= 0.5 ? 1 : -1;
        return {
            dir,
            above,
            basis: `${e.currency} got stronger in ${bucket.up} of ${bucket.n} past releases that came in ${above ? 'above' : 'below'} the forecast.`,
            move: Math.abs(bucket.avg15) || bucket.typical15 || null,
        };
    }
    const dir = above === lifts ? 1 : -1;
    return {
        dir,
        above,
        basis: `${above ? 'Above' : 'Below'} the forecast usually ${dir > 0 ? 'lifts' : 'weighs on'} ${e.currency}.`,
        move: e.learned && e.learned.all ? e.learned.all.typical15 || null : null,
    };
};

/** The "After release" pop-up (opens at its button): the call for each release of the last hours, as soon as MT5 has sent the number. */
const ReactionPop = ({ anchor, onClose, events, now }: { anchor: Anchor; onClose: () => void; events: NewsEvent[]; now: number }) => {
    useEffect(() => {
        const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);
    const list = events
        .filter(e => e.impact !== 'low' && e.time <= now && now - e.time <= 3 * 3600 && (e.actual || now - e.time <= 600))
        .sort((a, b) => b.time - a.time)
        .slice(0, 6);
    const narrow = typeof window !== 'undefined' && window.innerWidth < 700;
    const style: CSSProperties = narrow
        ? { top: 10, left: 10, right: 10, maxHeight: 'calc(100vh - 20px)' }
        : { top: anchor.top, right: Math.max(12, anchor.right), maxHeight: `calc(100vh - ${anchor.top + 14}px)` };
    return (
        <>
            <div className='news__track-back' onClick={onClose} aria-hidden='true' />
            <section className='news__track news__track--sm' style={style} role='dialog' aria-label='The call after the release'>
                <div className='news__track-head'>
                    <h3 className='news__card-title'>After release</h3>
                    <button type='button' className='news__track-x' onClick={onClose} aria-label='Close'>
                        &times;
                    </button>
                </div>
                {list.length === 0 && (
                    <p className='news__muted'>
                        Nothing was released in the last 3 hours. The call appears here the moment MT5 sends the real number.
                    </p>
                )}
                <ul className='news__react-list'>
                    {list.map(e => {
                        const r = e.actual ? reactionFor(e) : null;
                        const sp = surpriseOf(e);
                        const pairs = e.ai && e.ai.pairs ? e.ai.pairs : undefined;
                        return (
                            <li key={e.id} className='news__react-item'>
                                <div className='news__react-top'>
                                    <b className='news__cc' style={tint(e.currency)}>
                                        {e.currency}
                                    </b>
                                    <b className='news__react-name'>{e.title}</b>
                                    <span className='news__muted'>{ago(e.time, now)}</span>
                                </div>
                                {!e.actual && <p className='news__react-wait'>Waiting for the real number from MT5...</p>}
                                {e.actual && (
                                    <>
                                        <div className='news__react-nums'>
                                            <span>
                                                <small>Forecast</small> <b>{e.forecast || '-'}</b>
                                            </span>
                                            <span className={`news__actual news__actual--${sp ? sp.dir : 'flat'}`}>
                                                <small>Actual</small> <b>{e.actual}</b>
                                            </span>
                                            {e.actualAt && e.actualAt >= e.time && e.actualAt - e.time < 600 && (
                                                <span className='news__muted'>arrived {e.actualAt - e.time}s after the release time</span>
                                            )}
                                        </div>
                                        {r && (
                                            <>
                                                <div className={`news__react-call news__react-call--${r.dir > 0 ? 'up' : r.dir < 0 ? 'down' : 'flat'}`}>
                                                    {r.dir > 0 ? `${ARROW.up} BUY ${e.currency}` : r.dir < 0 ? `${ARROW.down} SELL ${e.currency}` : `${ARROW.flat} No surprise`}
                                                    {r.move ? <small> usually about {r.move.toFixed(2)}% in 15 min</small> : null}
                                                </div>
                                                <p className='news__predict-basis'>{r.basis}</p>
                                                {r.dir !== 0 && (
                                                    <ul className='news__predict-grid'>
                                                        {marketCalls(e.currency, r.dir, e.kind, pairs).map(c => (
                                                            <li key={c.name}>
                                                                <span>{c.name}</span>
                                                                <b className={`news__side news__side--${c.side.toLowerCase()}`}>{c.side}</b>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                )}
                                            </>
                                        )}
                                    </>
                                )}
                            </li>
                        );
                    })}
                </ul>
                <p className='news__track-note'>The first seconds after a release are fast and spreads are wide, so wait for the price to settle before you enter.</p>
            </section>
        </>
    );
};

type TrackTab = 'kind' | 'currency' | 'all';
type TrackSource = 'live' | 'backtest';
const SHOW_STEP = 24;

interface Anchor {
    top: number;
    right: number;
}

const TrackList = ({ list }: { list: TrackRow[] }) => {
    const [shown, setShown] = useState(SHOW_STEP);
    return (
        <>
            <ul className='news__track-list'>
                {list.slice(0, shown).map(r => (
                    <TrackItem key={r.id} row={r} />
                ))}
            </ul>
            {list.length > shown && (
                <button type='button' className='news__track-more' onClick={() => setShown(v => v + SHOW_STEP)}>
                    Show more ({list.length - shown} left)
                </button>
            )}
        </>
    );
};

/** The History pop-up (opens at the History button): every prediction, grouped, with a chart of how the price went after the news. */
const TrackRecord = ({ anchor, onClose }: { anchor: Anchor; onClose: () => void }) => {
    const [live, setLive] = useState<TrackRow[] | null>(null);
    const [past, setPast] = useState<TrackRow[]>([]);
    const [error, setError] = useState('');
    const [priceNote, setPriceNote] = useState('');
    const [tab, setTab] = useState<TrackTab>('kind');
    const [source, setSource] = useState<TrackSource | null>(null);
    const [openGroup, setOpenGroup] = useState<string | null>(null);

    useEffect(() => {
        const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const res = await fetch('/api/news?history=1');
                const body = await res.json().catch(() => null);
                if (!res.ok || !body) throw new Error((body && body.error) || 'The track record could not be loaded.');
                if (alive) {
                    setLive((body.rows || []) as TrackRow[]);
                    setPast((body.backtest || []) as TrackRow[]);
                    setPriceNote(typeof body.note === 'string' ? body.note : '');
                }
            } catch (e) {
                if (alive) setError(e instanceof Error ? e.message : 'The track record could not be loaded.');
            }
        })();
        return () => {
            alive = false;
        };
    }, []);

    const liveScored = (live || []).filter(r => r.outcome === 'hit' || r.outcome === 'miss').length;
    const active: TrackSource = source || (liveScored > 0 ? 'live' : past.length > 0 ? 'backtest' : 'live');
    const rows = active === 'live' ? live : past;

    const scored = (rows || []).filter(r => r.outcome === 'hit' || r.outcome === 'miss');
    const hits = scored.filter(r => r.outcome === 'hit').length;
    const waiting = (rows || []).filter(r => !r.outcome).length;

    const groups = useMemo(() => {
        const map = new Map<string, TrackRow[]>();
        (rows || []).forEach(r => {
            const key = tab === 'kind' ? KIND_LABEL[r.kind] || KIND_LABEL.other : r.currency;
            if (!map.has(key)) map.set(key, []);
            map.get(key)!.push(r);
        });
        return Array.from(map.entries())
            .map(([name, list]) => {
                const sc = list.filter(r => r.outcome === 'hit' || r.outcome === 'miss');
                const ok = sc.filter(r => r.outcome === 'hit').length;
                return { name, list, scored: sc.length, ok };
            })
            .sort((a, b) => b.scored - a.scored || a.name.localeCompare(b.name));
    }, [rows, tab]);

    const narrow = typeof window !== 'undefined' && window.innerWidth < 700;
    const style: CSSProperties = narrow
        ? { top: 10, left: 10, right: 10, maxHeight: 'calc(100vh - 20px)' }
        : { top: anchor.top, right: Math.max(12, anchor.right), maxHeight: `calc(100vh - ${anchor.top + 14}px)` };

    return (
        <>
            <div className='news__track-back' onClick={onClose} aria-hidden='true' />
            <section className='news__track' style={style} role='dialog' aria-label='Track record of the predictions'>
                <div className='news__track-head'>
                    <h3 className='news__card-title'>History</h3>
                    {rows && scored.length > 0 && (
                        <span className='news__track-total'>
                            Right in <b>{hits}</b> of <b>{scored.length}</b> calls ({Math.round((hits / scored.length) * 100)}%)
                        </span>
                    )}
                    {waiting > 0 && <span className='news__track-wait'>{waiting} waiting for their release</span>}
                    <button type='button' className='news__track-x' onClick={onClose} aria-label='Close'>
                        &times;
                    </button>
                </div>
                <div className='news__track-tabs' role='tablist'>
                    {([['live', `Live (${(live || []).length})`], ['backtest', `Back-test (${past.length})`]] as Array<[TrackSource, string]>).map(([k, label]) => (
                        <button key={k} type='button' role='tab' aria-selected={active === k} className={`news__track-src${active === k ? ' is-on' : ''}`} onClick={() => setSource(k)}>
                            {label}
                        </button>
                    ))}
                    <span className='news__track-gap' />
                    {([['kind', 'By release'], ['currency', 'By currency'], ['all', 'Newest first']] as Array<[TrackTab, string]>).map(([k, label]) => (
                        <button key={k} type='button' role='tab' aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>
                            {label}
                        </button>
                    ))}
                </div>
                {active === 'backtest' && (
                    <p className='news__track-note'>
                        Past releases from your MT5 history. Each call was made using only the releases before it, then compared with what the price did.
                    </p>
                )}
                {error && <p className='news__muted'>{error}</p>}
                {active === 'live' && waiting > 0 && (
                    <p className='news__track-note'>
                        {priceNote
                            ? `The price for the finished releases could not be read yet (${priceNote}). It will try again when you open this.`
                            : 'Releases that are finished show their result about 65 minutes after they came out.'}
                    </p>
                )}
                {!error && !live && <p className='news__muted'>Loading...</p>}
                {rows && rows.length === 0 && (
                    <p className='news__muted'>
                        {active === 'live'
                            ? 'Nothing here yet. Each live prediction is saved before its release and checked against the real price about an hour after it.'
                            : 'No back-test yet.'}
                    </p>
                )}
                {rows && rows.length > 0 && tab === 'all' && <TrackList key={active} list={rows} />}
                {rows && rows.length > 0 && tab !== 'all' && (
                    <div className='news__track-groups'>
                        {groups.map(g => {
                            const share = g.scored ? g.ok / g.scored : 0;
                            const id = `${active}:${tab}:${g.name}`;
                            const isOpen = openGroup === id;
                            return (
                                <div key={g.name} className={`news__track-group${isOpen ? ' is-open' : ''}`}>
                                    <button type='button' className='news__track-gh' aria-expanded={isOpen} onClick={() => setOpenGroup(isOpen ? null : id)}>
                                        <span className='news__track-gname'>{g.name}</span>
                                        <span className='news__track-bar' aria-hidden='true'>
                                            <i style={{ width: `${Math.round(share * 100)}%` }} />
                                        </span>
                                        <span className='news__track-gscore'>{g.scored ? `${g.ok} of ${g.scored} right` : 'no result yet'}</span>
                                        <span className='news__chev' aria-hidden='true' />
                                    </button>
                                    {isOpen && <TrackList list={g.list} />}
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>
        </>
    );
};

/** Tiles share the row evenly; the last row's tiles grow to fill it. */
const weekStyle = (cols: number): CSSProperties => ({ ['--tile-basis' as string]: `calc((100% - ${(cols - 1) * 8}px) / ${cols} - 0.5px)` });

const News = () => {
    const [data, setData] = useState<NewsReply | null>(null);
    const [error, setError] = useState('');
    const [impact, setImpact] = useState<ImpactFilter>('high');
    const [currency, setCurrency] = useState('ALL');
    const [open, setOpen] = useState<string | null>(null);
    const [histAnchor, setHistAnchor] = useState<Anchor | null>(null);
    const [reactAnchor, setReactAnchor] = useState<Anchor | null>(null);
    const closeReact = useCallback(() => setReactAnchor(null), []);
    const [posts, setPosts] = useState<Post[]>([]);
    // the page scrolls inside its own box: make the box end exactly at the bottom of the window, so the last cards can be reached
    const rootRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        const fit = () => {
            const el = rootRef.current;
            if (!el) return;
            const h = Math.floor(window.innerHeight - Math.max(0, el.getBoundingClientRect().top));
            if (h > 240) el.style.height = `${h}px`;
        };
        fit();
        const later = window.setTimeout(fit, 500);
        window.addEventListener('resize', fit);
        window.addEventListener('orientationchange', fit);
        return () => {
            window.clearTimeout(later);
            window.removeEventListener('resize', fit);
            window.removeEventListener('orientationchange', fit);
        };
    }, []);
    const closeHistory = useCallback(() => setHistAnchor(null), []);
    const showHistory = histAnchor !== null;
    const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
    const stacked = useStacked();
    const recentRelease = !!data && data.events.some(e => e.impact !== 'low' && e.time <= now && now - e.time <= 2 * 3600 && (e.actual || now - e.time <= 600));
    const weekRef = useRef<HTMLDivElement>(null);
    const [boxWidth, setBoxWidth] = useState(0);

    const load = useCallback(async (fresh?: unknown) => {
        setError('');
        try {
            const res = await fetch(fresh === true ? `/api/news?t=${Date.now()}` : '/api/news');
            const body = await res.json().catch(() => null);
            if (!res.ok || !body) throw new Error((body && body.error) || 'The news could not be loaded.');
            setData(body as NewsReply);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'The news could not be loaded.');
        }
    }, []);

    // Trump's public posts, checked every minute while the page is in view (everybody sees them at the same time)
    useEffect(() => {
        let alive = true;
        const readPosts = async () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            try {
                const res = await fetch('/api/news?posts=1');
                const body = await res.json().catch(() => null);
                if (alive && res.ok && body && Array.isArray(body.posts)) setPosts(body.posts as Post[]);
            } catch (e) {
                /* the posts are a bonus: a failed read changes nothing */
            }
        };
        readPosts();
        const t = setInterval(readPosts, 60 * 1000);
        return () => {
            alive = false;
            clearInterval(t);
        };
    }, []);

    useEffect(() => {
        load();
        const refresh = setInterval(load, 60 * 1000);
        const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
        return () => {
            clearInterval(refresh);
            clearInterval(tick);
        };
    }, [load]);

    // around a release the page looks every 5 seconds, so the real number shows as soon as MT5 has sent it
    const hotRef = useRef(false);
    useEffect(() => {
        hotRef.current = !!data && data.events.some(e => e.impact !== 'low' && e.time - now <= 60 && now - e.time <= 600 && !e.actual);
    }, [data, now]);
    useEffect(() => {
        const t = setInterval(() => {
            if (hotRef.current && !(typeof document !== 'undefined' && document.hidden)) load(true);
        }, 5000);
        return () => clearInterval(t);
    }, [load]);

    useEffect(() => {
        const el = weekRef.current;
        if (!el) return undefined;
        const read = () => setBoxWidth(el.clientWidth);
        read();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', read);
            return () => window.removeEventListener('resize', read);
        }
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    });

    const currencies = useMemo(() => {
        const set = new Set<string>();
        (data?.events || []).forEach(e => set.add(e.currency));
        return ['ALL', ...Array.from(set).sort()];
    }, [data]);

    // the big cards follow the next high-impact release (or the one that just came out)
    const hero = useMemo(() => {
        const highs = (data?.events || []).filter(e => e.impact === 'high' && e.time > now - LIVE_WINDOW);
        return highs.length ? groupReleases(highs.filter(e => e.time === highs[0].time && e.currency === highs[0].currency))[0] : null;
    }, [data, now]);

    const days = useMemo(() => {
        const rows = (data?.events || []).filter(
            e =>
                (impact === 'all' || e.impact === 'high' || (impact === 'medium' && e.impact === 'medium')) &&
                (currency === 'ALL' || e.currency === currency)
        );
        const groups: Array<{ label: string; releases: Release[] }> = [];
        groupReleases(rows).forEach(r => {
            const label = dayLabel(r.time);
            const last = groups[groups.length - 1];
            if (last && last.label === label) last.releases.push(r);
            else groups.push({ label, releases: [r] });
        });
        return groups;
    }, [data, impact, currency]);

    const openRelease = useMemo(() => {
        if (!open) return null;
        return groupReleases(data?.events || []).find(r => r.key === open) || null;
    }, [data, open]);

    const upNext = useMemo(
        () =>
            groupReleases((data?.events || []).filter(e => e.impact === 'high' && e.time > now))
                .filter(r => !hero || r.key !== hero.key)
                .slice(0, 6),
        [data, now, hero]
    );

    // other numbers about the same subject this week (same currency), shown as small panels that open the pop-up
    const related = useMemo(() => {
        if (!hero || !data) return [];
        const g = GROUP[hero.events[0].kind || ''];
        if (!g) return [];
        const mine = new Set(hero.events.map(e => e.id));
        const all = groupReleases(data.events);
        const out: Array<{ key: string; e: NewsEvent }> = [];
        for (const e of data.events) {
            if (e.currency !== hero.currency || mine.has(e.id) || e.impact === 'low' || GROUP[e.kind || ''] !== g) continue;
            const r = all.find(x => x.events.some(y => y.id === e.id));
            if (r) out.push({ key: r.key, e });
        }
        return out.slice(0, 4);
    }, [data, hero]);

    const heroHeads = hero ? headlineMood(data ? data.headlines : undefined, hero.currency).top : [];
    const heroDelta = hero ? hero.time - now : 0;
    const heroLive = !!hero && heroDelta <= 0;
    const heroNote = hero ? hero.events.find(e => e.ai)?.ai : undefined;
    const heroHistory = hero ? historyLines(hero.events.find(e => e.learned) || hero.events[0]) : [];
    const heroEvent = hero ? hero.events.find(e => e.forecast) || hero.events[0] : undefined;
    const direction = directionFor(heroEvent);
    const clock = clockOf(now);
    const progress = hero && heroDelta > 0 ? Math.max(0, Math.min(1, 1 - heroDelta / 86400)) : 1;

    return (
        <div className='news' ref={rootRef}>
            <div className='news__bg' aria-hidden='true'>
                <i />
                <i />
                <i />
                <u />
            </div>
            <header className='news__head'>
                <div className='news__head-text'>
                    <h2 className='news__title'>News</h2>
                    <p className='news__sub'>Economic releases that move currencies.</p>
                </div>
                <ul className='news__sessions' aria-label='Market sessions'>
                    {SESSIONS.map(x => {
                        const on = sessionOpen(x.tz, now);
                        return (
                            <li key={x.name} className={on ? 'is-open' : ''} title={`${x.name}: ${on ? 'open' : 'closed'} (8:00 to 17:00 local time)`}>
                                <i />
                                {x.name}
                            </li>
                        );
                    })}
                </ul>
                <div className='news__now' role='timer' aria-label='Current time'>
                    <b className='news__now-time'>{clock.time}</b>
                    <span className='news__now-meta'>
                        {clock.date} · {clock.zone} · GMT {clock.gmt}
                    </span>
                </div>
            </header>

            {error && <div className='news__notice'>{error}</div>}
            {data && data.feed.startsWith('unavailable') && (
                <div className='news__notice'>
                    The calendar is not answering right now ({data.feed}). Please try again in a few minutes.
                </div>
            )}

            {hero ? (
                <section className='news__cards' aria-label='Next big release'>
                    <article className='news__card news__card--clock'>
                        <h3 className='news__card-title'>{heroLive ? 'Just released' : 'Next big release'}</h3>
                        <div className='news__name'>
                            <span className='news__ccy' style={tint(hero.currency)}>{hero.currency}</span>
                            {hero.events.length === 1 ? hero.events[0].title : `${hero.events.length} numbers`}
                        </div>
                        <div className='news__when'>
                            {dayLabel(hero.time)} at {timeLabel(hero.time)} ({gmtLabel(hero.time)})
                        </div>
                        <div className={`news__clock${heroLive ? ' news__clock--live' : ''}`} role='timer'>
                            {heroLive && <span className='news__sign'>+</span>}
                            {parts(heroDelta).map(p => (
                                <span key={p.l} className='news__unit'>
                                    <b>{p.v}</b>
                                    <small>{p.l}</small>
                                </span>
                            ))}
                        </div>
                        <div className='news__rail' aria-hidden='true'>
                            <span style={{ width: `${progress * 100}%` }} />
                        </div>
                        <HeroFill heads={heroHeads} upNext={upNext} now={now} currency={hero.currency} stacked={stacked} onOpen={setOpen} />
                        {heroLive ? (
                            <p className='news__hint'>
                                The numbers are out. Prices move fast and spreads are wide right now.
                            </p>
                        ) : (
                            <p className='news__note'>
                                Smart Money alerts on {hero.currency} markets are held around this release.
                            </p>
                        )}
                    </article>

                    <article className='news__card'>
                        <h3 className='news__card-title'>What is expected</h3>
                        <ul className='news__expect'>
                            {hero.events.map(e => {
                                const x = expectation(e);
                                const cells = trendCells(e);
                                return (
                                    <li key={e.id}>
                                        <div className='news__expect-top'>
                                            <span className='news__expect-name'>{e.title}</span>
                                            <span className={`news__expect-text news__expect-text--${x.dir}`}>
                                                {ARROW[x.dir]} {x.text}
                                            </span>
                                        </div>
                                        <div className='news__trend'>
                                            {cells.map(c => (
                                                <span key={c.label} className={c.expected ? 'is-expected' : ''}>
                                                    <small>{c.label}</small>
                                                    <b>{c.value}</b>
                                                </span>
                                            ))}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                        {related.length > 0 && (
                            <div className='news__related'>
                                <small>Related numbers · {hero.currency}</small>
                                <div className='news__related-grid'>
                                    {related.map(({ key, e }) => (
                                        <button key={e.id} type='button' className='news__sub-panel' onClick={() => setOpen(key)}>
                                            <span className='news__sub-when'>
                                                {shortDay(e.time)} · {timeLabel(e.time)}
                                            </span>
                                            <span className='news__sub-name'>{e.title}</span>
                                            <span className='news__sub-nums'>
                                                {e.previous || '-'} {ARROW[expectation(e).dir]} {e.forecast || '-'}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        <div className='news__pin'>
                            {heroHistory.length > 0 && (
                                <div className='news__history'>
                                    <strong>What history says</strong>
                                    {heroHistory.map(h => (
                                        <div key={h.tag} className='news__history-row'>
                                            <span>{h.tag}</span>
                                            <span className={`news__history-${h.tone}`}>{h.text}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {heroNote && heroNote.why && (
                                <p className='news__why'>
                                    <strong>What it is.</strong> {heroNote.why}
                                </p>
                            )}
                        </div>
                    </article>

                    <article className='news__card'>
                        <div className='news__card-head'>
                            <h3 className='news__card-title'>Outlook</h3>
                            <button
                                type='button'
                                className={`news__hist-btn news__react-btn${reactAnchor ? ' is-on' : ''}${recentRelease ? ' is-live' : ''}`}
                                aria-expanded={reactAnchor !== null}
                                onClick={ev => {
                                    if (reactAnchor) return setReactAnchor(null);
                                    const r = ev.currentTarget.getBoundingClientRect();
                                    setHistAnchor(null);
                                    setReactAnchor({ top: Math.round(r.bottom + 8), right: Math.round(window.innerWidth - r.right) });
                                }}>
                                <i className='news__live-dot' aria-hidden='true' />
                                After release
                            </button>
                            <button type='button' className={`news__hist-btn${showHistory ? ' is-on' : ''}`} aria-expanded={showHistory} onClick={ev => {
                                    if (showHistory) return setHistAnchor(null);
                                    const r = ev.currentTarget.getBoundingClientRect();
                                    setReactAnchor(null);
                                    setHistAnchor({ top: Math.round(r.bottom + 8), right: Math.round(window.innerWidth - r.right) });
                                }}>
                                History
                                <span className='news__chev' aria-hidden='true' />
                            </button>
                        </div>
                        {heroNote ? (
                            <div className='news__outlook'>
                                <p className='news__lean'>{heroNote.lean}</p>
                                <div className='news__case news__case--up'>
                                    <span className='news__case-tag'>{ARROW.up} {heroNote.aboveLabel || 'Above forecast'}</span>
                                    <p>{heroNote.above}</p>
                                </div>
                                <div className='news__case news__case--down'>
                                    <span className='news__case-tag'>{ARROW.down} {heroNote.belowLabel || 'Below forecast'}</span>
                                    <p>{heroNote.below}</p>
                                </div>
                                {heroNote.pairs && heroNote.pairs.length > 0 && (
                                    <div className='news__pairs'>
                                        <small>Markets to watch</small>
                                        {heroNote.pairs.map(pr => (
                                            <span key={pr} className='news__pair'>
                                                {pr}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <p className='news__muted'>
                                The outlook appears here as soon as the forecast is published.
                            </p>
                        )}
                        <Prediction currency={hero.currency} direction={direction} kind={heroEvent ? heroEvent.kind : undefined} pairs={heroNote ? heroNote.pairs : undefined} />
                    </article>
                </section>
            ) : (
                data &&
                data.events.length > 0 && (
                    <div className='news__card news__card--wide'>
                        <h3 className='news__card-title'>Next big release</h3>
                        <p className='news__muted'>No high-impact release is left this week. Next week&apos;s calendar appears on Sunday.</p>
                    </div>
                )
            )}

            {histAnchor && <TrackRecord anchor={histAnchor} onClose={closeHistory} />}
            {reactAnchor && <ReactionPop anchor={reactAnchor} onClose={closeReact} events={data ? data.events : []} now={now} />}

            <div className='news__bar'>
                <h3 className='news__list-title'>This week</h3>
                <div className='news__controls'>
                    <div className='news__seg' role='group' aria-label='Impact'>
                        {(
                            [
                                ['high', 'High'],
                                ['medium', 'High + medium'],
                                ['all', 'All'],
                            ] as Array<[ImpactFilter, string]>
                        ).map(([key, label]) => (
                            <button
                                key={key}
                                type='button'
                                className={impact === key ? 'is-on' : ''}
                                aria-pressed={impact === key}
                                onClick={() => setImpact(key)}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    <select
                        className='news__select'
                        value={currency}
                        onChange={e => setCurrency(e.target.value)}
                        aria-label='Currency'
                    >
                        {currencies.map(c => (
                            <option key={c} value={c}>
                                {c === 'ALL' ? 'All currencies' : c}
                            </option>
                        ))}
                    </select>
                </div>
            </div>

            {data && data.events.length > 0 && days.length === 0 && (
                <div className='news__muted news__empty'>No releases match this filter.</div>
            )}

            <div
                className='news__week'
                ref={weekRef}
                style={boxWidth ? weekStyle(pickColumns(boxWidth, days.reduce((n, d) => n + d.releases.length, 0))) : undefined}
            >
                {days.flatMap(day => day.releases).map(r => {
                    const delta = r.time - now;
                    const first = r.events[0];
                    const live = delta <= 0 && delta > -LIVE_WINDOW;
                    const x = expectation(first);
                    return (
                        <button
                            key={r.key}
                            type='button'
                            className={`news__tile news__tile--${r.impact}${delta < -LIVE_WINDOW ? ' is-past' : ''}${live ? ' is-live' : ''}`}
                            onClick={() => setOpen(r.key)}
                        >
                            <span className='news__tile-top'>
                                <span className='news__tile-time'>
                                    {shortDay(r.time)} &middot; {timeLabel(r.time)}
                                </span>
                                <Bars impact={r.impact} />
                                <span className='news__tile-when'>
                                    {live ? 'Just released' : delta > 0 && delta < 172800 ? short(delta) : ''}
                                </span>
                            </span>
                            <span className='news__tile-name'>
                                <b className='news__cc' style={tint(r.currency)}>{r.currency}</b> {first.title}
                                {r.events.length > 1 && <em> +{r.events.length - 1}</em>}
                            </span>
                            <span className='news__tile-nums'>
                                {r.events.length > 1 ? (
                                    `${r.events.length} numbers`
                                ) : first.forecast || first.previous ? (
                                    <>
                                        {first.previous || '-'} <i className={`news__arrow news__arrow--${x.dir}`}>{ARROW[x.dir]}</i> {first.forecast || '-'}
                                        {first.actual && (
                                            <b className={`news__actual-tag news__actual-tag--${surpriseOf(first)?.dir || 'flat'}`} title={surpriseOf(first)?.text}>
                                                Actual {first.actual}
                                            </b>
                                        )}
                                    </>
                                ) : (
                                    x.text
                                )}
                            </span>
                        </button>
                    );
                })}
            </div>

            {posts.filter(p => currency === 'ALL' || p.tags.includes(currency)).length > 0 && (
                <section className='news__heads' aria-label='Trump posts'>
                    <h3 className='news__list-title' title='Public posts, read every minute. Everybody sees them at the same time. This is not early access.'>
                        Trump posts{currency !== 'ALL' ? ` · ${currency}` : ''}
                    </h3>
                    <div className='news__heads-grid'>
                        {posts
                            .filter(p => currency === 'ALL' || p.tags.includes(currency))
                            .slice(0, 6)
                            .map(p => (
                                <a key={p.id} className='news__head-card news__head-card--flat news__post' href={p.link || undefined} target='_blank' rel='noreferrer'>
                                    <span className='news__heads-text news__post-text'>{p.text}</span>
                                    {p.note && <span className='news__post-note'>{p.note}</span>}
                                    <span className='news__heads-meta'>
                                        {p.tags.slice(0, 3).map(t => (
                                            <b key={t} className='news__cc' style={tint(t)}>
                                                {t}
                                            </b>
                                        ))}
                                        {now - p.time < 600 && <b className='news__new'>New</b>}
                                        <span>
                                            {p.topics[0]} · {ago(p.time, now)}
                                        </span>
                                    </span>
                                </a>
                            ))}
                    </div>
                </section>
            )}

            {data && data.headlines && data.headlines.length > 0 && (
                <section className='news__heads' aria-label='Headlines'>
                    <h3
                        className='news__list-title'
                        title='The dot is a simple word-based mood: green is good news for that market, red is bad news.'
                    >
                        Headlines{currency !== 'ALL' ? ` · ${currency}` : ''}
                    </h3>
                    <div className='news__heads-grid'>
                        {data.headlines
                            .filter(h => currency === 'ALL' || h.tags.includes(currency))
                            .slice(0, 12)
                            .map(h => {
                                const mood = h.mood > 0 ? 'up' : h.mood < 0 ? 'down' : 'flat';
                                const inner = (
                                    <>
                                        <span className='news__heads-text'>{h.title}</span>
                                        <span className='news__heads-meta'>
                                            {h.tags.slice(0, 2).map(t => (
                                                <b key={t} className='news__cc' style={tint(t)}>
                                                    {t}
                                                </b>
                                            ))}
                                            <span>
                                                {h.src} · {ago(h.time, now)}
                                            </span>
                                        </span>
                                    </>
                                );
                                return h.link ? (
                                    <a key={h.title + h.time} className={`news__head-card news__head-card--${mood}`} href={h.link} target='_blank' rel='noreferrer'>
                                        {inner}
                                    </a>
                                ) : (
                                    <div key={h.title + h.time} className={`news__head-card news__head-card--${mood}`}>
                                        {inner}
                                    </div>
                                );
                            })}
                    </div>
                </section>
            )}

            {openRelease && <ReleaseModal release={openRelease} now={now} headlines={data ? data.headlines : undefined} onClose={() => setOpen(null)} />}

        </div>
    );
};

export default News;
