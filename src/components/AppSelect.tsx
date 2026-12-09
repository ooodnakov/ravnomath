import { useMemo } from 'react';
import type { ReactNode, Ref } from 'react';
import { Select } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import './app-select.css';

const EMPTY_VALUE_SENTINEL = '__anymath_select_empty__';

export interface AppSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Optional rich ReactNode for dropdown item (e.g. MathText for matching questions) */
  node?: ReactNode;
}

export interface AppSelectProps {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly AppSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  disabled?: boolean;
  className?: string;
  triggerRef?: Ref<HTMLButtonElement>;
}

export function AppSelect({
  id,
  value,
  onValueChange,
  options,
  placeholder,
  ariaLabel,
  ariaInvalid,
  disabled = false,
  className,
  triggerRef,
}: AppSelectProps) {
  const hasEmptyOption = useMemo(
    () => options.some((opt) => opt.value === ''),
    [options],
  );

  const encodedOptions = useMemo(
    () =>
      options.map((opt) => ({
        ...opt,
        encoded: opt.value === '' ? EMPTY_VALUE_SENTINEL : opt.value,
      })),
    [options],
  );

  const baseItems = useMemo(
    () =>
      encodedOptions.map((opt) => ({
        value: opt.encoded,
        label: opt.label,
      })),
    [encodedOptions],
  );

  const encodedValue = useMemo(() => {
    if (value === '') {
      return hasEmptyOption ? EMPTY_VALUE_SENTINEL : null;
    }
    return value;
  }, [value, hasEmptyOption]);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value],
  );

  const handleValueChange = (nextValue: string | null) => {
    if (nextValue === null) return;
    onValueChange(nextValue === EMPTY_VALUE_SENTINEL ? '' : nextValue);
  };

  return (
    <Select.Root
      id={id}
      value={encodedValue}
      onValueChange={handleValueChange}
      items={baseItems}
      disabled={disabled}
    >
      <Select.Trigger
        ref={triggerRef}
        type="button"
        className={className ? `app-select__trigger ${className}` : 'app-select__trigger'}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid ? true : undefined}
        disabled={disabled}
      >
        <Select.Value className="app-select__value" placeholder={placeholder}>
          {() => {
            if (selectedOption) {
              return selectedOption.node ?? selectedOption.label;
            }
            if (placeholder) {
              return placeholder;
            }
            return value;
          }}
        </Select.Value>
        <Select.Icon className="app-select__icon" aria-hidden="true">
          <ChevronDown size={16} />
        </Select.Icon>
      </Select.Trigger>

      <Select.Portal>
        <Select.Positioner
          className="app-select__positioner"
          sideOffset={6}
          collisionPadding={12}
          alignItemWithTrigger={false}
        >
          <Select.Popup className="app-select__popup">
            <Select.List className="app-select__list">
              {encodedOptions.map((opt) => (
                <Select.Item
                  key={opt.encoded}
                  value={opt.encoded}
                  label={opt.label}
                  disabled={opt.disabled}
                  className="app-select__item"
                >
                  <Select.ItemText className="app-select__item-text">
                    {opt.node ?? opt.label}
                  </Select.ItemText>
                  <Select.ItemIndicator className="app-select__item-indicator">
                    <Check size={15} aria-hidden="true" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
