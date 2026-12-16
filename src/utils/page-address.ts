/**
 * The site's pages have simple addresses: executiveprimemarkets.site/news, /charts, /forex-live, /dtrader/accumulators ...
 *
 * Inside the code a page is still called by its old "hash name" (news, forex_live, bot_builder ...). The order below is the order
 * of the tabs in the main page (DBOT_TABS), so a page's position here is its tab number.
 *
 * Old links that use the hash form (/#news, /?symbol=frxEURUSD&side=SELL#forex_live) keep working: on arrival they are turned into
 * the simple form with their query kept.
 */
const PAGES: Array<[name: string, path: string]> = [
    ['dashboard', 'dashboard'],
    ['bot_builder', 'bot-builder'],
    ['epm_trading_bots', 'trading-bots'],
    ['epm_analysis_tool', 'analysis-tool'],
    ['chart', 'charts'],
    ['dtrader', 'dtrader'],
    ['trading_view', 'tradingview'],
    ['tutorial', 'tutorials'],
    ['forex_trader', 'forex-trader'],
    ['forex_live', 'forex-live'],
    ['market_forecast', 'market-forecast'],
    ['news', 'news'],
];

export const PAGE_NAMES: string[] = PAGES.map(([name]) => name);
/** The first part of each page's address, e.g. 'news', 'forex-live' (used to declare the routes). */
export const PAGE_PATH_PARTS: string[] = PAGES.map(([, path]) => path);

const byPath = new Map(PAGES.map(([name, path]) => [path, name]));
const byName = new Map(PAGES.map(([name, path]) => [name, path]));

/** '/news' -> 'news', '/dtrader/accumulators' -> 'dtrader', '/' or an unknown address -> undefined. */
export function pageFromPath(pathname: string): string | undefined {
    const first = pathname.split('/').filter(Boolean)[0];
    return first ? byPath.get(first.toLowerCase()) : undefined;
}

/** The old hash form: '#news' -> 'news', '#dtrader/accumulators' -> 'dtrader', anything else -> undefined. */
export function pageFromHash(hash: string): string | undefined {
    const first = hash.replace(/^#/, '').split('/')[0];
    return first && byName.has(first) ? first : undefined;
}

/** The part after the page in an old hash address: '#dtrader/accumulators' -> 'accumulators'. */
export function restFromHash(hash: string): string {
    return hash.replace(/^#/, '').split('/').slice(1).join('/');
}

/** 'news' -> '/news'; ('dtrader', 'accumulators') -> '/dtrader/accumulators'. Unknown name -> '/'. */
export function pathFromPage(name: string, rest = ''): string {
    const part = byName.get(name);
    if (!part) return '/';
    return `/${part}${rest ? `/${rest.replace(/^\/+/, '')}` : ''}`;
}

/** Index of the page in the main page's tab order, or -1. */
export function pageIndex(name: string | undefined): number {
    return name ? PAGE_NAMES.indexOf(name) : -1;
}

/** Addresses where the main app (the tabs) is on screen: the home address, the App Builder preview, and every page address. */
export function isMainAppPath(pathname: string): boolean {
    return pathname === '/' || pathname === '/preview' || pageFromPath(pathname) !== undefined;
}

/**
 * Where an old-style address should go: '/#news' -> '/news'; '/?symbol=x&side=SELL#forex_live' -> '/forex-live?symbol=x&side=SELL';
 * '/#dtrader/accumulators' -> '/dtrader/accumulators'. Returns undefined when the address is already simple or is not a page.
 */
export function simpleAddressFor(pathname: string, search: string, hash: string): string | undefined {
    if (pageFromPath(pathname)) return undefined;
    if (pathname !== '/') return undefined;
    const name = pageFromHash(hash);
    if (!name) return undefined;
    return `${pathFromPage(name, restFromHash(hash))}${search}`;
}
