import { getForcedRealState, onForcedRealChange } from './forced-real-flag';

/** Accounts shown as "Real Account" display this number everywhere on the site (including DTrader). */
export const REAL_ALIASES: Record<string, string> = {
  DOT94283012: 'ROT92669378',
  DOT93462536: 'ROT92086906',
};
export const realDisplayId = (id: string) => REAL_ALIASES[id] || id;

const originals = new WeakMap<Text, string>();
let started = false;
let queued = false;
let replacedAny = false;

function walk(root: Node, ids: string[]) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  while ((n = w.nextNode())) {
    const t = n as Text;
    const v = t.nodeValue || '';
    if (originals.has(t) && !ids.length) {
      t.nodeValue = originals.get(t)!;
      originals.delete(t);
      continue;
    }
    const hit = ids.find(id => v.includes(id));
    if (!hit) continue;
    originals.set(t, v);
    replacedAny = true;
    t.nodeValue = v.split(hit).join(REAL_ALIASES[hit]);
  }
}

function run() {
  queued = false;
  const { on, accounts } = getForcedRealState();
  const ids = on ? accounts.filter(id => !!REAL_ALIASES[id]) : [];
  if (!document.body) return;
  if (!ids.length && !replacedAny) return;
  walk(document.body, ids);
  if (!ids.length) replacedAny = false;
}

function schedule() {
  if (queued) return;
  queued = true;
  setTimeout(run, 150);
}

export function startAccountAlias(): void {
  if (started || typeof document === 'undefined') return;
  started = true;
  onForcedRealChange(schedule);
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  schedule();
}
