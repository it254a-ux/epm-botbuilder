import { useState, useEffect } from 'react';
import { useSmartChartsApi } from '@/external/rise-fall-dtrader/hooks/use-smartcharts-api';
import { useSmartChartChartData } from '@/external/rise-fall-dtrader/hooks/use-smartchart-chart-data';
import { useRiseFallTrading } from '@/external/rise-fall-dtrader/hooks/use-rise-fall-trading';
import { useDigitsTrading } from '@/external/rise-fall-dtrader/hooks/use-digits-trading';
import { useAccumulatorTrading } from '@/external/rise-fall-dtrader/hooks/use-accumulator-trading';
import { useDerivWSContext } from '@/external/rise-fall-dtrader/components/custom/deriv-ws-provider';
import { RiseFallBody } from '@/external/rise-fall-dtrader/components/rise-fall-body';
import { DigitsBody } from '@/external/rise-fall-dtrader/components/digits-body';
import { AccumulatorsBody } from '@/external/rise-fall-dtrader/components/accumulators-body';
import { DerivWSProvider } from '@/external/rise-fall-dtrader/components/custom/deriv-ws-provider';
import { Toaster } from '@/external/rise-fall-dtrader/components/ui/sonner';
import { NoChartContext } from '@/external/rise-fall-dtrader/components/trade-body';
import '../../styles/dtrader-globals.css';

const BOT_TYPES = ['rise-fall', 'matches-differs', 'over-under', 'even-odd', 'accumulators'];

/** The old DTrader's automated bots (Rise/Fall, Digits, Accumulators), shown without a chart inside the site's DTrader tab. */
export default function ClassicBots() {
  return (
    <>
      <DerivWSProvider>
      <NoChartContext.Provider value={true}>
        <div className="dtrader-app h-full">
          <RiseFallPage />
        </div>
      </NoChartContext.Provider>
      </DerivWSProvider>
      <Toaster />
    </>
  );
}

