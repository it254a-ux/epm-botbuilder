import { useCallback, useEffect, useState } from 'react';
import { getAccountType, getActiveLoginId, getAuthInfo } from '@/external/deriv-core';

/**
 * Auto-trade on priority signals (free for now). The switch asks the server to open a trade on every priority-market signal with the
 * Deriv account used on this page, even when the page is closed. Demo accounts only for now. The server keeps the login encrypted.
 */
interface Settings {
    stake: number;
    maxPerDay: number;
    maxLosses: number;
    maxOpen: number;
    room: number;
}
interface Trade {
    id: number;
    name: string;
    side: string;
    status: string;
    profit: number | null;
    lock: number | null;
}
interface Status {
    enabled: boolean;
    settings: Settings;
    tradesToday?: number;
    lossStreak?: number;
    note?: string;
    trades?: Trade[];
}

const DEFAULT: Settings = { stake: 1, maxPerDay: 10, maxLosses: 3, maxOpen: 2, room: 0.15 };

const credentials = () => {
    try {
        const a = getAuthInfo();
        const id = getActiveLoginId();
        if (!a || !id) return null;
        return { accessToken: a.access_token, refreshToken: a.refresh_token, expiresAt: a.expires_at, accountId: id, clientId: process.env.NEXT_PUBLIC_DERIV_APP_ID || '' };
    } catch {
        return null;
    }
};

async function call(action: string, extra: Record<string, unknown> = {}): Promise<Status> {
    const c = credentials();
    if (!c) throw new Error('Sign in first.');
    const res = await fetch('/api/auto-trade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...c, ...extra }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Something went wrong. Try again.');
    return body as Status;
}

const AutoTradeCard = ({ currency, signedIn }: { currency: string; signedIn: boolean }) => {
    const [status, setStatus] = useState<Status | null>(null);
    const [form, setForm] = useState<Settings>(DEFAULT);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [open, setOpen] = useState(false);
    const isDemo = (() => {
        try { return getAccountType() !== 'real'; } catch { return true; }
    })();

    const refresh = useCallback(async () => {
        if (!credentials()) return;
        try {
            const s = await call('status');
            setStatus(s);
            if (s.settings) setForm(f => (busy ? f : { ...DEFAULT, ...s.settings }));
            setError('');
        } catch (e) {
            setError((e as Error).message);
        }
    }, [busy]);

    useEffect(() => {
        if (!signedIn) return;
        refresh();
        const t = setInterval(refresh, 30000);
        return () => clearInterval(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signedIn]);

    const on = !!status?.enabled;

    const toggle = async () => {
        setBusy(true);
        setError('');
        try {
            setStatus(await call(on ? 'disable' : 'save', on ? {} : { enabled: true, settings: form }));
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const saveSettings = async () => {
        setBusy(true);
        setError('');
        try {
            setStatus(await call('save', { enabled: on, settings: form }));
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const field = (key: keyof Settings, label: string, step = 1) => (
        <label>
            <span>{label}</span>
            <input type='number' min='0' step={step} inputMode='decimal' value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: Number(e.target.value) }))} />
        </label>
    );

    return (
        <div className='fl-auto'>
            <div className='fl-auto__head'>
                <div>
                    <b>Auto-trade priority signals</b> <em>Free for now</em>
                    <small>
                        Trades the priority markets for you, even when this page is closed. Most you lose: ¾ of the stake. Profit locks as it climbs.
                    </small>
                </div>
                <button type='button' className={`fl-auto__switch${on ? ' is-on' : ''}`} disabled={!signedIn || busy || (!on && !isDemo)} onClick={toggle} aria-pressed={on} aria-label='Auto-trade on or off'>
                    <span />
                </button>
            </div>
            {!signedIn && <p className='fl-auto__note'>Sign in to use it.</p>}
            {signedIn && !isDemo && !on && <p className='fl-auto__note'>Demo accounts only for now. Switch to your demo account to turn it on.</p>}
            {error && <p className='fl-auto__err'>{error}</p>}
            {status?.note && <p className='fl-auto__note'>{status.note}</p>}
            {on && (
                <p className='fl-auto__note'>
                    ON · today {status?.tradesToday ?? 0}/{status?.settings?.maxPerDay ?? form.maxPerDay} trades · losses in a row {status?.lossStreak ?? 0}/{status?.settings?.maxLosses ?? form.maxLosses}
                </p>
            )}
            <button type='button' className='fl-auto__more' onClick={() => setOpen(o => !o)}>
                {open ? 'Hide settings' : 'Settings and trades'}
            </button>
            {open && (
                <div className='fl-auto__body'>
                    <div className='fl-auto__grid'>
                        {field('stake', `Stake (${currency || '$'})`, 0.01)}
                        {field('maxPerDay', 'Trades per day')}
                        {field('maxLosses', 'Stop after losses in a row')}
                        {field('maxOpen', 'Open at once')}
                        {field('room', 'Lock room (× stake)', 0.01)}
                    </div>
                    <button type='button' className='fl-auto__save' disabled={!signedIn || busy} onClick={saveSettings}>
                        Save settings
                    </button>
                    {(status?.trades || []).length ? (
                        <ul className='fl-auto__list'>
                            {(status?.trades || []).slice(0, 8).map(t => (
                                <li key={t.id}>
                                    {t.side} {t.name} · {t.status === 'open' ? 'open' : 'closed'}
                                    {t.profit !== null && t.profit !== undefined ? ` · ${t.profit >= 0 ? '+' : ''}${t.profit}` : ''}
                                    {t.status === 'open' && t.lock !== null && t.lock !== undefined ? ` · locked +${t.lock}×` : ''}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className='fl-auto__note'>No auto trades yet.</p>
                    )}
                </div>
            )}
        </div>
    );
};

export default AutoTradeCard;
