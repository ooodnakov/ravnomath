import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Sigma, X } from 'lucide-react';
import { MathFormula } from '../math/MathText';
import { FORMULA_COLORS, FORMULA_PRESETS } from './katexToSvg';
import type { FormulaSizePreset } from './katexToSvg';

export interface FormulaInsertResult {
  latex: string;
  color: string;
  sizePreset: FormulaSizePreset;
}

export interface FormulaInsertDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialLatex?: string;
  initialColor?: string;
  initialSizePreset?: FormulaSizePreset;
  isEditing?: boolean;
  onSubmit: (result: FormulaInsertResult) => void;
}

const SIZE_OPTIONS: ReadonlyArray<{ id: FormulaSizePreset; label: string }> = [
  { id: 'normal', label: 'Обычный' },
  { id: 'large', label: 'Крупный' },
  { id: 'display', label: 'Заголовок' },
];

export function FormulaInsertDialog({
  open,
  onOpenChange,
  initialLatex = '',
  initialColor = FORMULA_COLORS[0].color,
  initialSizePreset = 'large',
  isEditing = false,
  onSubmit,
}: FormulaInsertDialogProps) {
  const [latex, setLatex] = useState(initialLatex);
  const [color, setColor] = useState(initialColor);
  const [sizePreset, setSizePreset] = useState<FormulaSizePreset>(initialSizePreset);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const inputId = useId();

  useEffect(() => {
    if (!open) return;
    setLatex(initialLatex);
    setColor(initialColor || FORMULA_COLORS[0].color);
    setSizePreset(initialSizePreset || 'large');
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, initialLatex, initialColor, initialSizePreset]);

  const trimmed = latex.trim();

  const handleSubmit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!trimmed) return;
    onSubmit({ latex: trimmed, color, sizePreset });
    onOpenChange(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      handleSubmit();
    }
  };

  const insertPreset = (snippet: string) => {
    setLatex((prev) => (prev.trim() ? `${prev.trim()} ${snippet}` : snippet));
    inputRef.current?.focus();
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="wb-formula-backdrop" />
        <Dialog.Popup className="sheet wb-formula-dialog">
          <div className="wb-formula-dialog__head">
            <div className="wb-formula-dialog__title-row">
              <Sigma size={18} aria-hidden="true" />
              <Dialog.Title className="wb-formula-dialog__title">
                {isEditing ? 'Изменить формулу LaTeX' : 'Вставить формулу LaTeX'}
              </Dialog.Title>
            </div>
            <Dialog.Close
              type="button"
              className="btn btn--ghost wb-formula-dialog__close"
              aria-label="Закрыть окно формулы"
            >
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <form className="wb-formula-dialog__form" onSubmit={handleSubmit}>
            <div className="wb-formula-dialog__presets" aria-label="Шаблоны формул">
              {FORMULA_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="wb-formula-preset"
                  onClick={() => insertPreset(preset.latex)}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <label className="wb-formula-dialog__label" htmlFor={inputId}>
              Выражение LaTeX
            </label>
            <textarea
              id={inputId}
              ref={inputRef}
              className="wb-formula-dialog__textarea"
              rows={3}
              value={latex}
              onChange={(event) => setLatex(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Например: \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}"
              spellCheck={false}
            />

            <div className="wb-formula-dialog__options">
              <div className="wb-formula-dialog__option-group">
                <span className="wb-formula-dialog__option-label">Размер</span>
                <div className="wb-formula-size-group" role="radiogroup" aria-label="Размер формулы">
                  {SIZE_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={sizePreset === option.id}
                      className={`wb-formula-size-btn${sizePreset === option.id ? ' is-active' : ''}`}
                      onClick={() => setSizePreset(option.id)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="wb-formula-dialog__option-group">
                <span className="wb-formula-dialog__option-label">Цвет чернил</span>
                <div className="wb-formula-color-group" role="radiogroup" aria-label="Цвет формулы">
                  {FORMULA_COLORS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={color === item.color}
                      aria-label={item.label}
                      title={item.label}
                      className={`wb-formula-swatch${color === item.color ? ' is-active' : ''}`}
                      style={{ '--swatch-color': item.color } as React.CSSProperties}
                      onClick={() => setColor(item.color)}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="wb-formula-preview" aria-live="polite">
              <span className="wb-formula-preview__caption">Предпросмотр</span>
              <div
                className="wb-formula-preview__stage"
                style={{ color }}
              >
                {trimmed ? (
                  <MathFormula value={trimmed} display />
                ) : (
                  <span className="muted">Введите формулу выше или выберите шаблон.</span>
                )}
              </div>
            </div>

            <div className="wb-formula-dialog__foot">
              <span className="wb-formula-dialog__hint muted">Ctrl + Enter — вставить</span>
              <div className="wb-formula-dialog__actions">
                <Dialog.Close type="button" className="btn btn--ghost">
                  Отмена
                </Dialog.Close>
                <button type="submit" className="btn btn--primary" disabled={!trimmed}>
                  {isEditing ? 'Обновить на доске' : 'Добавить на доску'}
                </button>
              </div>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
