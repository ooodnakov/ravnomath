import { useState } from 'react';
import { DayPicker } from 'react-day-picker';
import { ru } from 'date-fns/locale';
import { Popover } from '@base-ui/react/popover';
import { CalendarDays } from 'lucide-react';
import 'react-day-picker/style.css';
import './date-picker.css';

const RU_DATE = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

const RU_LOCALE = {
  ...ru,
  labels: {
    labelNext: 'Следующий месяц',
    labelPrevious: 'Предыдущий месяц',
    labelGrid: 'Календарь',
  },
};

function parseIsoDate(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function toIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export interface DatePickerProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
}

export function DatePicker({
  id,
  value,
  onChange,
  disabled,
  placeholder = 'Дата',
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const selected = parseIsoDate(value);
  const label = selected ? RU_DATE.format(selected).replace(/\s*г\.$/, '') : placeholder;
  const supportsFinePointer =
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: fine)').matches);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        id={id}
        className="input app-datepicker__trigger"
        disabled={disabled}
        data-empty={selected ? undefined : true}
      >
        <span className="app-datepicker__value">{label}</span>
        <CalendarDays size={16} className="app-datepicker__icon" aria-hidden="true" />
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={10}
          className="app-datepicker__positioner"
        >
          <Popover.Popup className="app-datepicker__popup">
            <DayPicker
              mode="single"
              locale={RU_LOCALE}
              selected={selected}
              defaultMonth={selected}
              autoFocus={supportsFinePointer}
              onSelect={(date) => {
                if (!date) return;
                onChange(toIsoDate(date));
                setOpen(false);
              }}
            />
            <div className="app-datepicker__actions">
              <button
                type="button"
                className="app-datepicker__action"
                onClick={() => {
                  onChange(toIsoDate(new Date()));
                  setOpen(false);
                }}
              >
                Сегодня
              </button>
              {selected ? (
                <button
                  type="button"
                  className="app-datepicker__action"
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                >
                  Очистить
                </button>
              ) : null}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
