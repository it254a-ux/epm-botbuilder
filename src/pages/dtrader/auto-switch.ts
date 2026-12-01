/**
 * Manual / Auto switch for the Dtrader tab.
 *
 * Adds a small two-button row (Manual | Auto) just above Deriv's "How to trade ...?" link. "Manual" is the normal Dtrader screen,
 * untouched. "Auto" lays the old Dtrader's automated bots (Rise/Fall, Digits, Accumulators) over the Dtrader screen. The bots
 * screen is built once, the first time Auto is pressed, and then only hidden when you go back to Manual, so a running bot keeps
 * running while you watch the chart.
 */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

const COLUMN = '.derivatives-trader .trade-params';
const BAR_CLASS = 'epm-mode';
const PANE_ID = 'epm-auto-pane';

let started = false;
let mode: 'manual' | 'auto' = 'manual';
let pane: HTMLElement | null = null;
let mounted = false;

const BOT_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V4.5M9.5 4.5h5"/><circle cx="9" cy="13.5" r="1.2" fill="currentColor"/><circle cx="15" cy="13.5" r="1.2" fill="currentColor"/><path d="M9.5 16.5h5"/></svg>';
const HAND_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 18V9m5 9V6m5 12V8m5 10V11"/><path d="M3 20h18"/></svg>';

function makeBar(): HTMLElement {
  const bar = document.createElement('div');
  bar.className = BAR_CLASS;
  bar.innerHTML =
    `<button type="button" data-mode="manual" class="epm-mode__btn">${HAND_ICON}<span>Manual</span></button>` +
    `<button type="button" data-mode="auto" class="epm-mode__btn" title="Automation (bots)">${BOT_ICON}<span>Auto</span></button>`;
  bar.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest('button[data-mode]') as HTMLElement | null;
    if (b) setMode(b.dataset.mode === 'auto' ? 'auto' : 'manual');
  });
  return bar;
}

/**
 * Keeps the trading column (Duration / Stake / Buy, or the bots view) exactly as tall as the visible screen, so only that
 * column scrolls, not the whole page. In Auto the column is fixed to the screen height (the bots view fills it and scrolls
 * inside itself); in Manual it grows with its content up to the screen height and then scrolls.
 */
function fitPane() {
  alignBar();
  tightenGuide();
  const col = document.querySelector(COLUMN) as HTMLElement | null;
  if (!col || !document.body.classList.contains('epm-dtrader-active')) return;
  if (col.getBoundingClientRect().width === 0) return;
  holdPageStill();
  if (pane && mode === 'manual') sampleManual(pane);
  const room = Math.max(240, Math.round(window.innerHeight - col.getBoundingClientRect().top - 8));
  col.style.maxHeight = `${room}px`;
  if (mode === 'auto') {
    col.style.height = `${room}px`;
    col.style.overflowY = 'hidden';
  } else {
    col.style.height = '';
    col.style.overflowY = 'auto';
  }
}

function paint() {
  document.querySelectorAll(`.${BAR_CLASS} .epm-mode__btn`).forEach(el => {
    el.classList.toggle('is-on', (el as HTMLElement).dataset.mode === mode);
  });
}

function ensurePane(): HTMLElement | null {
  if (pane && pane.isConnected && pane.parentElement?.matches(COLUMN)) return pane;
  const root = document.querySelector(COLUMN) as HTMLElement | null;
  if (!root) return null;
  if (getComputedStyle(root).position === 'static') root.style.position = 'relative';
  if (pane) {
    root.appendChild(pane); // Deriv rebuilt its column: move the bots view into the new one (the bots keep running)
    return pane;
  }
  pane = document.createElement('div');
  pane.id = PANE_ID;
  const head = makeBar();
  head.classList.add('epm-mode--pane');
  const body = document.createElement('div');
  body.className = 'epm-auto-pane__body';
  // Something on the page swallows the mouse wheel over this area, so scroll the bots view by hand
  pane.addEventListener(
    'wheel',
    e => {
      if (e.ctrlKey || e.deltaY === 0) return;
      let t = e.target as HTMLElement | null;
      while (t && t !== body) {
        if (t.scrollHeight > t.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(t).overflowY)) return; // a list that scrolls itself
        t = t.parentElement;
      }
      if (body.scrollHeight <= body.clientHeight) return;
      body.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      e.preventDefault();
      e.stopPropagation();
    },
    { passive: false }
  );
  pane.append(head, body);
  root.appendChild(pane);
  return pane;
}

