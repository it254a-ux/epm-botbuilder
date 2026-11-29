import { useEffect, useRef, useState } from 'react';

/**
 * A small dropdown used by the bots view, where space is tight. It is drawn by us (not the browser's plain list), so the
 * pop-up can be styled: see ".epm-sel__*" in src/pages/dtrader/dtrader-host.css.
 */
export function CompactSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const current = options.find(o => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const choose = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setActive(Math.max(0, options.findIndex(o => o.value === value)));
        setOpen(true);
      } else {
        setActive(i => (e.key === 'ArrowDown' ? Math.min(options.length - 1, i + 1) : Math.max(0, i - 1)));
      }
    } else if ((e.key === 'Enter' || e.key === ' ') && open) {
      e.preventDefault();
      if (options[active]) choose(options[active].value);
    }
  };

  return (
    <div ref={wrapRef} className="epm-half epm-sel relative block w-full min-w-0" onKeyDown={onKeyDown}>
      <span className="epm-sel__label mb-0.5 block text-[10px] text-muted-foreground">{label}</span>
      <button
        type="button"
        className="epm-sel__btn"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setActive(Math.max(0, options.findIndex(o => o.value === value)));
          setOpen(o => !o);
        }}
      >
        <span className="epm-sel__value">{current?.label}</span>
        <svg className="epm-sel__chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="epm-sel__list" role="listbox" aria-label={label}>
          {options.map((o, i) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              data-active={i === active ? 'true' : undefined}
              className="epm-sel__opt"
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(o.value)}
            >
              <span className="epm-sel__text">{o.label}</span>
              <svg className="epm-sel__tick" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2.5 6.4 5 8.9l4.5-5.3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
