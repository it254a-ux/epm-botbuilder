// Every operator site gets its own design, not just its own colour.
//
// A design is a small set of choices (shape of corners, card style, heading font,
// tab style, header style, background pattern, spacing, motion). It is picked by
// name ("aurora"), or made automatically from the site's own details ("auto"), and a
// seed lets the owner shuffle to a new one. The choices are written onto <html> as
// data-d-* attributes and --d-* variables; src/styles/site-design.scss turns them
// into the look. Nothing is applied on the platform's own site, so it stays as it is.
import { getActiveSite, TSite } from './site-settings';

export type TDesign = {
    name: string;
    radius: number;
    density: 'compact' | 'cozy' | 'airy';
    card: 'flat' | 'outline' | 'glass' | 'raised' | 'hard' | 'ghost';
    tabs: 'underline' | 'pill' | 'block' | 'dot';
    header: 'line' | 'glass' | 'solid' | 'float';
    bg: 'plain' | 'grid' | 'glow' | 'dots' | 'stripes' | 'mesh';
    motion: 'calm' | 'snappy';
    headFont: string;
    headWeight: number;
    headTrack: string;
    headUpper: boolean;
};

export const HEAD_FONTS = [
    'Playfair Display',
    'Space Grotesk',
    'Syne',
    'DM Serif Display',
    'Sora',
    'Fraunces',
    'Bebas Neue',
    'Space Mono',
    'Outfit',
    'Unbounded',
    'Cormorant Garamond',
    'Barlow Condensed',
];

export const PRESETS: Record<string, TDesign> = {
    atelier: { name: 'Atelier', radius: 6, density: 'airy', card: 'outline', tabs: 'underline', header: 'line', bg: 'plain', motion: 'calm', headFont: 'Playfair Display', headWeight: 600, headTrack: '0em', headUpper: false },
    terminal: { name: 'Terminal', radius: 2, density: 'compact', card: 'outline', tabs: 'block', header: 'solid', bg: 'grid', motion: 'snappy', headFont: 'Space Mono', headWeight: 700, headTrack: '0.02em', headUpper: true },
    aurora: { name: 'Aurora', radius: 22, density: 'cozy', card: 'glass', tabs: 'pill', header: 'glass', bg: 'mesh', motion: 'calm', headFont: 'Sora', headWeight: 700, headTrack: '-0.01em', headUpper: false },
    bold: { name: 'Bold', radius: 0, density: 'cozy', card: 'hard', tabs: 'block', header: 'solid', bg: 'stripes', motion: 'snappy', headFont: 'Unbounded', headWeight: 800, headTrack: '-0.02em', headUpper: true },
    soft: { name: 'Soft', radius: 18, density: 'airy', card: 'raised', tabs: 'pill', header: 'float', bg: 'dots', motion: 'calm', headFont: 'Outfit', headWeight: 600, headTrack: '0em', headUpper: false },
    midnight: { name: 'Midnight', radius: 12, density: 'cozy', card: 'ghost', tabs: 'dot', header: 'glass', bg: 'glow', motion: 'calm', headFont: 'Syne', headWeight: 700, headTrack: '0.01em', headUpper: false },
    editorial: { name: 'Editorial', radius: 0, density: 'airy', card: 'flat', tabs: 'underline', header: 'line', bg: 'plain', motion: 'calm', headFont: 'DM Serif Display', headWeight: 400, headTrack: '-0.01em', headUpper: false },
    sport: { name: 'Sport', radius: 8, density: 'compact', card: 'raised', tabs: 'block', header: 'solid', bg: 'stripes', motion: 'snappy', headFont: 'Barlow Condensed', headWeight: 700, headTrack: '0.04em', headUpper: true },
};

// Small stable number generator, so the same site always gets the same design.
const hash = (str: string): number => {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
};
const rng = (seed: string) => {
    let a = hash(seed) || 1;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};
const pick = <T,>(r: () => number, list: T[]): T => list[Math.floor(r() * list.length)];

