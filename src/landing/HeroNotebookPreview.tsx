import { useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { BookOpen, CheckCircle2, ClipboardList, FileImage, QrCode, XCircle } from 'lucide-react';
import { MathText } from '../math/MathText';
import { getConfiguredAppHost, isLocalHostname } from '../platform/hosts';

type HeroTab = 'sheet' | 'note';

const HERO_TABS: readonly HeroTab[] = ['sheet', 'note'];
const HERO_TAB_IDS: Record<HeroTab, { tab: string; panel: string }> = {
  sheet: { tab: 'hero-notebook-tab-sheet', panel: 'hero-notebook-panel-sheet' },
  note: { tab: 'hero-notebook-tab-note', panel: 'hero-notebook-panel-note' },
};
type CheckResult =
  | { state: 'idle' }
  | { state: 'correct'; exact: boolean; raw: string }
  | { state: 'incorrect'; message: string };

function evaluateFraction(numRaw: string, denRaw: string): CheckResult {
  const num = Number(numRaw.trim());
  const den = Number(denRaw.trim());
  if (
    !Number.isInteger(num) ||
    !Number.isInteger(den) ||
    numRaw.trim() === '' ||
    denRaw.trim() === ''
  ) {
    return {
      state: 'incorrect',
      message: 'Введите целые числа в числитель и знаменатель.',
    };
  }
  if (den === 0) {
    return {
      state: 'incorrect',
      message: 'Знаменатель не может быть равен нулю.',
    };
  }
  if (num * 12 === den * 19) {
    const exact = num === 19 && den === 12;
    return { state: 'correct', exact, raw: `${num}/${den}` };
  }
  return {
    state: 'incorrect',
    message:
      'Пока неверно. Приведите дроби к общему знаменателю $12$: $\\frac{3}{4} = \\frac{9}{12}$, $\\frac{5}{6} = \\frac{10}{12}$.',
  };
}

export function HeroNotebookPreview() {
  const [heroTab, setHeroTab] = useState<HeroTab>('sheet');
  const [numerator, setNumerator] = useState('');
  const [denominator, setDenominator] = useState('');
  const [checkResult, setCheckResult] = useState<CheckResult>({ state: 'idle' });

  const tabRefs = useRef<Record<HeroTab, HTMLButtonElement | null>>({
    sheet: null,
    note: null,
  });

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, currentTab: HeroTab) {
    const currentIndex = HERO_TABS.indexOf(currentTab);
    let nextIndex: number | null = null;

    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % HERO_TABS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + HERO_TABS.length) % HERO_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = HERO_TABS.length - 1;
    }

    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = HERO_TABS[nextIndex];
    setHeroTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  }

  function handleCheck(event: FormEvent) {
    event.preventDefault();
    setCheckResult(evaluateFraction(numerator, denominator));
  }

  function applySample(n: string, d: string) {
    setNumerator(n);
    setDenominator(d);
    setCheckResult(evaluateFraction(n, d));
  }

  return (
    <div className="lp-app-frame" aria-label="Интерактивный пример рабочей тетради">
      <div className="lp-app-frame__bar">
        <div className="lp-app-frame__tabs" role="tablist" aria-label="Вкладки тетради">
          <button
            ref={(element) => {
              tabRefs.current.sheet = element;
            }}
            id={HERO_TAB_IDS.sheet.tab}
            type="button"
            role="tab"
            aria-controls={HERO_TAB_IDS.sheet.panel}
            aria-selected={heroTab === 'sheet'}
            tabIndex={heroTab === 'sheet' ? 0 : -1}
            className={`lp-tab${heroTab === 'sheet' ? ' lp-tab--active' : ''}`}
            onClick={() => setHeroTab('sheet')}
            onKeyDown={(event) => handleTabKeyDown(event, 'sheet')}
          >
            <ClipboardList size={15} aria-hidden="true" />
            Дроби и уравнения
          </button>
          <button
            ref={(element) => {
              tabRefs.current.note = element;
            }}
            id={HERO_TAB_IDS.note.tab}
            type="button"
            role="tab"
            aria-controls={HERO_TAB_IDS.note.panel}
            aria-selected={heroTab === 'note'}
            tabIndex={heroTab === 'note' ? 0 : -1}
            className={`lp-tab${heroTab === 'note' ? ' lp-tab--active' : ''}`}
            onClick={() => setHeroTab('note')}
            onKeyDown={(event) => handleTabKeyDown(event, 'note')}
          >
            <BookOpen size={15} aria-hidden="true" />
            Урок · Дроби
          </button>
        </div>
        <span className="lp-app-frame__host">
          {isLocalHostname(getConfiguredAppHost().split(':')[0] || '')
            ? 'Учебная тетрадь'
            : getConfiguredAppHost()}
        </span>
      </div>

      <div className="lp-sheet-body">
        <div
          id={HERO_TAB_IDS.sheet.panel}
          role="tabpanel"
          aria-labelledby={HERO_TAB_IDS.sheet.tab}
          tabIndex={0}
          hidden={heroTab !== 'sheet'}
        >
          <div className="lp-problem">
            <span className="lp-problem__num" aria-hidden="true">
              01
            </span>
            <div className="lp-problem__content">
              <div className="lp-problem__head">
                <span className="topic-tag">Обыкновенные дроби</span>
                <span className="meta">Автопроверка дроби</span>
              </div>

              <p className="lp-problem__prompt">
                <MathText text="Вычислите сумму $\frac{3}{4} + \frac{5}{6}$ и запишите результат обыкновенной дробью." />
              </p>

              <form className="lp-frac-form" onSubmit={handleCheck}>
                <span className="lp-frac-label" aria-hidden="true">
                  Ответ
                </span>
                <div
                  className={`lp-frac-input${
                    checkResult.state === 'correct'
                      ? ' lp-frac-input--ok'
                      : checkResult.state === 'incorrect'
                        ? ' lp-frac-input--err'
                        : ''
                  }`}
                >
                  <label className="sr-only" htmlFor="lp-demo-num">
                    Числитель
                  </label>
                  <input
                    id="lp-demo-num"
                    className="lp-frac-input__box"
                    type="number"
                    name="numerator"
                    inputMode="numeric"
                    step={1}
                    autoComplete="off"
                    value={numerator}
                    onChange={(e) => {
                      setNumerator(e.target.value);
                      setCheckResult({ state: 'idle' });
                    }}
                  />
                  <span className="lp-frac-input__bar" aria-hidden="true" />
                  <label className="sr-only" htmlFor="lp-demo-den">
                    Знаменатель
                  </label>
                  <input
                    id="lp-demo-den"
                    className="lp-frac-input__box"
                    type="number"
                    name="denominator"
                    inputMode="numeric"
                    step={1}
                    autoComplete="off"
                    value={denominator}
                    onChange={(e) => {
                      setDenominator(e.target.value);
                      setCheckResult({ state: 'idle' });
                    }}
                  />
                </div>

                <div className="lp-frac-controls">
                  <div className="lp-quick-row">
                    <button type="submit" className="btn lp-btn-step">
                      Проверить ответ
                    </button>
                    <button
                      type="button"
                      className={`lp-chip-btn${
                        numerator === '38' && denominator === '24' ? ' lp-chip-btn--active' : ''
                      }`}
                      aria-pressed={numerator === '38' && denominator === '24'}
                      onClick={() => applySample('38', '24')}
                    >
                      38/24
                    </button>
                    <button
                      type="button"
                      className={`lp-chip-btn${
                        numerator === '8' && denominator === '10' ? ' lp-chip-btn--active' : ''
                      }`}
                      aria-pressed={numerator === '8' && denominator === '10'}
                      onClick={() => applySample('8', '10')}
                    >
                      8/10
                    </button>
                  </div>
                </div>
                <p className="lp-frac-hint">
                  Запишите числитель и знаменатель — эквивалентные дроби тоже засчитываются.
                </p>
              </form>

              {checkResult.state === 'correct' ? (
                <div className="lp-feedback lp-feedback--ok" role="status">
                  <CheckCircle2 size={17} aria-hidden="true" />
                  <span>
                    {checkResult.exact ? (
                      <MathText text="Верно. Ответ $\frac{19}{12}$ засчитан." />
                    ) : (
                      <MathText
                        text={`Верно. Запись $${checkResult.raw.replace('/', '\\over ')}$ равна $\\frac{19}{12}$ — проверка учитывает эквивалентные дроби.`}
                      />
                    )}
                  </span>
                </div>
              ) : null}

              {checkResult.state === 'incorrect' ? (
                <div className="lp-feedback lp-feedback--err" role="status">
                  <XCircle size={17} aria-hidden="true" />
                  <span>
                    <MathText text={checkResult.message} />
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div className="lp-problem">
            <span className="lp-problem__num" aria-hidden="true">
              02
            </span>
            <div className="lp-problem__content">
              <div className="lp-problem__head">
                <span className="topic-tag">Квадратные уравнения</span>
                <span className="meta">Развёрнутое решение · до 3 баллов</span>
              </div>
              <p className="lp-problem__prompt">
                <MathText text="Решите уравнение $2x^2 - 7x + 3 = 0$ и прикрепите фотографию решения." />
              </p>
              <div className="lp-attachment-row">
                <span className="lp-attachment-row__file">
                  <FileImage size={16} aria-hidden="true" />
                  <span>tetrad_02.jpg</span>
                  <span className="lp-attachment-row__size num">· 412 КБ</span>
                </span>
                <span className="lp-pill-status lp-pill-status--success">
                  <QrCode size={13} aria-hidden="true" />
                  Загружено по QR
                </span>
              </div>
            </div>
          </div>
        </div>

        <div
          id={HERO_TAB_IDS.note.panel}
          role="tabpanel"
          aria-labelledby={HERO_TAB_IDS.note.tab}
          tabIndex={0}
          hidden={heroTab !== 'note'}
        >
          <div className="lp-note-preview">
            <div className="lp-problem__head">
              <span className="topic-tag">Обыкновенные дроби</span>
              <span className="lp-pill-status lp-pill-status--success">Изучено</span>
            </div>
            <h3 className="lp-note-preview__title">
              Сложение дробей с разными знаменателями
            </h3>
            <div className="lp-callout">
              <span className="lp-callout__label">Правило</span>
              <MathText text="Чтобы сложить дроби с разными знаменателями, их приводят к общему знаменателю, а затем складывают числители: $$\frac{a}{b} + \frac{c}{d} = \frac{ad + bc}{bd}$$" />
            </div>
            <p className="lp-problem__prompt">
              <MathText text="Пример: наименьший общий знаменатель для $4$ и $6$ равен $12$, поэтому $\frac{3}{4} + \frac{5}{6} = \frac{9}{12} + \frac{10}{12} = \frac{19}{12}$." />
            </p>
            <div>
              <button
                type="button"
                className="btn btn--secondary lp-btn-step"
                onClick={() => setHeroTab('sheet')}
              >
                Вернуться к заданию
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
