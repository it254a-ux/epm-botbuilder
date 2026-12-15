// A plain-rules outlook for an economic release, used when the AI note is not available
// (no GEMINI_API_KEY, or the AI is busy). It never invents numbers: it only compares the forecast with
// the previous number and applies the usual "what does a higher number do to the currency" rules.

const PAIRS = {
    USD: ['EUR/USD', 'USD/JPY', 'Gold'],
    EUR: ['EUR/USD', 'EUR/GBP', 'EUR/JPY'],
    GBP: ['GBP/USD', 'EUR/GBP', 'GBP/JPY'],
    JPY: ['USD/JPY', 'EUR/JPY', 'GBP/JPY'],
    AUD: ['AUD/USD', 'AUD/JPY', 'AUD/NZD'],
    NZD: ['NZD/USD', 'AUD/NZD', 'NZD/JPY'],
    CAD: ['USD/CAD', 'CAD/JPY', 'Oil'],
    CHF: ['USD/CHF', 'EUR/CHF', 'Gold'],
};

// kind: what the release is. up = does a higher number than forecast strengthen the currency?
const KINDS = [
    { re: /press conference|speaks|speech|testif|minutes|statement|summary|economic projections|outlook/i, kind: 'tone', up: true,
      why: 'Not a number: what matters is the tone. Hawkish (higher rates ahead) lifts the currency, dovish (cuts ahead) weakens it.',
      tip: 'Price can swing both ways while they speak. Wait until it settles.' },
    { re: /unemployment rate|jobless claims|claimant|unemployment claims/i, kind: 'jobless', up: false,
      why: 'Shows how many people are out of work. More unemployment is bad news for the economy.',
      tip: 'Wait for the first 5-minute candle to close before trading it.' },
    { re: /rate decision|interest rate|refinancing rate|policy rate|cash rate|official bank rate|overnight rate|bank rate|deposit facility|funds rate/i, kind: 'rate', up: true,
      why: 'The central bank\'s main interest rate. Higher rates attract investors, so the currency usually gains.',
      tip: 'The press conference after it often moves price more than the rate itself.' },
    { re: /cpi|ppi|inflation|price index|pce|deflator/i, kind: 'inflation', up: true,
      why: 'Measures how fast prices are rising. Central banks use it to decide interest rates.',
      tip: 'Wait for the first 5-minute candle to close; spreads are wide at the release.' },
    { re: /employment change|non-farm|nonfarm|payroll|adp|jobs|employment|average hourly earnings|wage/i, kind: 'jobs', up: true,
      why: 'Shows how many jobs were added and how fast wages grow. A strong job market supports higher rates.',
      tip: 'Wait for the first 5-minute candle to close; the first move is often reversed.' },
    { re: /gdp|retail sales|pmi|industrial production|manufacturing|services|consumer confidence|sentiment|ism|trade balance|durable goods|housing|building permits|factory/i, kind: 'growth', up: true,
      why: 'A health check on the economy. Stronger than expected supports the currency.',
      tip: 'Wait for the first 5-minute candle to close before trading it.' },
];

const GENERIC = {
    kind: 'other', up: true,
    why: 'An economic release that can move the currency when it differs from the forecast.',
    tip: 'Wait for the first 5-minute candle to close; spreads are wide at the release.',
};

const numberOf = s => {
    const m = /-?\d+(\.\d+)?/.exec(String(s || '').replace(/,/g, ''));
    return m ? parseFloat(m[0]) : null;
};

/** With the currency stronger, which way does each pair move? e.g. CAD stronger: USD/CAD falls. */
function moves(currency, stronger) {
    const out = [];
    for (const pair of PAIRS[currency] || []) {
        if (pair === 'Gold' || pair === 'Oil') {
            if (currency === 'USD' && pair === 'Gold') out.push(`Gold tends to ${stronger ? 'fall' : 'rise'}`);
            if (currency === 'CAD' && pair === 'Oil') continue;
            continue;
        }
        const base = pair.slice(0, 3);
        const up = base === currency ? stronger : !stronger;
        out.push(`${pair} tends to ${up ? 'rise' : 'fall'}`);
    }
    return out.slice(0, 3).join('; ');
}

/** { why, lean, above, below, tip, pairs, rules: true } for one event row { title, currency, forecast, previous }. */
function ruleNote(e) {
    const k = KINDS.find(x => x.re.test(e.title)) || GENERIC;
    const f = numberOf(e.forecast);
    const p = numberOf(e.previous);
    let lean;
    if (k.kind === 'tone') lean = 'No number to compare: the tone of the words decides the move.';
    else if (f === null) lean = 'No forecast published yet.';
    else if (p === null) lean = `Forecast ${e.forecast}.`;
    else if (f > p) lean = `Forecast ${e.forecast} is higher than the previous ${e.previous}.`;
    else if (f < p) lean = `Forecast ${e.forecast} is lower than the previous ${e.previous}.`;
    else lean = `Forecast ${e.forecast} is the same as the previous ${e.previous}.`;

    const c = e.currency;
    const tone = k.kind === 'tone';
    const strongAbove = k.up;
    const clean = t => t.replace(/\s+\./g, '.').replace(/\.\s*\.$/, '.');
    return {
        why: k.why,
        lean,
        aboveLabel: tone ? 'More hawkish' : 'Above forecast',
        belowLabel: tone ? 'More dovish' : 'Below forecast',
        above: clean(`${c} usually ${strongAbove ? 'strengthens' : 'weakens'}. ${moves(c, strongAbove)}.`),
        below: clean(`${c} usually ${strongAbove ? 'weakens' : 'strengthens'}. ${moves(c, !strongAbove)}.`),
        tip: k.tip,
        pairs: (PAIRS[c] || []).slice(0, 3),
        rules: true,
    };
}

/** The kind of release (tone, jobless, rate, inflation, jobs, growth, other) from its name. */
function kindOf(title) {
    return (KINDS.find(x => x.re.test(String(title || ''))) || GENERIC).kind;
}

module.exports = { ruleNote, kindOf };
