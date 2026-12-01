/**
 * Trade types menu for the Dtrader tab (computer and tablet).
 *
 * The thin column of trade-type buttons that used to sit on the left is gone (see dtrader-host.css). In its place the
 * trading panel gets one button that shows the current trade type, right under the "How to trade ...?" link. Pressing it
 * opens a "Trade types" pop-up: categories on the left (All / Multipliers / Options / Accumulators), a search box and the
 * trade types grouped on the right.
 *
 * DTrader's own list of trade-type buttons is still in the page (it just takes no room): it is what the rest of the site
 * reads (the Auto bots, the address bar), so choosing a type here simply presses the matching DTrader button.
 * Colours come from the page itself (sampled when the pop-up opens), so it follows the site's light / dark theme.
 */

const COLUMN = '.derivatives-trader .trade-params';
const LIST = '.derivatives-trader .trade__trade-types';
const BTN_CLASS = 'epm-tt-btn';
const POP_ID = 'epm-tt-pop';
const MIN_WIDTH = 600; // below this DTrader keeps its own phone menu

type TradeType = { slug: string; group: string; cat: string; label: string; icon: [string, string] };

const TYPES: TradeType[] = [
  { slug: 'accumulators', group: 'Accumulators', cat: 'accumulators', label: 'Accumulators', icon: ['📈', ''] },
  { slug: 'vanillas', group: 'Vanillas', cat: 'options', label: 'Call/Put', icon: ['↗', '↘'] },
  { slug: 'turbos', group: 'Turbos', cat: 'options', label: 'Turbos', icon: ['↗', '↘'] },
  { slug: 'multipliers', group: 'Multipliers', cat: 'multipliers', label: 'Multipliers', icon: ['↗', '↘'] },
  { slug: 'rise-fall', group: 'Ups & Downs', cat: 'options', label: 'Rise/Fall', icon: ['↗', '↘'] },
  { slug: 'higher-lower', group: 'Ups & Downs', cat: 'options', label: 'Higher/Lower', icon: ['⇗', '⇘'] },
  { slug: 'touch-no-touch', group: 'Touch & No Touch', cat: 'options', label: 'Touch/No Touch', icon: ['⇗', '⤳'] },
  { slug: 'matches-differs', group: 'Digits', cat: 'options', label: 'Matches/Differs', icon: ['✳', '✳'] },
  { slug: 'even-odd', group: 'Digits', cat: 'options', label: 'Even/Odd', icon: ['▦', '▲'] },
  { slug: 'over-under', group: 'Digits', cat: 'options', label: 'Over/Under', icon: ['⇗', '⇘'] },
];
const CATEGORIES = [
  { key: 'all', label: 'All' },
  { key: 'multipliers', label: 'Multipliers' },
  { key: 'options', label: 'Options' },
  { key: 'accumulators', label: 'Accumulators' },
];
const GROUP_ORDER = ['Accumulators', 'Vanillas', 'Turbos', 'Multipliers', 'Ups & Downs', 'Touch & No Touch', 'Digits'];

let started = false;
let open = false;
let cat = 'all';
let search = '';
let shown = '';

const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z]+/g, '-')
    .replace(/^-+|-+$/g, '');

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/** DTrader's own trade-type buttons (kept in the page, not shown). */
function chips(): HTMLButtonElement[] {
  const box = document.querySelector(LIST);
  return box ? Array.from(box.querySelectorAll<HTMLButtonElement>('button')) : [];
}

function currentSlug(): string {
  const on = chips().find(c => c.getAttribute('data-state') === 'selected');
  return on ? slugOf(on.textContent || '') : '';
}

const iconsHtml = (t: TradeType) =>
  `<span class="epm-tt-icons">${t.icon
    .filter(Boolean)
    .map(g => `<span class="epm-tt-icon">${g}</span>`)
    .join('')}</span>`;

function paintButton(btn: HTMLElement) {
  const slug = currentSlug();
  const t = TYPES.find(x => x.slug === slug);
  const key = `${slug}|${open}`;
  if (btn.dataset.key === key) return;
  btn.dataset.key = key;
  btn.setAttribute('aria-expanded', String(open));
  btn.innerHTML =
    `<span class="epm-tt-chev">${open ? '›' : '‹'}</span>` + (t ? `${iconsHtml(t)}<strong>${esc(t.label)}</strong>` : '<strong>Trade types</strong>');
}

function paintAll() {
  document.querySelectorAll<HTMLElement>(`.${BTN_CLASS}`).forEach(paintButton);
}

/** The link is only a wrapper: the text colour and size sit on the element inside it that holds the words. */
function linkText(link: HTMLElement): HTMLElement {
  const walker = document.createTreeWalker(link, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.nodeValue || '').trim() && n.parentElement) return n.parentElement;
  }
  return link;
}

/**
 * The button takes the size and font of the page's own "How to trade ...?" text, and a text colour that is checked against the
 * background behind it (see sampleTheme), so it can never end up dark on dark or light on light.
 */
