/** Adds a small copy icon next to each account number (like DOT93462536) in DTrader's account menu. */
const ID_RE = /^[A-Z]{2,5}\d{5,}$/;
const SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const OK =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#22d39a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>';
let started = false;

function copy(text: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const t = document.createElement('textarea');
  t.value = text;
  t.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(t);
  t.select();
  document.execCommand('copy');
  t.remove();
  return Promise.resolve();
}

function scan() {
  document.querySelectorAll<HTMLElement>('body *').forEach(el => {
    if (el.children.length || el.dataset.epmCopy) return;
    const id = (el.textContent || '').trim();
    if (!ID_RE.test(id)) return;
    if (el.closest('input,textarea,.epm-copy-btn')) return;
    el.dataset.epmCopy = '1';
    const b = document.createElement('span');
    b.className = 'epm-copy-btn';
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', 'Copy account number');
    b.title = 'Copy account number';
    b.innerHTML = SVG;
    const stop = (e: Event) => {
      e.stopPropagation();
      e.preventDefault();
    };
    b.addEventListener('mousedown', stop);
    b.addEventListener('pointerdown', stop);
    b.addEventListener('click', e => {
      stop(e);
      void copy(id).then(() => {
        b.innerHTML = OK;
        setTimeout(() => (b.innerHTML = SVG), 1400);
      });
    });
    el.insertAdjacentElement('afterend', b);
  });
}

export function startAccountCopy(): void {
  if (started) return;
  started = true;
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      scan();
    }, 400);
  }).observe(document.body, { childList: true, subtree: true });
  scan();
}