function setMode(next: 'manual' | 'auto') {
  mode = next;
  if (next === 'auto') {
    const p = ensurePane();
    if (!p) return;
    sampleManual(p);
    p.style.display = 'flex';
    if (!mounted) {
      mounted = true;
      const body = p.querySelector('.epm-auto-pane__body') as HTMLElement;
      body.innerHTML = '<div class="epm-auto-pane__load">Loading bots&hellip;</div>';
      void import('./classic-bots')
        .then(m => {
          body.innerHTML = '';
          createRoot(body).render(createElement(m.default));
        })
        .catch(() => {
          mounted = false;
          body.innerHTML = '<div class="epm-auto-pane__load">Could not load the bots. Press Auto again.</div>';
        });
    }
  } else if (pane) {
    pane.style.display = 'none';
  }
  fitPane();
  paint();
}

/**
 * Manual's Manual / Auto bar starts exactly where Auto's bar starts. The Auto screen is laid over the trading column from its
 * very edge (no padding), so its bar sits at the column's top-left corner with the margins set in dtrader-host.css
 * (".epm-mode--pane"); Manual's bar sits inside the column's padding. This measures the Manual bar and nudges it, with margins,
 * until its top, left and right edges are on the same lines as Auto's. Only the Manual bar is moved; Auto is not touched.
 */
function alignBar() {
  const col = document.querySelector(COLUMN) as HTMLElement | null;
  const bar = col?.querySelector('.epm-mode:not(.epm-mode--pane)') as HTMLElement | null;
  if (!col || !bar || col.getBoundingClientRect().width === 0) return;
  // where the Auto bar goes: read its margins from its own rule (same numbers even before the Auto screen has been opened)
  const ref = document.querySelector('#epm-auto-pane > .epm-mode--pane') as HTMLElement | null;
  const rs = ref ? getComputedStyle(ref) : null;
  const wantLeft = rs ? parseFloat(rs.marginLeft) || 0 : 10;
  const wantRight = rs ? parseFloat(rs.marginRight) || 0 : 6;
  const cr = col.getBoundingClientRect();
  const padLeft = cr.left + col.clientLeft; // inside the column's border, scrollbar excluded
  const padRight = padLeft + col.clientWidth;
  const padTop = cr.top + col.clientTop;
  const br = bar.getBoundingClientRect();
  const bs = getComputedStyle(bar);
  const apply = (prop: string, current: number, delta: number) => {
    if (Math.abs(delta) < 0.5) return;
    bar.style.setProperty(prop, `${Math.round((current + delta) * 10) / 10}px`, 'important');
  };
  apply('margin-top', parseFloat(bs.marginTop) || 0, padTop - br.top);
  apply('margin-left', parseFloat(bs.marginLeft) || 0, padLeft + wantLeft - br.left);
  apply('margin-right', parseFloat(bs.marginRight) || 0, br.right - (padRight - wantRight));
}

/**
 * The "How to trade ...?" link sits in the trading column's flow with the column's gap (plus the Manual bar's and the trade type
 * button's margins) on both sides, which leaves a wide empty band around it. This cuts the space above and the space below the link
 * to half. It measures each natural gap with the link's own margin taken out, so running it again never shrinks it any further.
 */
function tightenGuide() {
  const link = document.querySelector('.derivatives-trader .trade-params > .guide-link') as HTMLElement | null;
  if (!link || link.getBoundingClientRect().width === 0) return;
  const lr = link.getBoundingClientRect();
  const ls = getComputedStyle(link);
  const set = (prop: string, current: number, natural: number) => {
    if (natural <= 0) return;
    const want = -natural / 2;
    if (Math.abs(want - current) >= 0.5) link.style.setProperty(prop, `${Math.round(want * 10) / 10}px`, 'important');
  };
  const prev = link.previousElementSibling as HTMLElement | null;
  const next = link.nextElementSibling as HTMLElement | null;
  const mt = parseFloat(ls.marginTop) || 0;
  const mb = parseFloat(ls.marginBottom) || 0;
  // read both gaps first, then change anything: moving the top would otherwise shift what the bottom is measured against
  const above = prev ? lr.top - prev.getBoundingClientRect().bottom - mt : 0;
  const below = next ? next.getBoundingClientRect().top - lr.bottom - mb : 0;
  if (prev) set('margin-top', mt, above);
  if (next) set('margin-bottom', mb, below);
}

function ensureBar() {
  const link = document.querySelector('.derivatives-trader .guide-link') as HTMLElement | null;
  if (!link || !link.parentElement) return;
  if (link.previousElementSibling?.classList.contains(BAR_CLASS)) return;
  link.parentElement.insertBefore(makeBar(), link);
  paint();
  fitPane();
}

/**
 * Copies the real Manual look onto the bots view: it reads the live Duration / Stake fields (text sizes, weights, colours, box
 * colour, corners, height) and the column's side margins, and hands them to the bots view as CSS variables, so Auto is the same
 * as Manual instead of an imitation of it.
 */
