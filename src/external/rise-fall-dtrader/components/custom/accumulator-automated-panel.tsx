
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/external/rise-fall-dtrader/components/ui/button';
import { CompactSelect } from '@/external/rise-fall-dtrader/components/custom/compact-select';
import { NumberField } from '@/external/rise-fall-dtrader/components/custom/automation-controls';
import type { UseAccumulatorAutomationReturn } from '@/external/rise-fall-dtrader/hooks/use-accumulator-automation';
import type { GrowthRate } from '@/external/rise-fall-dtrader/lib/accumulator-types';

interface AccumulatorAutomatedPanelProps {
  growthRate: GrowthRate;
  onGrowthRateChange: (rate: GrowthRate) => void;
  growthRateOptions: { value: number; label: string }[];
  takeProfit: string;
  onTakeProfitChange: (value: string) => void;
  isConnected: boolean;
  isAuthenticated: boolean;
  automation: UseAccumulatorAutomationReturn;
}

const MAX_POINTS = 60;

/**
 * A small growth graph that uses the free space under the cards: a line for the value of the running contract and, below it,
 * one bar per update (green when the value grew, red when it dropped). Empty until a contract is running.
 */
function GrowthGraph({ value, contractId }: { value: number | null; contractId: string | number | null }) {
  const [points, setPoints] = useState<number[]>([]);
  const lastId = useRef<string | number | null>(null);
  useEffect(() => {
    if (contractId !== lastId.current) {
      lastId.current = contractId;
      setPoints(value === null ? [] : [value]);
      return;
    }
    if (value === null) return;
    setPoints(prev => (prev[prev.length - 1] === value ? prev : [...prev, value].slice(-MAX_POINTS)));
  }, [value, contractId]);

  const W = 200;
  const LH = 56; // line area height
  const BH = 26; // bar area height
  const n = points.length;
  const min = n ? Math.min(...points) : 0;
  const max = n ? Math.max(...points) : 1;
  const span = max - min || 1;
  const step = W / (MAX_POINTS - 1);
  const x = (i: number) => i * step;
  const y = (v: number) => 4 + (LH - 8) * (1 - (v - min) / span);
  const line = points.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const deltas = points.map((v, i) => (i ? v - points[i - 1] : 0));
  const dMax = Math.max(0.0001, ...deltas.map(d => Math.abs(d)));

  return (
    <div className="epm-growth rounded-md border border-border bg-muted/20 px-2 py-1.5">
      <div className="mb-0.5 flex items-center justify-between text-[10px] text-muted-foreground">
        <span>Growth</span>
        <span className="tabular-nums">{n ? `${points[n - 1].toFixed(2)} USD` : '—'}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${LH + BH + 4}`} className="block w-full" preserveAspectRatio="none" role="img" aria-label="Growth of the running contract">
        {[0.25, 0.5, 0.75].map(f => (
          <line key={f} x1="0" x2={W} y1={LH * f} y2={LH * f} stroke="currentColor" strokeOpacity="0.08" strokeWidth="0.5" />
        ))}
        {n > 1 && (
          <>
            <path d={`${line} L${x(n - 1).toFixed(1)} ${LH} L0 ${LH} Z`} fill="#4bb4b3" fillOpacity="0.12" />
            <path d={line} fill="none" stroke="#4bb4b3" strokeWidth="1.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <circle cx={x(n - 1)} cy={y(points[n - 1])} r="1.8" fill="#fff" />
          </>
        )}
        {deltas.map((d, i) =>
          i === 0 ? null : (
            <rect
              key={i}
              x={x(i) - step * 0.35}
              width={step * 0.7}
              y={LH + 4 + (BH - Math.max(1.5, (Math.abs(d) / dMax) * BH))}
              height={Math.max(1.5, (Math.abs(d) / dMax) * BH)}
              rx="0.6"
              fill={d >= 0 ? '#00c390' : '#ff444f'}
              fillOpacity="0.85"
            />
          )
        )}
        {n === 0 && (
          <text x={W / 2} y={(LH + BH) / 2 + 2} textAnchor="middle" fontSize="7" fill="currentColor" fillOpacity="0.45">
            Start a bot to see growth
          </text>
        )}
      </svg>
    </div>
  );
}

export function AccumulatorAutomatedPanel({
  growthRate,
  onGrowthRateChange,
  growthRateOptions,
  takeProfit,
  onTakeProfitChange,
  isConnected,
  isAuthenticated,
  automation,
}: AccumulatorAutomatedPanelProps) {
  const {
    settings,
    setSettings,
    isRunning,
    isClosing,
    start,
    stop,
    netProfit,
    tradeCount,
    stopReason,
    activePosition,
  } = automation;

  // Disabled while a previous contract is still being sold off — starting a
  // new round here would orphan that pending contract instead of tracking it.
  const canStart = isConnected && isAuthenticated && !isRunning && !isClosing;

  const updateSetting = <K extends keyof typeof settings>(
    key: K,
    value: (typeof settings)[K]
  ) => {
    setSettings({ ...settings, [key]: value });
  };

  const liveValue = activePosition ? parseFloat(activePosition.bid_price) : null;
  const liveProfit = liveValue !== null ? liveValue - settings.baseStake : null;

  const startLabel = isClosing
    ? 'Closing position…'
    : !isAuthenticated
    ? 'Log in to trade'
    : !isConnected
    ? 'Connecting…'
    : 'Start';

  return (
    <div className="epm-acc-panel w-full space-y-1.5 lg:space-y-2">
      <CompactSelect
        label="Growth rate"
        value={String(growthRate)}
        disabled={isRunning}
        options={growthRateOptions.map((opt) => ({ value: String(opt.value), label: opt.label }))}
        onChange={(value) => onGrowthRateChange(parseFloat(value))}
      />

      <NumberField
        label="Take profit"
        value={takeProfit === '' || Number.isNaN(parseFloat(takeProfit)) ? null : parseFloat(takeProfit)}
        onChange={(value) => onTakeProfitChange(value === null ? '' : String(Math.max(0, value)))}
        suffix="USD"
        disabled={isRunning}
        step={0.01}
      />

      <NumberField
        label="Initial stake"
        value={settings.baseStake}
        onChange={(value) => updateSetting('baseStake', value ?? 1.5)}
        suffix="USD"
        disabled={isRunning}
        step={0.01}
      />
      <NumberField
        label="Ticks to hold"
        value={settings.ticksToHold}
        onChange={(value) => updateSetting('ticksToHold', Math.max(1, Math.round(value ?? 2)))}
        disabled={isRunning}
        step={1}
      />
      <NumberField
        label="Max trades"
        value={settings.maxTrades}
        onChange={(value) => updateSetting('maxTrades', Math.max(1, Math.round(value ?? 3)))}
        disabled={isRunning}
        step={1}
      />
      <NumberField
        label="Profit target"
        value={settings.targetProfit}
        onChange={(value) => updateSetting('targetProfit', value ?? 5)}
        suffix="USD"
        disabled={isRunning}
        step={0.01}
      />

      <div className="pt-0.5">
        {isRunning ? (
          <Button
            variant="destructive"
            className="w-full h-8 text-xs"
            onClick={() => stop('Stopped manually')}
          >
            Stop
          </Button>
        ) : (
          <Button className="w-full h-8 text-xs" disabled={!canStart} onClick={start}>
            {startLabel}
          </Button>
        )}
      </div>

      <GrowthGraph value={liveValue} contractId={activePosition ? (activePosition as { contract_id?: string | number }).contract_id ?? null : null} />

      {/* Live contract card — visible while a contract is growing, and while
          it's being closed out after Stop, until settlement is confirmed. */}
      {(isRunning || isClosing) && activePosition && liveProfit !== null && (
        <div className="rounded-md border border-blue-500/30 bg-blue-500/5 px-2 py-1 space-y-0.5 text-[10px]">
          <p className="text-[10px] font-medium text-blue-500 dark:text-blue-400 mb-0.5">
            {isClosing ? 'Closing contract…' : 'Contract running…'}
          </p>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Current value</span>
            <span className="tabular-nums font-medium">{liveValue!.toFixed(2)} USD</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Unrealized profit</span>
            <span className={`tabular-nums font-medium ${liveProfit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500'}`}>
              {liveProfit >= 0 ? '+' : ''}{liveProfit.toFixed(2)} USD
            </span>
          </div>
        </div>
      )}

      {/* Session stats — shown once at least one trade has completed */}
      {tradeCount > 0 && (
        <div className="rounded-md border border-border bg-muted/30 px-2 py-1 space-y-0.5 text-[10px]">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Trades completed</span>
            <span className="tabular-nums font-medium">{tradeCount}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Net profit</span>
            <span className={`tabular-nums font-medium ${netProfit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500'}`}>
              {netProfit >= 0 ? '+' : ''}{netProfit.toFixed(2)} USD
            </span>
          </div>
        </div>
      )}

      {stopReason && !isRunning && !isClosing && (
        <p className="text-[10px] text-muted-foreground rounded-md border border-border bg-muted/20 px-2 py-1">
          {stopReason}
        </p>
      )}
    </div>
  );
}
