export function TerminalPinReadout({ length, entered }: { length: number; entered: number }) {
  return (
    <div aria-hidden="true" className="td-pin-readout">
      <span className="td-pin-prompt">&gt;</span>
      <div className="td-pin-cells" style={{ gridTemplateColumns: `repeat(${length}, minmax(0, 1fr))` }}>
        {Array.from({ length }, (_, index) => (
          <span key={index} data-filled={index < entered} data-next={index === entered}>
            {index < entered ? "●" : "_"}
          </span>
        ))}
      </div>
    </div>
  );
}

interface TerminalPinInputProps {
  value: string;
  length: number;
  onChange: (value: string) => void;
  label: string;
  disabled: boolean;
  autoFocus?: boolean;
}

export function TerminalPinInput({ value, length, onChange, label, disabled, autoFocus }: TerminalPinInputProps) {
  return (
    <div className="td-pin-input">
      <TerminalPinReadout length={length} entered={value.length} />
      <input
        aria-label={label}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        disabled={disabled}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value.replace(/[^0-9]/g, "").slice(0, length))}
      />
    </div>
  );
}