/** Makes a complete design from nothing but a seed (the site's domain, or a shuffle seed). */
export const generateDesign = (seed: string): TDesign => {
    const r = rng(seed);
    const upper = r() < 0.35;
    return {
        name: 'Auto',
        radius: pick(r, [0, 2, 4, 8, 12, 16, 22]),
        density: pick(r, ['compact', 'cozy', 'cozy', 'airy'] as const),
        card: pick(r, ['flat', 'outline', 'glass', 'raised', 'hard', 'ghost'] as const),
        tabs: pick(r, ['underline', 'pill', 'block', 'dot'] as const),
        header: pick(r, ['line', 'glass', 'solid', 'float'] as const),
        bg: pick(r, ['plain', 'grid', 'glow', 'dots', 'stripes', 'mesh'] as const),
        motion: pick(r, ['calm', 'snappy'] as const),
        headFont: pick(r, HEAD_FONTS),
        headWeight: pick(r, [400, 500, 600, 700, 800]),
        headTrack: pick(r, ['-0.02em', '0em', '0.02em', '0.06em']),
        headUpper: upper,
    };
};

/** Works out which design a site has from its saved choice. */
export const resolveDesign = (site: Pick<TSite, 'design' | 'name'> & { domain?: string }, host = ''): TDesign => {
    const raw = String(site.design || '').toLowerCase();
    const [first, seed] = raw.split(':');
    if (first && first !== 'auto' && PRESETS[first]) {
        const base = PRESETS[first];
        return seed ? { ...base, radius: Math.max(0, base.radius + Math.round((rng(seed)() - 0.5) * 8)) } : base;
    }
    return generateDesign(first === 'auto' && seed ? seed : `${host || site.domain || ''}|${site.name || ''}`);
};

// A second accent colour that goes with the site's own colour (turned round the colour wheel).
const hexToHsl = (hex: string): [number, number, number] => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return [210, 70, 50];
    const n = parseInt(m[1], 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
    let h = 0;
    if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [Math.round(h * 60 + 360) % 360, d ? Math.round((d / (1 - Math.abs(2 * l - 1))) * 100) : 0, Math.round(l * 100)];
};
export const secondAccent = (primary: string, seed: string): string => {
    const [h, s, l] = hexToHsl(primary);
    const turn = pick(rng(seed), [30, 150, 180, 210, 330]);
    return `hsl(${(h + turn) % 360} ${Math.max(45, s)}% ${Math.min(62, Math.max(42, l))}%)`;
};

const loadHeadFont = (family: string) => {
    const id = `design-font-${family.replace(/\s+/g, '-').toLowerCase()}`;
    if (document.getElementById(id)) return;
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${family.replace(/\s+/g, '+')}:wght@400;500;600;700;800&display=swap`;
    document.head.appendChild(link);
};

/** Writes a design onto the page. */
export const applyDesign = (d: TDesign, primary = '#e8b64a', seed = ''): void => {
    const root = document.documentElement;
    const set = (k: string, v: string) => root.style.setProperty(k, v);
    loadHeadFont(d.headFont);
    root.setAttribute('data-design', d.name.toLowerCase());
    root.setAttribute('data-d-card', d.card);
    root.setAttribute('data-d-tabs', d.tabs);
    root.setAttribute('data-d-header', d.header);
    root.setAttribute('data-d-bg', d.bg);
    root.setAttribute('data-d-density', d.density);
    root.setAttribute('data-d-motion', d.motion);
    set('--d-radius', `${d.radius}px`);
    set('--d-radius-sm', `${Math.round(d.radius / 2)}px`);
    set('--d-head-font', `'${d.headFont}', var(--brand-font-primary, sans-serif)`);
    set('--d-head-weight', String(d.headWeight));
    set('--d-head-track', d.headTrack);
    set('--d-head-case', d.headUpper ? 'uppercase' : 'none');
    set('--d-accent2', secondAccent(primary, seed || d.name));
};

/** Called once at start-up. Does nothing on the platform's own site. */
export const applySiteDesign = (): void => {
    const site = getActiveSite();
    if (!site) return;
    const host = window.location.hostname;
    const d = resolveDesign(site, host);
    const primary = getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim() || site.primary_color || '#e8b64a';
    applyDesign(d, /^#[0-9a-f]{6}$/i.test(primary) ? primary : site.primary_color, `${host}|${site.design || ''}`);
};
