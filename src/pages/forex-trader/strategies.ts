export type StrategyId = number;

export interface StrategyInfo {
    id: StrategyId;
    name: string;
    category: string;
    ready: boolean;
}

/** The strategies in the Forex Trader picker. Smart Money is the only one for now; more are added here later. */
export const STRATEGIES: StrategyInfo[] = [
    { id: 34, name: 'Smart money: BOS + zone + sweep + MSS', category: 'Smart money', ready: true },
];

export const STRATEGY_CATEGORIES: string[] = Array.from(new Set(STRATEGIES.map(s => s.category)));
