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
    xPercent: 60,
    yPercent: 43,
    label: 'Строка 2 · перенос слагаемого',
    comment:
      'При переносе $3x$ из правой части в левую знак меняется на противоположный: $2x - 3x = 4 + 5$.',
  },
  {
    id: 2,
    tone: 'accent',
    xPercent: 44,
    yPercent: 77,
    label: 'Строка 4 · оформление ответа',
    comment:
      'Деление выполнено верно. После исправления знака в строке 2 получится $-x = 9$, откуда $x = -9$.',
  },
];

export function PhotoReviewPreview() {
  const [activeAnn, setActiveAnn] = useState<1 | 2>(1);

  return (
    <div className="lp-review-board">
      <div className="lp-review-photo-pane">
        <div className="lp-review-photo-bar">
          <span>tetrad_uravnenie.jpg · Попытка 1</span>
          <span className="meta">2 пометки на листе</span>
        </div>

        <div className="lp-notebook-canvas">
          <svg
            className="lp-notebook-svg"
            viewBox="0 0 600 360"
            role="img"
            aria-label="Лист тетради с решением линейного уравнения и двумя пометками преподавателя"
          >
            <defs>
              <pattern id="lp-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                <path
                  d="M 24 0 L 0 0 0 24"
                  fill="none"
                  stroke="#d9e2ea"
                  strokeWidth="1"
                />
              </pattern>
            </defs>
            <rect width="600" height="360" fill="#ffffff" />
            <rect width="600" height="360" fill="url(#lp-grid)" />
            <line x1="56" y1="0" x2="56" y2="360" stroke="#efc2c2" strokeWidth="1.5" />

            {/* Worked student solution lines */}
            <text x="82" y="56" fill="#46535c" fontFamily="Literata, Georgia, serif" fontSize="16">
              Задание 2. Решите уравнение:
            </text>
            <text x="82" y="106" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
              2x − 5 = 3x + 4
            </text>
            <text x="82" y="162" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
              2x + 3x = 4 + 5
            </text>
            <text x="82" y="220" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
              5x = 9
            </text>
            <text x="82" y="280" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
              x = 1,8
            </text>

            {/* Teacher SVG rect annotation on sign error + clean margin leader */}
            <rect
              x="114"
              y="134"
              width="62"
              height="38"
              rx="6"
              fill={activeAnn === 1 ? 'rgba(214, 69, 69, 0.14)' : 'rgba(214, 69, 69, 0.07)'}
              stroke="#d64545"
              strokeWidth={activeAnn === 1 ? '2.5' : '1.75'}
              strokeDasharray={activeAnn === 1 ? undefined : '5 3'}
            />
            <path
              d="M 145 134 L 145 122 L 320 122 L 352 146"
              fill="none"
              stroke="#d64545"
              strokeWidth={activeAnn === 1 ? '2' : '1.5'}
              strokeDasharray="4 3"
            />

            {/* Subtle box on final step + clean margin leader */}
            <rect
              x="74"
              y="252"
              width="102"
              height="40"
              rx="6"
              fill={activeAnn === 2 ? 'rgba(31, 79, 216, 0.12)' : 'rgba(31, 79, 216, 0.05)'}
              stroke="#1f4fd8"
              strokeWidth={activeAnn === 2 ? '2.25' : '1.5'}
            />
            <line
              x1="176"
              y1="276"
              x2="250"
              y2="276"
              stroke="#1f4fd8"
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
