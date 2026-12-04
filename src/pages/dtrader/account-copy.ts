/** Clicking an account number (like DOT93462536) in DTrader's account menu copies it to the clipboard. */
const ID_RE = /^[A-Z]{2,5}\d{5,}$/;
let started = false;

function copy(text: string) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallback(text));
  }
  return fallback(text);
}

function fallback(text: string) {
  const t = document.createElement('textarea');
  t.value = text;
  t.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(t);
  t.select();
  document.execCommand('copy');
  t.remove();
  return Promise.resolve();
}

function toast(x: number, y: number) {
  const d = document.createElement('div');
  d.className = 'epm-copied';
  d.textContent = 'Copied';
  d.style.left = `${x}px`;
  d.style.top = `${y}px`;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 1200);
}

export function startAccountCopy(): void {
  if (started) return;
  started = true;
  document.addEventListener(
    'click',
    e => {
      let el = e.target as HTMLElement | null;
      for (let i = 0; el && i < 3; i++, el = el.parentElement) {
        if (el.children.length) continue;
        const id = (el.textContent || '').trim();
        if (ID_RE.test(id)) {
          void copy(id).then(() => toast(e.clientX, e.clientY));
          return;
        }
      }
    },
    true
  );
}
