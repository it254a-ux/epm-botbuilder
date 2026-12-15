// Market headlines for the News page: free RSS feeds, scored with plain word rules (no AI).
//
// Each headline gets the currencies / markets it is about and a mood: +1 (good for them), -1 (bad for them) or 0.
// It is a rough mood meter, not a prediction. A feed that fails is skipped; with every feed down the list is just empty.

const FEEDS = [
    { src: 'FXStreet', url: 'https://www.fxstreet.com/rss/news' },
    { src: 'Investing.com', url: 'https://www.investing.com/rss/news_1.rss' },
    { src: 'Investing.com', url: 'https://www.investing.com/rss/news_11.rss' },
    { src: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_all.xml' },
    { src: 'Bank of England', url: 'https://www.bankofengland.co.uk/rss/news' },
    { src: 'OilPrice', url: 'https://oilprice.com/rss/main' },
];

const TTL_MS = 20 * 60 * 1000;
const MAX_AGE_S = 4 * 86400;
const MAX_ITEMS = 80;

// what a headline is about: [tag, words]
const TOPICS = [
    ['USD', /\b(dollar|greenback|fed|fomc|powell|treasur(y|ies)|u\.?s\.? (economy|jobs|inflation|cpi|payrolls)|nonfarm|non-farm|wall street)\b/i],
    ['EUR', /\b(euro|eurozone|euro zone|ecb|lagarde|german(y)?|bund)\b/i],
    ['GBP', /\b(pound|sterling|boe|bank of england|bailey|gilts?|u\.?k\.? (economy|inflation|jobs))\b/i],
    ['JPY', /\b(yen|boj|bank of japan|ueda|japan(ese)?|nikkei)\b/i],
    ['AUD', /\b(aussie|australia(n)?|rba|copper|iron ore)\b/i],
    ['NZD', /\b(kiwi|new zealand|rbnz|nzd|dairy)\b/i],
    ['CAD', /\b(loonie|canad(a|ian)|boc|bank of canada|oil|crude|brent|wti|opec)\b/i],
    ['CHF', /\b(franc|snb|swiss|switzerland)\b/i],
    ['Gold', /\b(gold|xau|bullion)\b/i],
    ['Oil', /\b(oil|crude|brent|wti|opec|barrel)\b/i],
];

const GOOD = /\b(rise|rises|rising|rose|gain|gains|gained|climb|climbs|climbed|jump|jumps|jumped|surge|surges|surged|rally|rallies|rallied|beat|beats|strong|stronger|strengthen|strengthens|hawkish|hike|hikes|higher|boost|boosts|rebound|rebounds|advance|advances|firm|firms|outperform|upbeat|resilient|tight|draw|draws)\b/i;
const BAD = /\b(fall|falls|falling|fell|drop|drops|dropped|slip|slips|slipped|slide|slides|slid|slump|slumps|plunge|plunges|plunged|tumble|tumbles|decline|declines|declined|miss|misses|missed|weak|weaker|weaken|weakens|dovish|cut|cuts|lower|retreat|retreats|pressure|pressured|sink|sinks|sank|loss|losses|downbeat|slowdown|recession|glut|build|builds)\b/i;
// bad news when the number goes up
const INVERSE = /\b(unemployment|jobless|layoffs?|job cuts|claims)\b/i;

const strip = s =>
    String(s || '')
        .replace(/<!\[CDATA\[|\]\]>/g, '')
        .replace(/<[^>]*>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();

/** "Oil falls as stockpiles build" -> { tags: ['CAD','Oil'], mood: -1 } ; tags empty when it is about none of our markets */
function scoreTitle(title) {
    const tags = [];
    for (const [tag, re] of TOPICS) if (re.test(title)) tags.push(tag);
    if (!tags.includes('USD') && /\bU\.S\.|\bUS\b|\bAmerican\b/.test(title)) tags.unshift('USD');
    let mood = 0;
    const good = GOOD.test(title);
    const bad = BAD.test(title);
    if (good && !bad) mood = 1;
    else if (bad && !good) mood = -1;
    if (mood && INVERSE.test(title)) mood = -mood;
    return { tags, mood };
}

/** RSS or Atom text -> [{ title, link, time (epoch seconds) }] */
function parseFeed(xml) {
    const out = [];
    const re = /<(item|entry)[\s>]([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = re.exec(xml))) {
        const body = m[2];
        const get = tag => {
            const x = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(body);
            return x ? strip(x[1]) : '';
        };
        const title = get('title');
        let link = get('link');
        if (!link) {
            const h = /<link[^>]*href="([^"]+)"/i.exec(body);
            link = h ? h[1] : '';
        }
        const ms = Date.parse(get('pubDate') || get('published') || get('updated') || get('dc:date'));
        if (title && Number.isFinite(ms)) out.push({ title: title.slice(0, 160), link: /^https?:\/\//.test(link) ? link : '', time: Math.floor(ms / 1000) });
    }
    return out;
}

let cache = { at: 0, items: null, ok: 0 };

async function fetchOne(feed) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    try {
        const res = await fetch(feed.url, { signal: ctl.signal, headers: { Accept: 'application/rss+xml, application/xml, text/xml', 'User-Agent': 'Mozilla/5.0 EPM-News' } });
        if (!res.ok) return null;
        return parseFeed(await res.text()).map(i => ({ ...i, src: feed.src }));
    } catch (e) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** { items: [{ title, link, src, time, tags, mood }], feeds: 'n of m feeds' } newest first, only items about our markets */
async function loadHeadlines(nowMs, feeds = FEEDS, fetcher = fetchOne) {
    if (cache.items && nowMs - cache.at < TTL_MS) return { items: cache.items, feeds: cache.ok };
    const results = await Promise.all(feeds.map(f => fetcher(f)));
    const nowS = Math.floor(nowMs / 1000);
    const seen = new Set();
    const items = [];
    let ok = 0;
    for (const list of results) {
        if (!list) continue;
        ok++;
        for (const i of list) {
            if (i.time < nowS - MAX_AGE_S || i.time > nowS + 3600) continue;
            const key = i.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').slice(0, 60);
            if (seen.has(key)) continue;
            seen.add(key);
            const { tags, mood } = scoreTitle(i.title);
            if (!tags.length) continue;
            items.push({ title: i.title, link: i.link, src: i.src, time: i.time, tags, mood });
        }
    }
    items.sort((a, b) => b.time - a.time);
    const top = items.slice(0, MAX_ITEMS);
    cache = { at: nowMs, items: ok || !cache.items ? top : cache.items, ok: ok || cache.ok };
    return { items: cache.items, feeds: cache.ok };
}

module.exports = { loadHeadlines, scoreTitle, parseFeed, FEEDS };
