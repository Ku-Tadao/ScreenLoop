import { useId, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';

export function SettingWarning({ children }: { children: ReactNode }) {
  return (
    <p className="setting-warning" role="status">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

interface SettingRowProps {
  label: ReactNode;
  help?: ReactNode;
  warning?: ReactNode;
  children: ReactNode;
}

export function SettingRow({ label, help, warning, children }: SettingRowProps) {
  return (
    <div className="setting-row">
      <div className="min-w-0">
        <div className="setting-label">{label}</div>
        {help && <p className="setting-help">{help}</p>}
      </div>
      <div className="min-w-0">{children}</div>
      {warning && <SettingWarning>{warning}</SettingWarning>}
    </div>
  );
}

interface SettingToggleProps {
  name: string;
  label: ReactNode;
  help?: ReactNode;
  warning?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function SettingToggle({
  name,
  label,
  help,
  warning,
  checked,
  onChange,
}: SettingToggleProps) {
  const id = useId();
  return (
    <div className="setting-row setting-row-toggle">
      <div className="min-w-0">
        <label htmlFor={id} className="setting-label block cursor-pointer">
          {label}
        </label>
        {help && (
          <p id={`${id}-help`} className="setting-help">
            {help}
          </p>
        )}
      </div>
      <input
        id={id}
        type="checkbox"
        role="switch"
        name={name}
        aria-describedby={help ? `${id}-help` : undefined}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="toggle toggle-primary toggle-sm"
      />
      {warning && <SettingWarning>{warning}</SettingWarning>}
    </div>
  );
}

interface RadioGroupProps<T extends string | number> {
  label: string;
  options: Array<{ value: T; label: ReactNode; description?: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  className: string;
}

// Native radios, so arrow keys, Tab and screen readers work without extra code.
export function RadioGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
  className,
}: RadioGroupProps<T>) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className={className}>
      {options.map((option) => (
        <label key={option.value} className="setting-choice">
          <input
            type="radio"
            name={name}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <span className="min-w-0">
            <span className="block">{option.label}</span>
            {option.description && <span className="setting-help block">{option.description}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}
