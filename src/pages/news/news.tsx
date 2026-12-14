import { useCallback, useEffect, useMemo, useState } from 'react';
import './news.scss';

/**
 * News: this week's economic calendar (the free ForexFactory feed, read by /api/news).
 * Three cards for the next big release: a live countdown, what is expected (previous -> forecast), and the
 * AI outlook (what usually happens if the real number is above or below the forecast).
 * Below them, the week as a list; a row opens to show every number of that release.
 * The AI outlook is a guide, never a promise: nobody knows the number before it is released.
 */
interface AiNote {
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

const News = () => {
    const [data, setData] = useState<NewsReply | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [loadedAt, setLoadedAt] = useState(0);
    const [impact, setImpact] = useState<ImpactFilter>('high');
    const [currency, setCurrency] = useState('ALL');
    const [open, setOpen] = useState<string | null>(null);
    const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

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
                    </article>

                    <article className='news__card'>
                        <h3 className='news__card-title'>Outlook</h3>
                        {heroNote ? (
                            <div className='news__outlook'>
                                <p className='news__lean'>{heroNote.lean}</p>
                                <div className='news__case news__case--up'>
                                    <span className='news__case-tag'>{ARROW.up} Above forecast</span>
                                    <p>{heroNote.above}</p>
                                </div>
                                <div className='news__case news__case--down'>
                                    <span className='news__case-tag'>{ARROW.down} Below forecast</span>
                                    <p>{heroNote.below}</p>
                                </div>
                                <p className='news__tip'>{heroNote.tip}</p>
                            </div>
                        ) : (
                            <p className='news__muted'>
                                {data && data.ai.startsWith('off')
                                    ? 'The outlook is switched off.'
                                    : 'The outlook appears here as soon as the forecast is published.'}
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

            {days.map(day => (
                <section key={day.label} className='news__day'>
                    <h4 className='news__day-title'>{day.label}</h4>
                    <div className='news__list'>
                        {day.releases.map(r => {
                            const delta = r.time - now;
                            const isOpen = open === r.key;
                            const first = r.events[0];
                            return (
                                <div key={r.key} className={`news__item${delta < -LIVE_WINDOW ? ' is-past' : ''}`}>
                                    <button
                                        type='button'
                                        className='news__row'
                                        aria-expanded={isOpen}
                                        onClick={() => setOpen(isOpen ? null : r.key)}
                                    >
                                        <span className='news__row-time'>{timeLabel(r.time)}</span>
                                        <Bars impact={r.impact} />
                                        <span className='news__row-ccy'>{r.currency}</span>
                                        <span className='news__row-name'>
                                            {first.title}
                                            {r.events.length > 1 && <em> +{r.events.length - 1} more</em>}
                                        </span>
                                        <span className='news__row-nums'>
                                            {r.events.length === 1 ? `${first.previous || '-'} ${ARROW[expectation(first).dir]} ${first.forecast || '-'}` : ''}
                                        </span>
                                        <span className={`news__row-when${delta <= 0 && delta > -LIVE_WINDOW ? ' is-live' : ''}`}>
                                            {delta <= 0 && delta > -LIVE_WINDOW ? 'Just released' : delta > 0 && delta < 172800 ? short(delta) : ''}
                                        </span>
                                    </button>
                                    {isOpen && (
                                        <div className='news__more'>
                                            {r.events.map(e => {
                                                const x = expectation(e);
                                                return (
                                                    <div key={e.id} className='news__more-event'>
                                                        <div className='news__more-head'>
                                                            <strong>{e.title}</strong>
                                                            <span>
                                                                Previous <b>{e.previous || '-'}</b>
                                                                <span className={`news__arrow news__arrow--${x.dir}`}> {ARROW[x.dir]} </span>
                                                                Forecast <b>{e.forecast || '-'}</b>
                                                            </span>
                                                        </div>
                                                        {e.ai ? (
                                                            <div className='news__more-ai'>
                                                                <p>{e.ai.lean}</p>
                                                                <p><span className='news__up'>{ARROW.up} Above:</span> {e.ai.above}</p>
                                                                <p><span className='news__down'>{ARROW.down} Below:</span> {e.ai.below}</p>
                                                                <p className='news__tip'>{e.ai.tip}</p>
                                                            </div>
                                                        ) : (
                                                            <p className='news__muted'>{x.text}.</p>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            ))}

            <p className='news__foot'>
                The outlook is a guide and can be wrong. Nobody knows the number before it is released, and prices jump
                and spreads widen in the first minutes. Calendar data: ForexFactory.
            </p>
        </div>
    );
};

export default News;