function RiseFallPage() {
  const { ws, isConnected, isExhausted, auth } = useDerivWSContext();
  const { authState, logout } = auth;
  const isAuthenticated = !!auth.wsUrl;

  const [activeTradeType, setActiveTradeType] = useState<string>(
    () => (window as unknown as { __epmTradeType?: string }).__epmTradeType || 'rise-fall'
  );

  // Dtrader's own contract list (left of the screen) chooses the type for Auto too: native-host.ts announces every change.
  useEffect(() => {
    const onType = (e: Event) => {
      const slug = (e as CustomEvent<string>).detail;
      if (slug) setActiveTradeType(slug);
    };
    window.addEventListener('epm-trade-type', onType);
    return () => window.removeEventListener('epm-trade-type', onType);
  }, []);

  // Trade-type switching lives inside each Body's own "Market contracts"
  // menu (ModeRail, via TradeModeToggle/TradeBody) — no separate header
  // needed for it.

  // Which trade-type "family" is currently selected. Computed before the
  // trading hooks below so each hook can be told whether it's the active
  // one — this is what lets us skip loading data for modes the user hasn't
  // opened yet.
  const isDigitsTab =
    activeTradeType === 'matches-differs' ||
    activeTradeType === 'over-under' ||
    activeTradeType === 'even-odd';
  const isAccumulatorsTab = activeTradeType === 'accumulators';
  const isRiseFallTab = !isDigitsTab && !isAccumulatorsTab;

  // Once a mode has been activated (the user switched to it at least once
  // this session), it stays "warm" — we never flip it back off, so
  // switching away and back doesn't re-trigger a fresh load. Rise/Fall
  // starts warm since it's the default landing tab.
  const [activatedTabs, setActivatedTabs] = useState({
    riseFall: true,
    digits: false,
    accumulators: false,
  });

  useEffect(() => {
    setActivatedTabs((prev) => {
      if (isDigitsTab && !prev.digits) return { ...prev, digits: true };
      if (isAccumulatorsTab && !prev.accumulators) return { ...prev, accumulators: true };
      if (isRiseFallTab && !prev.riseFall) return { ...prev, riseFall: true };
      return prev;
    });
  }, [isDigitsTab, isAccumulatorsTab, isRiseFallTab]);

  const trading = useRiseFallTrading({
    ws,
    isConnected,
    isExhausted,
    isAuthenticated,
    onAuthWSFailed: logout,
    enabled: activatedTabs.riseFall,
  });
  /* MOBILE FIX: pass activatedTabs.riseFall so inactive tabs don't waste
     CPU fetching trading_times and transforming symbols for a chart that
     isn't mounted. Same pattern applied to digits and accumulators below. */
  const { chartData } = useSmartChartChartData(trading.ws, trading.isConnected, trading.symbols, activatedTabs.riseFall);
  const { getQuotes, subscribeQuotes, unsubscribeQuotes } = useSmartChartsApi(trading.ws);

  const digits = useDigitsTrading({
    ws,
    isConnected,
    isExhausted,
    isAuthenticated,
    onAuthWSFailed: logout,
    enabled: activatedTabs.digits,
  });
  const { chartData: digitsChartData } = useSmartChartChartData(digits.ws, digits.isConnected, digits.symbols, activatedTabs.digits);
  const {
    getQuotes: digitsGetQuotes,
    subscribeQuotes: digitsSubscribeQuotes,
    unsubscribeQuotes: digitsUnsubscribeQuotes,
  } = useSmartChartsApi(digits.ws);

  const accumulators = useAccumulatorTrading({
    ws,
    isConnected,
    isExhausted,
    isAuthenticated,
    onAuthWSFailed: logout,
    enabled: activatedTabs.accumulators,
  });
  const { chartData: accumulatorsChartData } = useSmartChartChartData(accumulators.ws, accumulators.isConnected, accumulators.symbols, activatedTabs.accumulators);
  const {
    getQuotes: accumulatorsGetQuotes,
    subscribeQuotes: accumulatorsSubscribeQuotes,
    unsubscribeQuotes: accumulatorsUnsubscribeQuotes,
  } = useSmartChartsApi(accumulators.ws);

  /* MOBILE FIX: the original code called digits.setTradeType() directly during
     render (a React anti-pattern that can cause infinite loops and extra work
     on mobile). Moved into useEffect so it only runs when dependencies actually
     change, and runs after paint instead of blocking it. */
  const { tradeType: digitsTradeType, setTradeType: setDigitsTradeType } = digits;
  useEffect(() => {
    if (isDigitsTab && digitsTradeType !== activeTradeType) {
      setDigitsTradeType(activeTradeType as typeof digitsTradeType);
    }
  }, [isDigitsTab, digitsTradeType, activeTradeType, setDigitsTradeType]);

  if (!BOT_TYPES.includes(activeTradeType)) {
    // a contract type that has no Auto bot yet (Multipliers, Turbos, Vanillas, ...)
    return (
      <main className="flex h-full items-center justify-center p-6 text-center text-[12px] text-muted-foreground">
        Coming soon
      </main>
    );
  }

  if (activeTradeType === 'accumulators') {
    return (
      <main
        className="flex flex-col bg-background max-lg:h-full max-lg:overflow-y-auto h-full lg:overflow-hidden"
        style={{ WebkitOverflowScrolling: 'touch', overscrollBehavior: 'contain' }}
      >
        {isExhausted && (
          <div
            role="alert"
            style={{
              position: 'sticky',
              top: 0,
              zIndex: 50,
              padding: '0.75rem 1rem',
              background: '#7f1d1d',
              color: '#fff',
              textAlign: 'center',
              fontSize: '0.875rem',
              flexShrink: 0,
            }}
          >
            Connection lost — your trading session was disconnected. Please refresh before placing any trades.
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                marginLeft: '0.5rem',
                textDecoration: 'underline',
                fontWeight: 600,
                background: 'none',
                border: 'none',
                color: '#fff',
                cursor: 'pointer',
              }}
            >
              Refresh now
            </button>
          </div>
        )}
        <AccumulatorsBody
          ws={accumulators.ws}
          isConnected={accumulators.isConnected}
          isLoading={accumulators.isLoading}
          activeSymbol={accumulators.activeSymbol}
          selectSymbol={accumulators.selectSymbol}
          growthRate={accumulators.growthRate}
          setGrowthRate={accumulators.setGrowthRate}
          growthRateOptions={accumulators.growthRateOptions}
          stake={accumulators.stake}
          setStake={accumulators.setStake}
          takeProfit={accumulators.takeProfit}
          setTakeProfit={accumulators.setTakeProfit}
          proposal={accumulators.proposal}
          buyContract={accumulators.buyContract}
          isBuying={accumulators.isBuying}
          buyResult={accumulators.buyResult}
          buyError={accumulators.buyError}
          clearBuyResult={accumulators.clearBuyResult}
          currentTick={accumulators.currentTick}
          openPositions={accumulators.openPositions}
          sellContract={accumulators.sellContract}
          sellingId={accumulators.sellingId}
          sellError={accumulators.sellError}
          clearSellError={accumulators.clearSellError}
          isAuthenticated={authState === 'authenticated'}
          chartData={accumulatorsChartData}
          getQuotes={accumulatorsGetQuotes}
          subscribeQuotes={accumulatorsSubscribeQuotes}
          unsubscribeQuotes={accumulatorsUnsubscribeQuotes}
          activeTradeType={activeTradeType}
          onSelectTradeType={setActiveTradeType}
        />
      </main>
    );
  }

  if (isDigitsTab) {
    return (
      <main
        className="flex flex-col bg-background max-lg:h-full max-lg:overflow-y-auto h-full lg:overflow-hidden"
        style={{ WebkitOverflowScrolling: 'touch', overscrollBehavior: 'contain' }}
      >
        {isExhausted && (
          <div
            role="alert"
            style={{
              position: 'sticky',
              top: 0,
              zIndex: 50,
              padding: '0.75rem 1rem',
              background: '#7f1d1d',
              color: '#fff',
              textAlign: 'center',
              fontSize: '0.875rem',
              flexShrink: 0,
            }}
          >
            Connection lost — your trading session was disconnected. Please refresh before placing any trades.
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                marginLeft: '0.5rem',
                textDecoration: 'underline',
                fontWeight: 600,
                background: 'none',
                border: 'none',
                color: '#fff',
                cursor: 'pointer',
              }}
            >
              Refresh now
            </button>
          </div>
        )}
        <DigitsBody
          authState={authState}
          isConnected={digits.isConnected}
          isLoading={digits.isLoading}
          ws={digits.ws}
          activeSymbol={digits.activeSymbol}
          selectSymbol={digits.selectSymbol}
          symbols={digits.symbols}
          digitStats={digits.digitStats}
          lastDigit={digits.lastDigit}
          lastTickEpoch={digits.currentTick?.epoch ?? null}
          tradeType={digits.tradeType}
          setTradeType={digits.setTradeType}
          contractMode={digits.contractMode}
          setContractMode={digits.setContractMode}
          selectedDigit={digits.selectedDigit}
          setSelectedDigit={digits.setSelectedDigit}
          stake={digits.stake}
          setStake={digits.setStake}
          duration={digits.duration}
          setDuration={digits.setDuration}
          durationLimits={digits.durationLimits}
          proposal={digits.proposal}
          isProposalLoading={digits.isProposalLoading}
          buyContract={digits.buyContract}
          isBuying={digits.isBuying}
          buyResult={digits.buyResult}
          buyError={digits.buyError}
          clearBuyResult={digits.clearBuyResult}
          openPositions={digits.openPositions}
          chartData={digitsChartData}
          getQuotes={digitsGetQuotes}
          subscribeQuotes={digitsSubscribeQuotes}
          unsubscribeQuotes={digitsUnsubscribeQuotes}
          activeTradeType={activeTradeType}
          onSelectTradeType={setActiveTradeType}
        />
      </main>
    );
  }

  return (
    <main
      className="flex flex-col bg-background max-lg:h-full max-lg:overflow-y-auto h-full lg:overflow-hidden"
      style={{ WebkitOverflowScrolling: 'touch', overscrollBehavior: 'contain' }}
    >
      {isExhausted && (
        <div
          role="alert"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 50,
            padding: '0.75rem 1rem',
            background: '#7f1d1d',
            color: '#fff',
            textAlign: 'center',
            fontSize: '0.875rem',
            flexShrink: 0,
          }}
        >
          Connection lost — your trading session was disconnected. Please refresh before placing any trades.
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              marginLeft: '0.5rem',
              textDecoration: 'underline',
              fontWeight: 600,
              background: 'none',
              border: 'none',
              color: '#fff',
              cursor: 'pointer',
            }}
          >
            Refresh now
          </button>
        </div>
      )}
      <RiseFallBody
        ws={trading.ws}
        isConnected={trading.isConnected}
        isLoading={trading.isLoading}
        error={trading.error}
        activeSymbol={trading.activeSymbol}
        selectSymbol={trading.selectSymbol}
        direction={trading.direction}
        setDirection={trading.setDirection}
        allowEquals={trading.allowEquals}
        setAllowEquals={trading.setAllowEquals}
        stake={trading.stake}
        onStakeChange={trading.setStake}
        duration={trading.duration}
        setDuration={trading.setDuration}
        durationOptions={trading.durationOptions}
        durationUnit={trading.durationUnit}
        setDurationUnit={trading.setDurationUnit}
        endDate={trading.endDate}
        setEndDate={trading.setEndDate}
        endTime={trading.endTime}
        setEndTime={trading.setEndTime}
        proposal={trading.proposal}
        buyContract={trading.buyContract}
        isBuying={trading.isBuying}
        buyResult={trading.buyResult}
        buyError={trading.buyError}
        clearBuyResult={trading.clearBuyResult}
        openPositions={trading.openPositions}
        sellContract={trading.sellContract}
        sellingId={trading.sellingId}
        chartData={chartData}
        getQuotes={getQuotes}
        subscribeQuotes={subscribeQuotes}
        unsubscribeQuotes={unsubscribeQuotes}
        isAuthenticated={authState === 'authenticated'}
        activeTradeType={activeTradeType}
        onSelectTradeType={setActiveTradeType}
        lastQuote={trading.currentTick?.quote ?? null}
        lastTickEpoch={trading.currentTick?.epoch ?? null}
      />
    </main>
  );
}
