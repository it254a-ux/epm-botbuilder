// The combined prediction for one release: the consensus (forecast vs previous), how price reacted to similar releases,
// the trend of the last numbers, related releases that lead this one, what drives the currency (oil, gold) and the
// week's headline mood are each given a push up or down; the sum is the call.
// One rule set, used by /api/news, so what the page shows is what the track record saves.
//
// score > 0 means "the currency should get stronger". Plain CommonJS.

const { numberOf, liftsOnAbove, leadPattern } = require('./news-rules');

const THRESHOLD = 0.75; // below this the factors do not agree enough for a call
const HEADLINE_DAYS = 4;
const LEAD_DAYS = 7;

const sign = v => (v > 0 ? 1 : v < 0 ? -1 : 0);
const toneOf = w => (w > 0 ? 'up' : w < 0 ? 'down' : 'flat');

/** Which way the forecast points against the previous number, in the "number goes up / down" sense. */
function expectedWay(e) {
    const f = numberOf(e.forecast);
    const p = numberOf(e.previous);
    if (f === null || p === null || f === p) return 0;
    return f > p ? 1 : -1;
}

/**
 * @param {object} e        { title, currency, forecast, previous, kind, time, learned? }
 * @param {object} ctx      { headlines: [{ tags, mood, time }], events: [calendar rows], now: epoch seconds }
 * @returns {{ dir:number, score:number, level:string, head:string, basis:string, move:number, factors:Array<{k:string,text:string,tone:string,w:number}> }}
 */
function predict(e, ctx = {}) {
    const c = e.currency;
    const now = ctx.now || Math.floor(Date.now() / 1000);
    const lifts = liftsOnAbove(e.title);
    const learned = e.learned || null;
    const factors = [];
    const add = (k, text, w) => factors.push({ k, text, tone: toneOf(w), w });

    // 1. the consensus, backed by history when there is enough of it
    const way = expectedWay(e);
    if (way !== 0) {
        const ruleDir = way * (lifts ? 1 : -1);
        const bucket = learned ? (way > 0 ? learned.expUp : learned.expDown) : null;
        if (bucket && bucket.n >= 3) {
            const share = bucket.up / bucket.n;
            const w = Math.max(-2, Math.min(2, (share - 0.5) * 5));
            add('history', `${c} got stronger in ${bucket.up} of ${bucket.n} similar releases (forecast ${way > 0 ? 'higher' : 'lower'} than last time)`, w);
        } else {
            add('forecast', `Forecast is ${way > 0 ? 'higher' : 'lower'} than last time, which usually ${ruleDir > 0 ? 'lifts' : 'weighs on'} ${c}`, ruleDir);
        }
    }

    // 2. the trend of the last numbers
    const recent = learned && Array.isArray(learned.recent) ? learned.recent : [];
    const actuals = recent.map(r => r[1]).filter(Number.isFinite);
    if (actuals.length >= 3) {
        const last = actuals[actuals.length - 1];
        const before = actuals.slice(0, -1);
        const avg = before.reduce((a, b) => a + b, 0) / before.length;
        const t = sign(last - avg);
        if (t !== 0) add('trend', `The last numbers are ${t > 0 ? 'rising' : 'falling'}${lifts ? '' : ' (more unemployment is bad news)'}`, 0.5 * t * (lifts ? 1 : -1));
    }
    const beats = recent.filter(r => Number.isFinite(r[1]) && Number.isFinite(r[2]));
    if (beats.length >= 4) {
        const above = beats.filter(r => r[1] > r[2]).length;
        const below = beats.filter(r => r[1] < r[2]).length;
        if (above / beats.length >= 0.67) add('streak', `It beat the forecast in ${above} of the last ${beats.length}`, 0.4 * (lifts ? 1 : -1));
        else if (below / beats.length >= 0.67) add('streak', `It missed the forecast in ${below} of the last ${beats.length}`, -0.4 * (lifts ? 1 : -1));
    }

    // 3. related releases that lead this one (same currency, the days before or just after)
    const re = leadPattern(e.title);
    if (re && Array.isArray(ctx.events)) {
        const leads = ctx.events.filter(x => x.currency === c && x.id !== e.id && re.test(x.title) && Math.abs(x.time - e.time) <= LEAD_DAYS * 86400);
        let sum = 0;
        let used = null;
        let n = 0;
        for (const l of leads) {
            const lw = expectedWay(l);
            if (!lw) continue;
            sum += lw * (liftsOnAbove(l.title) ? 1 : -1);
            n++;
            used = used || l.title;
        }
        if (n) add('lead', `${used}${n > 1 ? ` and ${n - 1} more` : ''} point${n > 1 ? '' : 's'} to ${sum > 0 ? 'a stronger' : sum < 0 ? 'a weaker' : 'a mixed'} picture`, 0.5 * sign(sum));
    }

    // 4 + 5. headlines: the currency's own mood, and what drives it (oil for CAD, gold for AUD and USD)
    const since = now - HEADLINE_DAYS * 86400;
    const heads = Array.isArray(ctx.headlines) ? ctx.headlines.filter(h => h.time >= since) : [];
    const tally = tag => {
        let up = 0;
        let down = 0;
        for (const h of heads) {
            if (!h.tags || !h.tags.includes(tag)) continue;
            if (h.mood > 0) up++;
            else if (h.mood < 0) down++;
        }
        return { up, down, net: up - down };
    };
    const own = tally(c);
    if (Math.abs(own.net) >= 2) add('headlines', `Headlines this week: ${own.up} positive, ${own.down} negative for ${c}`, 0.5 * sign(own.net));
    const DRIVE = { CAD: ['Oil', 1], AUD: ['Gold', 1], USD: ['Gold', -1] };
    if (DRIVE[c]) {
        const [tag, dirn] = DRIVE[c];
        const t = tally(tag);
        if (Math.abs(t.net) >= 2) add('driver', `${tag} headlines lean ${t.net > 0 ? 'up' : 'down'}, which ${t.net * dirn > 0 ? 'supports' : 'weighs on'} ${c}`, 0.4 * sign(t.net) * dirn);
    }

    const score = Math.round(factors.reduce((a, f) => a + f.w, 0) * 100) / 100;
    // always a call, BUY or SELL: when the factors cancel out, the currency's own headline mood, then its usual reaction break the tie
    let dir = sign(score);
    if (!dir) dir = sign(own.net) || sign(learned && learned.all ? learned.all.avg15 : 0) || 1;
    const abs = Math.abs(score);
    const level = abs >= 1.75 ? 'strong' : abs >= 1 ? 'moderate' : 'slight';
    const move = learned && learned.all ? learned.all.typical15 || 0 : 0;
    const top = factors.slice().sort((a, b) => Math.abs(b.w) - Math.abs(a.w))[0];
    const basis = top && abs >= THRESHOLD ? top.text : top ? `Only a slight lean. ${top.text}` : 'Only a slight lean, nothing strong to go on';
    return {
        dir,
        score,
        level,
        head: `${c} ${level === 'slight' ? 'leans' : 'likely'} ${dir > 0 ? 'stronger' : 'weaker'}`,
        basis,
        move,
        factors: factors.map(f => ({ k: f.k, text: f.text, tone: f.tone, w: Math.round(f.w * 100) / 100 })),
    };
}

module.exports = { predict, THRESHOLD };
