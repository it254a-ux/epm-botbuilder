import { useLiveDigitSnapshot } from '@/external/rise-fall-dtrader/lib/live-digit-store';

interface DigitPickerProps {
  label?: string;
  selectedDigit: number;
  onSelect: (digit: number) => void;
  disabled?: boolean;
}

/** Auto panel: pick the digit to trade on (0-9). The digit the market just ended on glows, so the choice can be made against the live feed. */
export function DigitPicker({ label, selectedDigit, onSelect, disabled }: DigitPickerProps) {
  const { lastDigit } = useLiveDigitSnapshot();
  return (
    <div className="epm-digit-picker">
      {label && <p className="text-[10px] text-muted-foreground">{label}</p>}
      <div className="epm-digit-picker__row" role="radiogroup" aria-label={label || "Digit"}>
        {Array.from({ length: 10 }, (_, d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={selectedDigit === d}
            disabled={disabled}
            onClick={() => onSelect(d)}
            className={`epm-digit-picker__btn${selectedDigit === d ? ' is-selected' : ''}${lastDigit === d ? ' is-live' : ''}`}
          >
            {d}
          </button>
        ))}
      </div>
    </div>
  );
}
