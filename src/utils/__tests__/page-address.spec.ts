import { isMainAppPath, pageFromHash, pageFromPath, pageIndex, pathFromPage, restFromHash, simpleAddressFor, PAGE_NAMES } from '../page-address';

describe('page-address', () => {
    it('keeps the same page order as the main page tabs', () => {
        expect(PAGE_NAMES).toEqual([
            'dashboard', 'bot_builder', 'epm_trading_bots', 'epm_analysis_tool', 'chart', 'dtrader',
            'trading_view', 'tutorial', 'forex_trader', 'forex_live', 'market_forecast', 'news',
        ]);
    });

    it('turns a page into its simple address and back', () => {
        expect(pathFromPage('news')).toBe('/news');
        expect(pathFromPage('forex_live')).toBe('/forex-live');
        expect(pathFromPage('dtrader', 'accumulators')).toBe('/dtrader/accumulators');
        expect(pathFromPage('nope')).toBe('/');
        expect(pageFromPath('/news')).toBe('news');
        expect(pageFromPath('/Forex-Live')).toBe('forex_live');
        expect(pageFromPath('/dtrader/over-under')).toBe('dtrader');
        expect(pageFromPath('/')).toBeUndefined();
        expect(pageFromPath('/about')).toBeUndefined();
        PAGE_NAMES.forEach(name => expect(pageFromPath(pathFromPage(name))).toBe(name));
    });

    it('reads the old hash form', () => {
        expect(pageFromHash('#news')).toBe('news');
        expect(pageFromHash('#dtrader/accumulators')).toBe('dtrader');
        expect(restFromHash('#dtrader/accumulators')).toBe('accumulators');
        expect(pageFromHash('#something-else')).toBeUndefined();
        expect(pageIndex('news')).toBe(11);
        expect(pageIndex(undefined)).toBe(-1);
    });

    it('treats every page address as the main app, and info pages as not', () => {
        ['/', '/preview', '/news', '/charts', '/dtrader', '/dtrader/accumulators'].forEach(p => expect(isMainAppPath(p)).toBe(true));
        ['/about', '/contact', '/legal/terms', '/transfer'].forEach(p => expect(isMainAppPath(p)).toBe(false));
    });

    it('moves old links to the simple address and keeps their query', () => {
        expect(simpleAddressFor('/', '', '#news')).toBe('/news');
        expect(simpleAddressFor('/', '?symbol=frxEURUSD&side=SELL&strategy=34&mode=mtf', '#forex_live')).toBe(
            '/forex-live?symbol=frxEURUSD&side=SELL&strategy=34&mode=mtf'
        );
        expect(simpleAddressFor('/', '', '#dtrader/accumulators')).toBe('/dtrader/accumulators');
        expect(simpleAddressFor('/news', '', '')).toBeUndefined(); // already simple
        expect(simpleAddressFor('/', '', '')).toBeUndefined(); // nothing to convert
        expect(simpleAddressFor('/', '', '#unknown')).toBeUndefined();
    });
});
