import { DayPicker } from 'react-day-picker';
import { ru } from 'react-day-picker/locale/ru';
import 'react-day-picker/style.css';

export interface DatePickerCalendarProps {
  selected: Date | undefined;
  supportsFinePointer: boolean;
  onSelectDate: (date: Date) => void;
  onSelectToday: () => void;
  onClear: () => void;
}

export function DatePickerCalendar({
  selected,
  supportsFinePointer,
  onSelectDate,
  onSelectToday,
  onClear,
}: DatePickerCalendarProps) {
  return (
    <>
      <DayPicker
        mode="single"
        locale={ru}
        selected={selected}
        defaultMonth={selected}
        autoFocus={supportsFinePointer}
        onSelect={(date) => {
          if (!date) return;
          onSelectDate(date);
        }}
      />
      <div className="app-datepicker__actions">
        <button type="button" className="app-datepicker__action" onClick={onSelectToday}>
          Сегодня
        </button>
        {selected ? (
          <button type="button" className="app-datepicker__action" onClick={onClear}>
            Очистить
          </button>
        ) : null}
      </div>
    </>
  );
}