function styleFrom(link: HTMLElement, btn: HTMLElement) {
  const c = getComputedStyle(linkText(link));
  const { fg } = sampleTheme(btn);
  if (btn.style.color !== fg) btn.style.color = fg;
  if (btn.style.fontSize !== c.fontSize) btn.style.fontSize = c.fontSize;
  if (btn.style.fontFamily !== c.fontFamily) btn.style.fontFamily = c.fontFamily;
}

function makeButton(): HTMLElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = BTN_CLASS;
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.addEventListener('click', e => {
    e.stopPropagation();
    if (open) closePop();
    else openPop(btn);
  });
  return btn;
}

function ensureButton() {
  const link = document.querySelector(`${COLUMN} .guide-link`) as HTMLElement | null;
  if (!link || !link.parentElement) return;
  let btn = link.nextElementSibling as HTMLElement | null;
  if (!btn || !btn.classList.contains(BTN_CLASS)) {
    btn = makeButton();
    link.parentElement.insertBefore(btn, link.nextSibling);
  }
  styleFrom(link, btn);
  paintButton(btn);
  // Auto screen: the same button, right under its Manual / Auto bar, so the type can be changed without going back to Manual
  const head = document.querySelector('#epm-auto-pane > .epm-mode--pane') as HTMLElement | null;
  if (head && head.parentElement) {
    let b2 = head.nextElementSibling as HTMLElement | null;
    if (!b2 || !b2.classList.contains(BTN_CLASS)) {
      b2 = makeButton();
      head.parentElement.insertBefore(b2, head.nextSibling);
    }
    styleFrom(link, b2);
    paintButton(b2);
  }
  if (open) {
    const pop = document.getElementById(POP_ID);
    if (!pop) return;
    // a new current type changes the highlighted row inside the open pop-up
    if (shown !== currentSlug()) renderList(pop);
  }
}

type RGBA = [number, number, number, number];

