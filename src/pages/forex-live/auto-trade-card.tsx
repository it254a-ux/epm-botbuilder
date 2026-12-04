import { useCallback, useEffect, useState } from 'react';
import { getActiveLoginId, getAuthInfo, getDerivAccounts } from '@/external/deriv-core';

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

interface Acc {
    id: string;
    type: string;
    currency: string;
}
const accountList = (): Acc[] => {
    try {
        return (getDerivAccounts() || []).map(a => ({ id: a.account_id, type: a.account_type, currency: a.currency }));
    } catch {
        return [];
    }
};

const credentials = (accountId?: string) => {
    try {
        const a = getAuthInfo();
        const id = accountId || getActiveLoginId();
        if (!a || !id) return null;
        return { accessToken: a.access_token, refreshToken: a.refresh_token, expiresAt: a.expires_at, accountId: id, clientId: process.env.NEXT_PUBLIC_DERIV_APP_ID || '' };
    } catch {
        return null;
    }
};

async function call(accountId: string, action: string, extra: Record<string, unknown> = {}): Promise<Status> {
    const c = credentials(accountId);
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
    const accounts = accountList();
    const [account, setAccount] = useState<string>(() => {
        try { return getActiveLoginId() || accountList()[0]?.id || ''; } catch { return ''; }
    });
    const picked = accounts.find(a => a.id === account);

    const refresh = useCallback(async () => {
        if (!account || !credentials(account)) return;
        try {
            const s = await call(account, 'status');
            setStatus(s);
            if (s.settings) setForm(f => (busy ? f : { ...DEFAULT, ...s.settings }));
            setError('');
        } catch (e) {
            setError((e as Error).message);
        }
    }, [busy, account]);

    useEffect(() => {
        if (!signedIn) return;
        refresh();
        const t = setInterval(refresh, 30000);
        return () => clearInterval(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signedIn, account]);

    const on = !!status?.enabled;

    const toggle = async () => {
        setBusy(true);
        setError('');
        try {
            if (!on && picked?.type === 'real' && !window.confirm(`Turn on auto-trade on your REAL account ${picked.id}? It will open real-money trades on every priority signal, up to ${form.maxPerDay} a day with ${form.stake} ${currency || '$'} each.`)) {
                setBusy(false);
                return;
            }
            setStatus(await call(account, on ? 'disable' : 'save', on ? {} : { enabled: true, settings: form }));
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
            setStatus(await call(account, 'save', { enabled: on, settings: form }));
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
                        Trades the priority markets for you, even when this page is closed. Most you lose: ¾ of the stake. Profit locks as it climbs. Trades 03:00–19:00 Kenya time (it skips the evening).
                    </small>
                </div>
                <button type='button' className={`fl-auto__switch${on ? ' is-on' : ''}`} disabled={!signedIn || busy || !account} onClick={toggle} aria-pressed={on} aria-label='Auto-trade on or off'>
                    <span />
                </button>
            </div>
            {!signedIn && <p className='fl-auto__note'>Sign in to use it.</p>}
            {signedIn && accounts.length > 0 && (
                <label className='fl-auto__acc'>
                    <span>Trade on account</span>
                    <select value={account} disabled={on || busy} onChange={e => { setStatus(null); setAccount(e.target.value); }}>
                        {accounts.map(a => (
                            <option key={a.id} value={a.id}>
                                {a.type === 'real' ? 'Real' : 'Demo'} · {a.id} · {a.currency}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {on && <p className='fl-auto__note'>To change the account, switch it off first.</p>}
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