function leaf(root: Element, re: RegExp): HTMLElement | null {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (re.test((n.nodeValue || '').trim()) && n.parentElement && n.parentElement.getBoundingClientRect().width > 0) return n.parentElement;
  }
  return null;
}
function boxOf(el: HTMLElement, stop: Element): HTMLElement {
  let best = el;
  for (let n: HTMLElement | null = el; n && n !== stop; n = n.parentElement) {
    const c = getComputedStyle(n);
    if (c.backgroundColor && c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.backgroundColor !== 'transparent') return n;
    best = n;
  }
  return best;
}
function sampleManual(pane: HTMLElement) {
  const col = document.querySelector(COLUMN) as HTMLElement | null;
  if (!col || col.getBoundingClientRect().width === 0) return;
  const label = leaf(col, /^Duration$/) || leaf(col, /^Stake$/);
  const value = leaf(col, /^\d+\s*(tick|ticks|seconds|minutes)$/i) || leaf(col, /^[\d.]+\s*USD$/);
  const bar = col.querySelector('.epm-mode:not(.epm-mode--pane)') as HTMLElement | null;
  const set = (k: string, v: string) => v && pane.style.setProperty(k, v);
  if (label) {
    const c = getComputedStyle(label);
    set('--epm-fs-label', c.fontSize);
    set('--epm-fw-label', c.fontWeight);
    set('--epm-col-label', c.color);
    set('--epm-lh-label', c.lineHeight);
    const box = boxOf(label, col);
    const b = getComputedStyle(box);
    set('--epm-box-bg', b.backgroundColor);
    set('--epm-box-radius', b.borderRadius);
    set('--epm-box-h', `${Math.round(box.getBoundingClientRect().height)}px`);
    set('--epm-pad-x', `${Math.round(label.getBoundingClientRect().left - box.getBoundingClientRect().left)}px`);
  }
  if (value) {
    const c = getComputedStyle(value);
    set('--epm-fs-val', c.fontSize);
    set('--epm-fw-val', c.fontWeight);
    set('--epm-col-val', c.color);
    set('--epm-lh-val', c.lineHeight);
  }
  const ref = bar || (label ? boxOf(label, col) : null);
  if (ref) {
    const r = ref.getBoundingClientRect();
    const cr = col.getBoundingClientRect();
    set('--epm-pad-l', `${Math.min(24, Math.max(0, Math.round(r.left - cr.left)))}px`);
    set('--epm-pad-r', `${Math.min(24, Math.max(0, Math.round(cr.right - r.right)))}px`);
  }
}

/**
 * Everything around the trading column is made unscrollable ("clip" cannot be scrolled by anything, not even by a field being
 * focused), so the page cannot shift when the bots view opens. It is undone again when Dtrader is not the page being looked at.
 */
const clipped = new Set<HTMLElement>();
function lockAncestors(on: boolean) {
  if (!on) {
    clipped.forEach(el => el.style.removeProperty('overflow'));
    clipped.clear();
    return;
  }
  const col = document.querySelector(COLUMN) as HTMLElement | null;
  if (!col) return;
  for (let el: HTMLElement | null = col.parentElement; el; el = el.parentElement) {
    if (clipped.has(el)) continue;
    const o = getComputedStyle(el).overflow;
    if (o.includes('auto') || o.includes('scroll') || o.includes('hidden') || el === document.body || el === document.documentElement) {
      el.style.setProperty('overflow', 'clip', 'important');
      clipped.add(el);
    }
  }
}

/** On a computer the Dtrader tab never scrolls as a page: anything that got scrolled around the trading column is put back at the top. */
function holdPageStill(e?: Event) {
  if (!document.body.classList.contains('epm-dtrader-active') || window.innerWidth < 1024) {
    lockAncestors(false);
    return;
  }
  lockAncestors(true);
  const col = document.querySelector(COLUMN) as HTMLElement | null;
  if (!col || col.getBoundingClientRect().width === 0) return;
  const target = e?.target;
  if (target instanceof Element) {
    if (target.contains(col) && target.scrollTop > 0) target.scrollTop = 0;
    return;
  }
  for (let el: HTMLElement | null = col.parentElement; el; el = el.parentElement) {
    if (el.scrollTop > 0) el.scrollTop = 0;
  }
  if (window.scrollY > 0) window.scrollTo(0, 0);
}

export function startAutoSwitch(): void {
  if (started) return;
  started = true;
  // load the bots screen in the background so the first press of Auto opens instantly
  window.setTimeout(() => void import('./classic-bots').catch(() => undefined), 4000);
  document.addEventListener('scroll', e => (e.target === document ? holdPageStill() : holdPageStill(e)), true);
  window.addEventListener('resize', fitPane);
  window.setInterval(fitPane, 1500);
  let queued = false;
  const run = () => {
    queued = false;
    ensureBar();
    tightenGuide();
  };
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(run);
  }).observe(document.body, { childList: true, subtree: true });
  run();
}
