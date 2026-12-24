import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getActiveLoginId, getAuthInfo, getDerivAccounts } from '@/external/deriv-core';
import { useApiBase } from '@/hooks/useApiBase';
import { isDemoAccount } from '@/utils/account-helpers';
import { useForcedRealAccounts, useForcedRealEnabled } from '@/utils/forced-real-flag';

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
    groups: string[];
    markets?: string[];
    allDay?: boolean;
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
    lastSkip?: { at: number; name: string; side: string; why: string } | null;
    trades?: Trade[];
}

const DEFAULT: Settings = {
    stake: 1,
    maxPerDay: 10,
    maxLosses: 3,
    maxOpen: 2,
    room: 0,
    groups: ['indices'],
    allDay: false,
};

// The market groups to tick (titles only).
const GROUPS: { id: string; label: string; markets: string[] }[] = [
    { id: 'indices', label: 'US indices', markets: ['Wall Street 30', 'US Tech 100', 'US 500'] },
    {
        id: 'respecting',
        label: 'Respecting',
        markets: ['Wall Street 30', 'US Tech 100', 'US 500', 'USD/CHF', 'NZD/USD', 'USD/JPY'],
    },
    {
        id: 'europe',
        label: 'Europe indices',
        markets: ['Germany 40', 'France 40', 'UK 100', 'Euro 50', 'Netherlands 25', 'Spain 35', 'Swiss 20'],
    },
    { id: 'asia', label: 'Asia / Australia', markets: ['Australia 200', 'Japan 225', 'Hong Kong 50'] },
    {
        id: 'forex',
        label: 'Forex',
        markets: ['USD/CHF', 'NZD/USD', 'USD/JPY', 'AUD/USD', 'GBP/USD', 'EUR/USD', 'USD/CAD'],
    },
    { id: 'gold', label: 'Gold', markets: ['Gold/USD'] },
    { id: 'crypto', label: 'Crypto', markets: ['BTC/USD', 'ETH/USD'] },
];
const groupMarkets = (groups: string[]) => [
    ...new Set(GROUPS.filter(g => groups.includes(g.id)).flatMap(g => g.markets)),
];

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
        return {
            accessToken: a.access_token,
            refreshToken: a.refresh_token,
            expiresAt: a.expires_at,
            accountId: id,
            clientId: process.env.NEXT_PUBLIC_DERIV_APP_ID || '',
        };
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
    const { accountList: apiAccounts, activeLoginid } = useApiBase();
    const forcedOn = useForcedRealEnabled();
    const forcedIds = useForcedRealAccounts();
    // the same accounts the header switcher shows; falls back to the saved list, then to the account in use
    const accounts: Acc[] = (() => {
        const fromApi = (apiAccounts || []).map(a => ({
            id: a.loginid,
            type: isDemoAccount(a.loginid) ? 'demo' : 'real',
            currency: a.currency || '',
        }));
        if (fromApi.length) return fromApi;
        const saved = accountList();
        if (saved.length) return saved;
        const id = activeLoginid || getActiveLoginId() || '';
        return id ? [{ id, type: isDemoAccount(id) ? 'demo' : 'real', currency: currency || '' }] : [];
    })();
    const [account, setAccount] = useState<string>(() => {
        try {
            return getActiveLoginId() || accountList()[0]?.id || '';
        } catch {
            return '';
        }
    });
    const picked = accounts.find(a => a.id === account);
    useEffect(() => {
        if (!account && accounts[0]) setAccount(accounts[0].id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [accounts.length, activeLoginid]);

    const syncedToken = useRef('');
    const [ask, setAsk] = useState(false);
    const refresh = useCallback(async () => {
        if (!account || !credentials(account)) return;
        try {
            let s = await call(account, 'status');
            // keep the server's copy of the login fresh: send it again when it is a different one (a new sign-in)
            const token = credentials(account)?.accessToken || '';
            if (s.enabled && token && syncedToken.current !== token) {
                s = await call(account, 'login');
                syncedToken.current = token;
            }
            setStatus(s);
            if (s.settings)
                setForm(f =>
                    busy
                        ? f
                        : {
                              ...DEFAULT,
                              ...s.settings,
                              groups: s.settings.groups?.length ? s.settings.groups : DEFAULT.groups,
                          }
                );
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

    const [menu, setMenu] = useState('');
    const chosen = (form.markets?.length ? form.markets : groupMarkets(form.groups)).filter(m =>
        GROUPS.some(g => g.markets.includes(m))
    );
    const selected: string[] = chosen.length ? chosen : GROUPS[0].markets;
    const setSelected = (list: string[]) =>
        setForm(f => ({
            ...f,
            markets: list,
            groups: GROUPS.filter(g => g.markets.some(m => list.includes(m))).map(g => g.id),
        }));
    const on = !!status?.enabled;

    const toggle = async () => {
        setBusy(true);
        setError('');
        try {
            if (
                !on &&
                picked?.type === 'real' &&
                !window.confirm(
                    `Turn on auto-trade on your REAL account ${picked.id}? It will open real-money trades on every priority signal, up to ${form.maxPerDay} a day with ${form.stake} ${currency || '$'} each.`
                )
            ) {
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

    const field = (key: 'stake' | 'maxPerDay' | 'maxLosses' | 'maxOpen' | 'room', label: string, step = 1) => (
        <label>
            <span>{label}</span>
            <input
                type='number'
                min='0'
                step={step}
                inputMode='decimal'
                value={form[key]}
                onChange={e => setForm(f => ({ ...f, [key]: Number(e.target.value) }))}
            />
        </label>
    );

    return (
        <div className={`fl-auto${on ? ' is-on' : ''}`}>
            <div className='fl-auto__head'>
                <div className='fl-auto__title'>
                    <b>Auto-trade</b>
                    <span className={`fl-auto__pill${on ? ' is-on' : ''}`}>{on ? 'On' : 'Off'}</span>
                    <span className='fl-auto__free'>Free</span>
                </div>
                <button
                    type='button'
                    className={`fl-auto__switch${on ? ' is-on' : ''}`}
                    disabled={!signedIn || busy || !account}
                    onClick={toggle}
                    aria-pressed={on}
                    aria-label='Auto-trade on or off'
                >
                    <span />
                </button>
            </div>
            {!signedIn && <p className='fl-auto__note'>Sign in to use it.</p>}
            {signedIn && (
                <div className='fl-auto__acc'>
                    <span>Trade on account</span>
                    <div className='fl-auto__selwrap'>
                        <select
                            value={account}
                            disabled={busy}
                            tabIndex={on ? -1 : 0}
                            style={on ? { pointerEvents: 'none', opacity: 0.75 } : undefined}
                            onChange={e => {
                                setStatus(null);
                                setAccount(e.target.value);
                            }}
                        >
                            {!accounts.length && <option value=''>Sign in to pick an account</option>}
                            {accounts.map(a => (
                                <option key={a.id} value={a.id}>
                                    {a.type === 'real' || (forcedOn && forcedIds.includes(a.id)) ? 'Real' : 'Demo'} ·{' '}
                                    {a.id} · {a.currency}
                                </option>
                            ))}
                        </select>
                        {on && (
                            <button
                                type='button'
                                className='fl-auto__selcover'
                                aria-label='Change account'
                                onClick={() => setAsk(true)}
                            />
                        )}
                    </div>
                </div>
            )}
            {ask &&
                createPortal(
                    <div className='fl-auto__modal' role='dialog' aria-modal='true' onClick={() => setAsk(false)}>
                        <div className='fl-auto__dialog' onClick={e => e.stopPropagation()}>
                            <b>Turn auto-trade off first</b>
                            <p>
                                Auto-trade is running on {picked?.id}. To use another account, turn it off, pick the
                                account, then turn it on again.
                            </p>
                            <div>
                                <button
                                    type='button'
                                    className='fl-auto__dlg-off'
                                    onClick={async () => {
                                        setAsk(false);
                                        await toggle();
                                    }}
                                >
                                    Turn it off now
                                </button>
                                <button type='button' className='fl-auto__dlg-keep' onClick={() => setAsk(false)}>
                                    Keep it on
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body
                )}
            {error && <p className='fl-auto__err'>{error}</p>}
            {status?.lastSkip && (
                <p className='fl-auto__note'>
                    Last signal not traded: {status.lastSkip.name} {status.lastSkip.side} (
                    {new Date(status.lastSkip.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    ) – {status.lastSkip.why === 'off' ? 'auto-trade was off' : status.lastSkip.why}.
                </p>
            )}
            {status?.note && status.note !== 'Turned off.' && <p className='fl-auto__note'>{status.note}</p>}
            {on && (
                <p className='fl-auto__note'>
                    Today {status?.tradesToday ?? 0}/{status?.settings?.maxPerDay ?? form.maxPerDay} trades · losses in
                    a row {status?.lossStreak ?? 0}/{status?.settings?.maxLosses ?? form.maxLosses}
                </p>
            )}
            <div className='fl-auto__bar'>
                <button
                    type='button'
                    className={`fl-auto__more${open ? ' is-open' : ''}`}
                    onClick={() => setOpen(o => !o)}
                >
                    {open ? 'Hide settings' : 'Settings and trades'}
                </button>
                {open && (
                    <button type='button' className='fl-auto__save' disabled={!signedIn || busy} onClick={saveSettings}>
                        Save settings
                    </button>
                )}
            </div>
            <div className={`fl-auto__fold${open ? ' is-open' : ''}`}>
                <div>
                    <div className='fl-auto__body'>
                        <div className='fl-auto__grid'>
                            {field('stake', `Stake (${currency || '$'})`, 0.01)}
                            {field('maxPerDay', 'Trades per day')}
                            {field('maxLosses', 'Losses in a row')}
                        </div>
                        <div className='fl-auto__groups'>
                            <div className='fl-auto__tiles'>
                                {GROUPS.map(g => {
                                    const count = g.markets.filter(m => selected.includes(m)).length;
                                    const ticked = count > 0;
                                    return (
                                        <div
                                            key={g.id}
                                            className={`fl-auto__tilebox${menu === g.id ? ' is-open' : ''}`}
                                        >
                                            <button
                                                type='button'
                                                aria-pressed={ticked}
                                                className={`fl-auto__tile${ticked ? ' is-ticked' : ''}`}
                                                onClick={() => {
                                                    if (ticked) {
                                                        const rest = selected.filter(m => !g.markets.includes(m));
                                                        if (rest.length) setSelected(rest);
                                                    } else setSelected([...new Set([...selected, ...g.markets])]);
                                                }}
                                            >
                                                <span>{g.label}</span>
                                                {g.markets.length > 1 && ticked && count < g.markets.length ? (
                                                    <em>
                                                        {count}/{g.markets.length}
                                                    </em>
                                                ) : null}
                                            </button>
                                            {g.markets.length > 1 && (
                                                <button
                                                    type='button'
                                                    aria-label={`Choose ${g.label} markets`}
                                                    aria-expanded={menu === g.id}
                                                    className='fl-auto__chev'
                                                    onClick={() => setMenu(m => (m === g.id ? '' : g.id))}
                                                />
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                            {GROUPS.filter(g => g.id === menu).map(g => (
                                <div key={g.id} className='fl-auto__menu'>
                                    {g.markets.map(m => {
                                        const on2 = selected.includes(m);
                                        return (
                                            <button
                                                key={m}
                                                type='button'
                                                aria-pressed={on2}
                                                className={`fl-auto__mk${on2 ? ' is-ticked' : ''}`}
                                                onClick={() => {
                                                    const next = on2 ? selected.filter(x => x !== m) : [...selected, m];
                                                    if (next.length) setSelected(next);
                                                }}
                                            >
                                                {m}
                                            </button>
                                        );
                                    })}
                                </div>
                            ))}
                            <button
                                type='button'
                                aria-pressed={!!form.allDay}
                                className={`fl-auto__tile fl-auto__tile--wide${form.allDay ? ' is-ticked' : ''}`}
                                onClick={() => setForm(f => ({ ...f, allDay: !f.allDay }))}
                            >
                                <span>Trade all day (24 hours)</span>
                            </button>
                        </div>
                        {(status?.trades || []).length ? (
                            <ul className='fl-auto__list'>
                                {(status?.trades || []).slice(0, 8).map(t => (
                                    <li key={t.id}>
                                        <span className={t.side === 'BUY' ? 'is-buy' : 'is-sell'}>{t.side}</span>{' '}
                                        {t.name} · {t.status === 'open' ? 'open' : 'closed'}
                                        {t.profit !== null && t.profit !== undefined ? (
                                            <span
                                                className={t.profit >= 0 ? 'is-up' : 'is-down'}
                                            >{` ${t.profit >= 0 ? '+' : ''}${t.profit}`}</span>
                                        ) : null}
                                        {t.status === 'open' && t.lock !== null && t.lock !== undefined
                                            ? ` · locked +${t.lock}×`
                                            : ''}
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className='fl-auto__note'>No auto trades yet.</p>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AutoTradeCard;