/** Reads rgb() / rgba() and color(srgb ...) (what browsers return for mixed colours); anything else is not understood. */
const parseColor = (c: string): RGBA | null => {
  let m = c.trim().match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const n = m[1].split(/[ ,/]+/).map(parseFloat);
    return n.length >= 3 && n.every(v => !Number.isNaN(v)) ? [n[0], n[1], n[2], n.length >= 4 ? n[3] : 1] : null;
  }
  m = c.trim().match(/^color\(srgb ([^)]+)\)$/);
  if (m) {
    const n = m[1].split(/[ /]+/).map(parseFloat);
    return n.length >= 3 && n.every(v => !Number.isNaN(v))
      ? [n[0] * 255, n[1] * 255, n[2] * 255, n.length >= 4 ? n[3] : 1]
      : null;
  }
  return null;
};
const lum = ([r, g, b]: RGBA) => {
  const f = (v: number) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (x: RGBA, y: RGBA) => {
  const a = lum(x);
  const b = lum(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};
const css = ([r, g, b]: RGBA) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;

/**
 * The page's own colours, read when the pop-up opens, so light / dark follow the site: the text colour is the page's link
 * colour and the background is the first solid colour behind the button. The pop-up must always be solid and readable,
 * so if either is missing or the contrast is poor, a dark or light pair is chosen from whichever one is known.
 */
function sampleTheme(from: HTMLElement): { bg: string; fg: string } {
  let bg: RGBA | null = null;
  for (let el: HTMLElement | null = from.parentElement; el && !bg; el = el.parentElement) {
    const c = parseColor(getComputedStyle(el).backgroundColor);
    if (c && c[3] >= 0.99) bg = c;
  }
  const link = document.querySelector(`${COLUMN} .guide-link`) as HTMLElement | null;
  const f = link ? parseColor(getComputedStyle(linkText(link)).color) : null;
  const fg: RGBA | null = f && f[3] >= 0.5 ? f : null;
  const DARK_BG: RGBA = [29, 31, 42, 1];
  const LIGHT_BG: RGBA = [255, 255, 255, 1];
  const DARK_FG: RGBA = [14, 14, 14, 1];
  const LIGHT_FG: RGBA = [242, 244, 245, 1];
  if (!bg) bg = fg ? (lum(fg) > 0.5 ? DARK_BG : LIGHT_BG) : DARK_BG;
  let text = fg;
  if (!text || contrast(text, bg) < 3) text = lum(bg) < 0.5 ? LIGHT_FG : DARK_FG;
  return { bg: css(bg), fg: css(text) };
}

function visibleTypes(): TradeType[] {
  const have = new Set(chips().map(c => slugOf(c.textContent || '')));
  const q = search.trim().toLowerCase();
  return TYPES.filter(
    t =>
      (!have.size || have.has(t.slug)) &&
      (cat === 'all' || t.cat === cat) &&
      (!q || t.label.toLowerCase().includes(q) || t.group.toLowerCase().includes(q))
  );
}

function renderList(pop: HTMLElement) {
  const list = pop.querySelector('.epm-tt-list') as HTMLElement | null;
  if (!list) return;
  shown = currentSlug();
  const types = visibleTypes();
  const body = GROUP_ORDER.filter(g => types.some(t => t.group === g))
    .map(
      g =>
        `<div class="epm-tt-group"><h4>${esc(g)}</h4>` +
        types
          .filter(t => t.group === g)
          .map(
            t =>
              `<button type="button" class="epm-tt-item${t.slug === shown ? ' is-on' : ''}" data-slug="${t.slug}">${iconsHtml(t)}${esc(t.label)}</button>`
          )
          .join('') +
        '</div>'
    )
    .join('');
  list.querySelectorAll('.epm-tt-group, .epm-tt-none').forEach(n => n.remove());
  list.insertAdjacentHTML('beforeend', body || '<p class="epm-tt-none">No trade types found.</p>');
}

function renderCats(pop: HTMLElement) {
  pop.querySelectorAll<HTMLElement>('.epm-tt-cats button').forEach(b => b.classList.toggle('is-on', b.dataset.cat === cat));
}

function place(pop: HTMLElement, btn: HTMLElement) {
  const col = (document.querySelector(COLUMN) as HTMLElement | null) || btn;
  const cr = col.getBoundingClientRect();
  const GAP = 6; // space between the pop-up and the trading panel
  const roomLeft = cr.left - GAP - 12;
  if (roomLeft >= 360) {
    // Like the friend's site: the pop-up opens beside the trading panel, over the chart, and never covers the panel.
    // Its top lines up with the top of the panel and its right edge sits just left of the panel.
    const width = Math.min(560, roomLeft);
    const top = Math.max(8, cr.top + 20);
    pop.style.width = `${width}px`;
    pop.style.left = `${Math.round(cr.left - GAP - width)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.maxHeight = `${Math.min(440, window.innerHeight - top - 12)}px`;
    return;
  }
  // not enough room beside the panel (small windows): drop down under the button instead, right edges lined up
  const b = btn.getBoundingClientRect();
  const width = Math.min(560, window.innerWidth - 24);
  const left = Math.max(12, Math.min(cr.right - width, window.innerWidth - width - 12));
  const top = Math.max(8, Math.min(b.bottom + 6, window.innerHeight - 160));
  pop.style.width = `${width}px`;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.maxHeight = `${Math.min(440, window.innerHeight - top - 12)}px`;
}

function openPop(btn: HTMLElement) {
  closePop();
  open = true;
  cat = 'all';
  search = '';
  const { bg, fg } = sampleTheme(btn);
  const pop = document.createElement('div');
  pop.id = POP_ID;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Trade types');
  pop.style.setProperty('--tt-bg', bg);
  pop.style.setProperty('--tt-fg', fg);
  pop.innerHTML =
    `<div class="epm-tt-head"><strong>Trade types</strong><button type="button" class="epm-tt-x" aria-label="Close">✕</button></div>` +
    `<div class="epm-tt-body">` +
    `<ul class="epm-tt-cats">${CATEGORIES.map(c => `<li><button type="button" data-cat="${c.key}">${c.label}</button></li>`).join('')}</ul>` +
    `<div class="epm-tt-list"><input class="epm-tt-search" type="text" placeholder="Search" autocomplete="off" /></div>` +
    `</div>`;
  pop.addEventListener('click', e => {
    const t = e.target as HTMLElement;
    if (t.closest('.epm-tt-x')) return closePop();
    const c = t.closest('.epm-tt-cats button') as HTMLElement | null;
    if (c) {
      cat = c.dataset.cat || 'all';
      renderCats(pop);
      return renderList(pop);
    }
    const item = t.closest('.epm-tt-item') as HTMLElement | null;
    if (item) choose(item.dataset.slug || '');
  });
  (pop.querySelector('.epm-tt-search') as HTMLInputElement).addEventListener('input', e => {
    search = (e.target as HTMLInputElement).value;
    renderList(pop);
  });
  document.body.appendChild(pop);
  renderCats(pop);
  renderList(pop);
  place(pop, btn);
  paintAll();
}

function closePop() {
  document.getElementById(POP_ID)?.remove();
  if (!open) return;
  open = false;
  paintAll();
}

/** Presses DTrader's own button for this trade type, so the screen, the address bar and the Auto bots all follow. */
function choose(slug: string) {
  const want = chips().find(c => slugOf(c.textContent || '') === slug);
  closePop();
  if (want && want.getAttribute('data-state') !== 'selected') want.click();
}

export function startTypeMenu(): void {
  if (started) return;
  started = true;
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      ensureButton();
    });
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] });
  document.addEventListener(
    'mousedown',
    e => {
      if (!open) return;
      const t = e.target as HTMLElement;
      if (t.closest(`#${POP_ID}`) || t.closest(`.${BTN_CLASS}`)) return;
      closePop();
    },
    true
  );
  document.addEventListener('keydown', e => {
    if (open && e.key === 'Escape') closePop();
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth < MIN_WIDTH) return closePop();
    const pop = document.getElementById(POP_ID);
    const btn = Array.from(document.querySelectorAll<HTMLElement>(`.${BTN_CLASS}`)).find(b => b.getBoundingClientRect().width > 0);
    if (pop && btn) place(pop, btn);
  });
  ensureButton();
}
