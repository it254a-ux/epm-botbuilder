/**
 * "Who is in control" marker, drawn INSIDE the chart (not in the top bar): BUYERS / SELLERS IN CONTROL with a live blinking dot,
 * then "| PUSHING HARD" when that side is also making most of the recent movement. Small and thin, no caption under it.
 */
import { useEffect, useState } from 'react';
import type { Control } from './smc-control';

const TITLE: Record<Control['who'], string> = {
    BUYERS: 'BUYERS IN CONTROL',
    SELLERS: 'SELLERS IN CONTROL',
    MIXED: 'NO SIDE IN CONTROL YET',
};

interface Bar {
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
    buyVolume?: number;
}

/** Share (0 to 100) of the last 30 candles' movement made by the side in control. Crypto uses the real buy / sell volume; other markets have no volume, so candle movement is the closest measure. */
export function pushShare(candles: Bar[], who: Control['who']): number | null {
    if (who === 'MIXED' || candles.length < 10) return null;
    // crypto: the REAL split between market buyers and market sellers over the last 30 closed candles
    const recent = candles.slice(-30);
    const withVol = recent.filter(k => (k.volume ?? 0) > 0 && k.buyVolume !== undefined);
    if (withVol.length >= 24) {
        const total = withVol.reduce((a, k) => a + (k.volume ?? 0), 0);
        const bought = withVol.reduce((a, k) => a + (k.buyVolume ?? 0), 0);
        if (total > 0) {
            const buyPct = (bought / total) * 100;
            return Math.round(who === 'BUYERS' ? buyPct : 100 - buyPct);
        }
    }
    let up = 0;
    let down = 0;
    for (const k of candles.slice(-30)) {
        const move = Math.abs(k.close - k.open) + 0.25 * (k.high - k.low);
        if (k.close >= k.open) up += move;
        else down += move;
    }
    if (up + down <= 0) return null;
    const buy = (up / (up + down)) * 100;
    return Math.round(who === 'BUYERS' ? buy : 100 - buy);
}

const SmcControlBadge = ({ control, getCandles }: { control: Control; getCandles?: () => Bar[] }) => {
    const [share, setShare] = useState<number | null>(null);
    useEffect(() => {
        const read = () => setShare(getCandles ? pushShare(getCandles(), control.who) : null);
        read();
        const id = window.setInterval(read, 4000);
        return () => window.clearInterval(id);
    }, [control.who, getCandles]);
    const hard = share !== null && share >= 65;
    return (
        <div className={`smc-control smc-control--${control.who.toLowerCase()}`} role='status' aria-live='polite'>
            <div className='smc-control__title'>
                <span className='smc-control__dot' aria-hidden />
                <b>{TITLE[control.who]}</b>
                {hard && <b className='smc-control__push'>| PUSHING HARD</b>}
            </div>
        </div>
    );
};

export default SmcControlBadge;
