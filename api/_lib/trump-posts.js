// Trump's public posts, read as soon as the public archive has them, and tagged by what they can move.
// This is NOT early access: everybody can read these posts at the same moment. The site only reads them quickly
// and says which markets a post is about.
//
// The archive's RSS feed is public (trumpstruth.org). A feed that cannot be read is skipped, never an error.

const FEED = 'https://www.trumpstruth.org/feed?limit=30';
const TTL_MS = 45 * 1000;
const MAX_AGE_S = 2 * 86400;
const MAX_POSTS = 12;

// what a post is about: [label, words, markets it can move]
const TOPICS = [
    ['Tariffs and trade', /\b(tariffs?|duties|trade (war|deal|deficit|talks)|import tax(es)?|reciprocal|sanctions?)\b/i, ['USD', 'Gold']],
    ['Fed and rates', /\b(fed|federal reserve|powell|interest rates?|rate cuts?|lower rates|fomc)\b/i, ['USD', 'Gold']],
    ['Dollar', /\b(dollar|currency|currencies|devaluation|strong dollar|weak dollar)\b/i, ['USD']],
    ['Oil and energy', /\b(oil|drill|gas prices?|opec|energy|crude)\b/i, ['CAD', 'Oil']],
    ['Gold', /\b(gold|bullion)\b/i, ['Gold']],
    ['Stocks', /\b(stock market|dow|nasdaq|s&p|wall street|record high)\b/i, ['USD']],
    ['China', /\bchina|chinese|xi jinping\b/i, ['USD', 'AUD']],
    ['Europe', /\b(european union|eu|europe|euro|nato)\b/i, ['EUR']],
    ['Canada', /\b(canada|canadian|trudeau|carney)\b/i, ['CAD']],
    ['Japan', /\b(japan|japanese|yen)\b/i, ['JPY']],
    ['UK', /\b(united kingdom|britain|british|starmer|u\.k\.)\b/i, ['GBP']],
];
const RATE_CUT = /\b(lower|cut|slash|reduce)\w*\s+(\w+\s+){0,3}rates?\b|\brates?\s+(\w+\s+){0,4}(too high|come down|lower|down)\b/i;

const strip = s =>
    String(s || '')
        .replace(/<!\[CDATA\[|\]\]>/g, '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();

/** The text of a post -> { topics, tags, note } ; topics empty when it is not about a market. */
function tagPost(text) {
    const topics = [];
    const tags = [];
    for (const [label, re, mk] of TOPICS) {
        if (!re.test(text)) continue;
        topics.push(label);
        mk.forEach(t => tags.includes(t) || tags.push(t));
    }
    let note = '';
    if (topics.includes('Fed and rates') && RATE_CUT.test(text)) note = 'Calls for lower rates, which usually weighs on USD and helps Gold.';
    else if (topics.includes('Tariffs and trade')) note = 'Tariff talk can move USD and the currencies of the countries named.';
    return { topics, tags, note };
}

/** RSS text -> [{ id, text, link, time }] newest first. Uses the longer of title and description (the text of the post). */
function parsePosts(xml) {
    const out = [];
    const re = /<item[\s>]([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = re.exec(xml))) {
        const body = m[1];
        const get = tag => {
            const x = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(body);
            return x ? strip(x[1]) : '';
        };
        const title = get('title').replace(/^\[?no title\]?\s*[-:]?\s*/i, '');
        const desc = get('description');
        let text = desc.length > title.length + 10 ? desc : title;
        text = text.replace(/\s*(Original post|Source)\b.*$/i, '').trim();
        const ms = Date.parse(get('pubDate') || get('dc:date'));
        const link = get('link') || get('guid');
        if (text && Number.isFinite(ms)) out.push({ id: link || `${ms}|${text.slice(0, 30)}`, text: text.slice(0, 280), link: /^https?:\/\//.test(link) ? link : '', time: Math.floor(ms / 1000) });
    }
    return out.sort((a, b) => b.time - a.time);
}

let cache = { at: 0, posts: [], ok: false };

async function fetchFeed() {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    try {
        const res = await fetch(FEED, { signal: ctl.signal, headers: { Accept: 'application/rss+xml, application/xml, text/xml', 'User-Agent': 'Mozilla/5.0 EPM-News' } });
        return res.ok ? await res.text() : null;
    } catch (e) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** { posts: [{ id, text, link, time, topics, tags, note }], ok } - only posts about a market, newest first */
async function loadPosts(nowMs, fetcher = fetchFeed) {
    if (cache.at && nowMs - cache.at < TTL_MS) return { posts: cache.posts, ok: cache.ok };
    const xml = await fetcher();
    const nowS = Math.floor(nowMs / 1000);
    let posts = cache.posts;
    let ok = false;
    if (xml) {
        ok = true;
        posts = parsePosts(xml)
            .filter(p => p.time >= nowS - MAX_AGE_S && p.time <= nowS + 600)
            .map(p => ({ ...p, ...tagPost(p.text) }))
            .filter(p => p.topics.length)
            .slice(0, MAX_POSTS);
    }
    cache = { at: nowMs, posts, ok };
    return { posts, ok };
}

module.exports = { loadPosts, parsePosts, tagPost };
