import { useState } from 'react';
import { MathText } from '../math/MathText';

interface DemoAnnotation {
  id: 1 | 2;
  tone: 'mark' | 'accent';
  xPercent: number;
  yPercent: number;
  label: string;
  comment: string;
}

const DEMO_ANNOTATIONS: readonly DemoAnnotation[] = [
  {
    id: 1,
    tone: 'mark',
    xPercent: 70,
    yPercent: 44,
    label: 'Строка 2 · перенос слагаемого',
    comment:
      'При переносе $3x$ из правой части в левую знак меняется на противоположный: $2x - 3x = 4 + 5$.',
  },
  {
    id: 2,
    tone: 'accent',
    xPercent: 52,
    yPercent: 79,
    label: 'Строка 4 · оформление ответа',
    comment:
      'Деление выполнено верно. После исправления знака в строке 2 получится $-x = 9$, откуда $x = -9$.',
  },
];

export function PhotoReviewPreview() {
  const [activeAnn, setActiveAnn] = useState<1 | 2>(1);
  const activeAnnotation = DEMO_ANNOTATIONS[activeAnn - 1];

  return (
    <div className="lp-review-board">
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        Выбрана пометка {activeAnnotation.id}: {activeAnnotation.label}
      </span>
      <div className="lp-review-photo-pane">
        <div className="lp-review-photo-bar">
          <span>tetrad_uravnenie.jpg · Попытка 1</span>
          <span className="meta">2 пометки на листе</span>
        </div>

        <div className="lp-notebook-canvas">
          <svg
            className="lp-notebook-svg"
            viewBox="0 0 520 320"
            role="img"
            aria-label="Лист тетради с решением линейного уравнения и двумя пометками преподавателя"
          >
            <defs>
              <pattern id="lp-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                <path
                  d="M 20 0 L 0 0 0 20"
                  fill="none"
                  stroke="var(--lp-paper-grid, #dce4ec)"
                  strokeWidth="1"
                />
              </pattern>
            </defs>
            <rect width="520" height="320" fill="var(--lp-paper-bg, #ffffff)" />
            <rect width="520" height="320" fill="url(#lp-grid)" />
            <line
              x1="48"
              y1="0"
              x2="48"
              y2="320"
              stroke="var(--lp-paper-margin, #e8b8b8)"
              strokeWidth="1.5"
            />

            {/* Worked student solution lines */}
            <text
              x="68"
              y="48"
              fill="var(--lp-paper-ink-muted, #46535c)"
              fontFamily="Literata, Georgia, serif"
              fontSize="20"
            >
              Задание 2. Решите уравнение:
            </text>
            <text
              x="68"
              y="96"
              fill="var(--lp-paper-ink, #151b20)"
              fontFamily="Literata, Georgia, serif"
              fontSize="27"
            >
              2x − 5 = 3x + 4
            </text>
            <text
              x="68"
              y="152"
              fill="var(--lp-paper-ink, #151b20)"
              fontFamily="Literata, Georgia, serif"
              fontSize="27"
            >
              2x + 3x = 4 + 5
            </text>
            <text
              x="68"
              y="208"
              fill="var(--lp-paper-ink, #151b20)"
              fontFamily="Literata, Georgia, serif"
              fontSize="27"
            >
              5x = 9
            </text>
            <text
              x="68"
              y="264"
              fill="var(--lp-paper-ink, #151b20)"
              fontFamily="Literata, Georgia, serif"
              fontSize="27"
            >
              x = 1,8
            </text>

            {/* Teacher SVG rect annotation on sign error + clean margin leader */}
            <rect
              x="102"
              y="121"
              width="70"
              height="41"
              rx="6"
              fill={
                activeAnn === 1
                  ? 'var(--lp-paper-mark-fill-active, rgba(192, 52, 52, 0.14))'
                  : 'var(--lp-paper-mark-fill, rgba(192, 52, 52, 0.06))'
              }
              stroke="var(--lp-paper-mark, #c03434)"
              strokeWidth={activeAnn === 1 ? '2.5' : '1.75'}
              strokeDasharray={activeAnn === 1 ? undefined : '5 3'}
            />
            <path
              d="M 137 121 L 137 108 L 334 108 L 354 132"
              fill="none"
              stroke="var(--lp-paper-mark, #c03434)"
              strokeWidth={activeAnn === 1 ? '2' : '1.5'}
              strokeDasharray="4 3"
            />

            {/* Subtle box on final step + clean margin leader */}
            <rect
              x="60"
              y="233"
              width="114"
              height="42"
              rx="6"
              fill={
                activeAnn === 2
                  ? 'var(--lp-paper-accent-fill-active, rgba(31, 79, 216, 0.12))'
                  : 'var(--lp-paper-accent-fill, rgba(31, 79, 216, 0.05))'
              }
              stroke="var(--lp-paper-accent, #1f4fd8)"
              strokeWidth={activeAnn === 2 ? '2.25' : '1.5'}
              strokeDasharray={activeAnn === 2 ? undefined : '5 3'}
            />
            <line
              x1="174"
              y1="254"
              x2="254"
              y2="254"
              stroke="var(--lp-paper-accent, #1f4fd8)"
              strokeWidth={activeAnn === 2 ? '2' : '1.5'}
              strokeDasharray="4 3"
            />
          </svg>

          {DEMO_ANNOTATIONS.map((ann) => (
            <button
              key={ann.id}
              type="button"
              className={`lp-pin-hotspot${activeAnn === ann.id ? ' lp-pin-hotspot--active' : ''}`}
              style={{ left: `${ann.xPercent}%`, top: `${ann.yPercent}%` }}
              aria-label={`Пометка ${ann.id}: ${ann.label}`}
              aria-pressed={activeAnn === ann.id}
              onClick={() => setActiveAnn(ann.id)}
            >
              <span className={`lp-pin-badge lp-pin-badge--${ann.tone}`} aria-hidden="true">
                {ann.id}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="lp-review-side">
        <div className="lp-review-side__top">
          <div>
            <h3 className="lp-review-side__title">Линейные уравнения · Задача 2</h3>
            <span className="meta">Оценка по критериям: 1 из 3 баллов</span>
          </div>
          <span className="lp-pill-status lp-pill-status--warn">На доработку</span>
        </div>

        <div className="lp-ann-list">
          {DEMO_ANNOTATIONS.map((ann) => (
            <button
              key={ann.id}
              type="button"
              className={`lp-ann-item${
                activeAnn === ann.id ? ` lp-ann-item--active lp-ann-item--${ann.tone}` : ''
              }`}
              aria-pressed={activeAnn === ann.id}
              onClick={() => setActiveAnn(ann.id)}
            >
              <span
                className={`lp-ann-item__num lp-ann-item__num--${ann.tone}`}
                aria-hidden="true"
              >
                {ann.id}
              </span>
              <span className="lp-ann-item__body">
                <span className="lp-ann-item__meta">{ann.label}</span>
                <span>
                  <MathText text={ann.comment} />
                </span>
              </span>
            </button>
          ))}
        </div>

        <div className="lp-verdict-strip" aria-label="Варианты вердикта преподавателя">
          <span className="lp-verdict-pill">Верно</span>
          <span className="lp-verdict-pill">Частично</span>
          <span className="lp-verdict-pill">Неверно</span>
          <span className="lp-verdict-pill lp-verdict-pill--selected">На доработку</span>
        </div>

        <div className="lp-kbd-row">
          <span className="lp-kbd-group">
            <span>Переход по задачам в проверке:</span>
            <kbd className="lp-kbd">J</kbd>
            <kbd className="lp-kbd">K</kbd>
          </span>
          <span>Повторная попытка сохраняет историю прошлых пометок.</span>
        </div>
      </div>
    </div>
  );
}
