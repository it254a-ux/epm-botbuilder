import { picksFromUrl } from '../shared-picks';

describe('picksFromUrl', () => {
    it('reads market, side, strategy and mode from a signal link', () => {
        expect(picksFromUrl('?symbol=frxXAUUSD&side=SELL&strategy=34&mode=mtf')).toEqual({
            symbol: 'frxXAUUSD',
            direction: 'SELL',
            strategyId: 34,
            mode: 'mtf',
        });
    });
    it('ignores values that make no sense', () => {
        expect(picksFromUrl('?symbol=<script>&side=UP&strategy=abc&mode=x&tf=5')).toEqual({});
        expect(picksFromUrl('')).toEqual({});
    });
});
