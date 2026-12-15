import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
    rules?: boolean;
    aboveLabel?: string;
    belowLabel?: string;
    lean: string;
    above: string;
    below: string;
    tip: string;
}
interface NewsEvent {
    id: string;
    title: string;
    currency: string;
    time: number;
    impact: 'high' | 'medium' | 'low';
    forecast: string;
    previous: string;
    ai?: AiNote;
}
interface NewsReply {
    events: NewsEvent[];
    feed: string;
    ai: string;
    now: number;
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
const ReleaseModal = ({ release, now, onClose }: { release: Release; now: number; onClose: () => void }) => {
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
                    <span className='news__ccy'>{release.currency}</span>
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
                                        <p className='news__tip'>{e.ai.tip}</p>
                                    </>
                                ) : (
                                    <p className='news__muted'>The outlook for this number appears here once it is ready.</p>
                                )}
                            </section>
                        );
                    })}
                </div>
                <p className='news__modal-foot'>
                    Smart Money alerts on {release.currency} markets are held around this release. The outlook is a guide
                    and can be wrong.
                </p>
            </div>
        </div>
    );
};

const News = () => {
    const [data, setData] = useState<NewsReply | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [loadedAt, setLoadedAt] = useState(0);
    const [impact, setImpact] = useState<ImpactFilter>('high');
    const [currency, setCurrency] = useState('ALL');
    const [open, setOpen] = useState<string | null>(null);
    const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
    const weekRef = useRef<HTMLDivElement>(null);
    const [boxWidth, setBoxWidth] = useState(0);

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await fetch('/api/news');
            const body = await res.json().catch(() => null);
            if (!res.ok || !body) throw new Error((body && body.error) || 'The news could not be loaded.');
            setData(body as NewsReply);
            setLoadedAt(Math.floor(Date.now() / 1000));
        } catch (e) {
            setError(e instanceof Error ? e.message : 'The news could not be loaded.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        load();
        const refresh = setInterval(load, 10 * 60 * 1000);
        const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
        return () => {
            clearInterval(refresh);
            clearInterval(tick);
        };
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
                .slice(0, 3),
        [data, now, hero]
    );

    const heroDelta = hero ? hero.time - now : 0;
    const heroLive = !!hero && heroDelta <= 0;
    const heroNote = hero ? hero.events.find(e => e.ai)?.ai : undefined;
    const progress = hero && heroDelta > 0 ? Math.max(0, Math.min(1, 1 - heroDelta / 86400)) : 1;

    return (
        <div className='news'>
            <header className='news__head'>
                <div>
                    <h2 className='news__title'>News</h2>
                    <p className='news__sub'>
                        The economic releases that move currencies, with what is expected. Times are in your own time
                        zone.
                    </p>
                </div>
                <div className='news__status'>
                    {loadedAt > 0 && <span>Updated {timeLabel(loadedAt)}</span>}
                    <button type='button' className='news__link' onClick={load} disabled={loading}>
                        {loading ? 'Updating...' : 'Refresh'}
                    </button>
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
                            <span className='news__ccy'>{hero.currency}</span>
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
                        {upNext.length > 0 && (
                            <ul className='news__upnext'>
                                {upNext.map(r => (
                                    <li key={r.key}>
                                        <button type='button' onClick={() => setOpen(r.key)}>
                                            <span className='news__upnext-time'>{timeLabel(r.time)}</span>
                                            <b>{r.currency}</b>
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
                                return (
                                    <li key={e.id}>
                                        <div className='news__expect-name'>{e.title}</div>
                                        <div className='news__expect-nums'>
                                            <span>
                                                <small>Previous</small>
                                                <b>{e.previous || '-'}</b>
                                            </span>
                                            <span className={`news__arrow news__arrow--${x.dir}`}>{ARROW[x.dir]}</span>
                                            <span>
                                                <small>Forecast</small>
                                                <b>{e.forecast || '-'}</b>
                                            </span>
                                        </div>
                                        <div className={`news__expect-text news__expect-text--${x.dir}`}>{x.text}</div>
                                    </li>
                                );
                            })}
                        </ul>
                        {heroNote && heroNote.why && (
                            <p className='news__why'>
                                <strong>What it is.</strong> {heroNote.why}
                            </p>
                        )}
                    </article>

                    <article className='news__card'>
                        <h3 className='news__card-title'>Outlook</h3>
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
                                <p className='news__tip'>{heroNote.tip}</p>
                            </div>
                        ) : (
                            <p className='news__muted'>
                                The outlook appears here as soon as the forecast is published.
                            </p>
                        )}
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
                style={boxWidth ? { gridTemplateColumns: `repeat(${pickColumns(boxWidth, days.reduce((n, d) => n + d.releases.length, 0))}, minmax(0, 1fr))` } : undefined}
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
                            className={`news__tile${delta < -LIVE_WINDOW ? ' is-past' : ''}${live ? ' is-live' : ''}`}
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
                                <b>{r.currency}</b> {first.title}
                                {r.events.length > 1 && <em> +{r.events.length - 1}</em>}
                            </span>
                            <span className='news__tile-nums'>
                                {r.events.length > 1 ? (
                                    `${r.events.length} numbers`
                                ) : first.forecast || first.previous ? (
                                    <>
                                        {first.previous || '-'} <i className={`news__arrow news__arrow--${x.dir}`}>{ARROW[x.dir]}</i> {first.forecast || '-'}
                                    </>
                                ) : (
                                    x.text
                                )}
                            </span>
                        </button>
                    );
                })}
            </div>

            {openRelease && <ReleaseModal release={openRelease} now={now} onClose={() => setOpen(null)} />}

            <p className='news__foot'>
                The outlook is a guide and can be wrong. Nobody knows the number before it is released, and prices jump
                and spreads widen in the first minutes. Calendar data: ForexFactory.
                {data && data.ai.startsWith('off') ? ' Outlooks follow standard rules (higher inflation, growth or jobs than forecast usually lifts a currency).' : ''}
            </p>
        </div>
    );
};

export default News;
