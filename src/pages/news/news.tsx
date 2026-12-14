import { useCallback, useEffect, useMemo, useState } from 'react';
import './news.scss';

/**
 * News: this week's economic calendar (the free ForexFactory feed, read by /api/news) with a short AI note
 * for each high-impact event: what the forecast says and what usually happens if the real number is above
 * or below it. The AI note is a guide, never a promise: nobody knows the number before it is released.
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

const IMPACTS = [
    { key: 'high', label: 'High only' },
    { key: 'medium', label: 'High + medium' },
    { key: 'all', label: 'All' },
] as const;

const dayLabel = (sec: number) =>
    new Date(sec * 1000).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
const timeLabel = (sec: number) => new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const countdown = (delta: number) => {
    const abs = Math.abs(delta);
    const h = Math.floor(abs / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const s = abs % 60;
    const text = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
    return delta >= 0 ? `in ${text}` : `${text} ago`;
};

const News = () => {
    const [data, setData] = useState<NewsReply | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [impact, setImpact] = useState<(typeof IMPACTS)[number]['key']>('high');
    const [currency, setCurrency] = useState('ALL');
    const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await fetch('/api/news');
            const body = await res.json().catch(() => null);
            if (!res.ok || !body) throw new Error((body && body.error) || 'The news could not be loaded.');
            setData(body as NewsReply);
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

    const days = useMemo(() => {
        const rows = (data?.events || []).filter(
            e =>
                (impact === 'all' || e.impact === 'high' || (impact === 'medium' && e.impact === 'medium')) &&
                (currency === 'ALL' || e.currency === currency)
        );
        const groups: Array<{ label: string; rows: NewsEvent[] }> = [];
        rows.forEach(e => {
            const label = dayLabel(e.time);
            const last = groups[groups.length - 1];
            if (last && last.label === label) last.rows.push(e);
            else groups.push({ label, rows: [e] });
        });
        return groups;
    }, [data, impact, currency]);

    const next = useMemo(
        () => (data?.events || []).find(e => e.impact === 'high' && e.time > now) || null,
        [data, now]
    );

    return (
        <div className='news'>
            <div className='news__head'>
                <div>
                    <h2 className='news__title'>Economic news</h2>
                    <p className='news__sub'>
                        This week&apos;s calendar. Times are in your own time zone. The AI note explains what the
                        forecast says and what usually happens if the number beats or misses it.
                    </p>
                </div>
                <button type='button' className='news__refresh' onClick={load} disabled={loading}>
                    {loading ? 'Loading...' : 'Refresh'}
                </button>
            </div>

            {next && (
                <div className='news__next'>
                    Next big event: <strong>{next.currency} {next.title}</strong> at {timeLabel(next.time)} (
                    {countdown(next.time - now)})
                </div>
            )}

            <div className='news__filters'>
                <div className='news__chips'>
                    {IMPACTS.map(i => (
                        <button
                            key={i.key}
                            type='button'
                            className={`news__chip${impact === i.key ? ' news__chip--on' : ''}`}
                            onClick={() => setImpact(i.key)}
                        >
                            {i.label}
                        </button>
                    ))}
                </div>
                <div className='news__chips'>
                    {currencies.map(c => (
                        <button
                            key={c}
                            type='button'
                            className={`news__chip${currency === c ? ' news__chip--on' : ''}`}
                            onClick={() => setCurrency(c)}
                        >
                            {c === 'ALL' ? 'All currencies' : c}
                        </button>
                    ))}
                </div>
            </div>

            {error && <div className='news__error'>{error}</div>}
            {data && data.feed.startsWith('unavailable') && (
                <div className='news__error'>The calendar feed is not answering right now ({data.feed}). Try again in a few minutes.</div>
            )}
            {data && data.events.length > 0 && days.length === 0 && (
                <div className='news__empty'>No events match this filter.</div>
            )}

            {days.map(day => (
                <section key={day.label} className='news__day'>
                    <h3 className='news__day-title'>{day.label}</h3>
                    {day.rows.map(e => {
                        const delta = e.time - now;
                        const live = delta <= 0 && delta > -1800;
                        return (
                            <article key={e.id} className={`news__row news__row--${e.impact}${delta < -1800 ? ' news__row--past' : ''}`}>
                                <div className='news__line'>
                                    <span className='news__time'>{timeLabel(e.time)}</span>
                                    <span className={`news__dot news__dot--${e.impact}`} title={`${e.impact} impact`} />
                                    <span className='news__cur'>{e.currency}</span>
                                    <span className='news__name'>{e.title}</span>
                                    <span className='news__nums'>
                                        <span>Forecast <strong>{e.forecast || '-'}</strong></span>
                                        <span>Previous <strong>{e.previous || '-'}</strong></span>
                                    </span>
                                    <span className={`news__when${live ? ' news__when--live' : ''}`}>
                                        {delta > 0 && delta < 86400 ? countdown(delta) : live ? 'just released' : ''}
                                    </span>
                                </div>
                                {e.ai && (
                                    <div className='news__ai'>
                                        <div><strong>What the forecast says:</strong> {e.ai.lean}</div>
                                        <div><strong>If it comes out above the forecast:</strong> {e.ai.above}</div>
                                        <div><strong>If it comes out below the forecast:</strong> {e.ai.below}</div>
                                        <div className='news__tip'>{e.ai.tip}</div>
                                    </div>
                                )}
                            </article>
                        );
                    })}
                </section>
            ))}

            <p className='news__foot'>
                The AI notes are a guide and can be wrong. Nobody knows the number before it is released, and prices
                jump and spreads widen in the first minutes. Calendar data: ForexFactory.
                {data && data.ai.startsWith('off') ? ' AI notes are switched off (no AI key set).' : ''}
            </p>
        </div>
    );
};

export default News;
