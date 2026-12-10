import { lazy, Suspense, useEffect, useId, useMemo, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  HelpCircle,
  RotateCcw,
  Triangle,
  XCircle,
} from 'lucide-react';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { isPlainLeftClick, navigate } from '../navigation';
import {
  buildAppHref,
  getDisplayLandingHost,
  isExternalAppNavigation,
  isLocalHostname,
} from '../platform/hosts';
import type { SelfCheck } from '../types';
import './landing.css';

const GeometryModel = lazy(() => import('../math/GeometryModel'));

const SANDBOX_LESSON_MD = `> **Правило.** Чтобы сложить дроби с разными знаменателями, найдите их общий знаменатель (удобнее всего — наименьшее общее кратное), умножьте числитель и знаменатель каждой дроби на дополнительный множитель и сложите числители:
> $$\\frac{a}{b} + \\frac{c}{d} = \\frac{ad + bc}{bd}$$

### Как действовать по шагам

1. Найдите наименьший общий знаменатель (НОК знаменателей).
2. Для каждой дроби вычислите дополнительный множитель — разделите общий знаменатель на её прежний знаменатель.
3. Умножьте числитель и знаменатель на дополнительный множитель и сложите полученные числители.
4. Если итоговую дробь можно сократить, разделите числитель и знаменатель на их наибольший общий делитель.

> **Пример.** Сложим $\\frac{1}{6}$ и $\\frac{1}{4}$. Наименьший общий знаменатель для $6$ и $4$ равен $12$:
> $$\\begin{aligned}\\frac{1}{6} + \\frac{1}{4} &= \\frac{1 \\cdot 2}{12} + \\frac{1 \\cdot 3}{12} \\\\[6pt] &= \\frac{2 + 3}{12} = \\frac{5}{12}\\end{aligned}$$

> **Важно.** Знаменатели никогда не складываются напрямую: $\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}$, а не $\\frac{2}{5}$.`;

const SAMPLE_NOTES = [
  {
    id: 'n1',
    num: 1,
    quote: 'наименьшее общее кратное знаменателей',
    note: 'Когда знаменатели невелики, удобно перебирать кратные большего из них: для 6 и 8 сразу проверяю 8, 16, 24 — на 6 делится 24.',
  },
  {
    id: 'n2',
    num: 2,
    quote: 'если итоговую дробь можно сократить',
    note: 'После сложения всегда проверяю, делятся ли числитель и знаменатель на 2, 3 или 5.',
  },
] as const;

const CHOICE_OPTIONS = ['14', '24', '48', '12'] as const;

const SELF_CHECK_LABELS: Record<SelfCheck, string> = {
  alone: 'Самостоятельно',
  hint: 'С подсказкой',
  stuck: 'Не получилось',
};

const SELF_CHECK_ORDER: ReadonlyArray<SelfCheck> = ['alone', 'hint', 'stuck'];

function parseIntStrict(raw: string): number | null {
  const clean = raw.trim().replace(/\u2212/g, '-');
  if (!/^-?\d+$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isSafeInteger(n) ? n : null;
}

function parseNumberStrict(raw: string): number | null {
  const clean = raw.trim().replace(/\u2212/g, '-').replace(',', '.');
  if (!clean) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

function checkFractionEqual(numRaw: string, denRaw: string, targetNum: number, targetDen: number): {
  answered: boolean;
  correct: boolean;
  reducible: boolean;
} {
  if (!numRaw.trim() && !denRaw.trim()) {
    return { answered: false, correct: false, reducible: false };
  }
  const n = parseIntStrict(numRaw);
  const d = parseIntStrict(denRaw);
  if (n === null || d === null || d === 0) {
    return { answered: true, correct: false, reducible: false };
  }
  const eq = n * targetDen === targetNum * d;
  return {
    answered: true,
    correct: eq,
    reducible: eq && Math.abs(d) !== Math.abs(targetDen),
  };
}

function AppLink({
  path,
  className,
  children,
}: {
  path: string;
  className: string;
  children: ReactNode;
}) {
  const href = buildAppHref(path);
  const external = isExternalAppNavigation();

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (external) return;
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(path);
  }

  return (
    <a href={href} className={className} onClick={handleClick}>
      {children}
    </a>
  );
}

function LocalLink({
  to,
  className,
  ariaCurrent,
  children,
}: {
  to: string;
  className: string;
  ariaCurrent?: 'page';
  children: ReactNode;
}) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(to);
  }

  return (
    <a href={to} className={className} aria-current={ariaCurrent} onClick={handleClick}>
      {children}
    </a>
  );
}

export function TrySandboxPage({ geometry }: { geometry: boolean }) {
  const uid = useId();
  const landingHost = getDisplayLandingHost();
  const isLocalHost = isLocalHostname(landingHost.split(':')[0] || '');

  const [activeNoteId, setActiveNoteId] = useState<string>(SAMPLE_NOTES[0].id);

  // Answers for 3 tasks
  const [choiceAnswer, setChoiceAnswer] = useState<string>('');
  const [fracNum, setFracNum] = useState<string>('');
  const [fracDen, setFracDen] = useState<string>('');
  const [numberAnswer, setNumberAnswer] = useState<string>('');

  // Hints & self-checks
  const [openHints, setOpenHints] = useState<Record<string, boolean>>({});
  const [selfChecks, setSelfChecks] = useState<Record<string, SelfCheck>>({});
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    document.title = geometry ? 'Высоты треугольника — Математика' : 'Пробный урок — Математика';
    return () => {
      document.title = 'Математика';
    };
  }, [geometry]);

  const activeNote =
    SAMPLE_NOTES.find((item) => item.id === activeNoteId) ?? SAMPLE_NOTES[0];

  const toggleHint = (taskId: string) => {
    setOpenHints((prev) => {
      const nextOpen = !prev[taskId];
      if (nextOpen) {
        setSelfChecks((sc) => (sc[taskId] ? sc : { ...sc, [taskId]: 'hint' }));
      }
      return { ...prev, [taskId]: nextOpen };
    });
  };

  const selectSelfCheck = (taskId: string, value: SelfCheck) => {
    setSelfChecks((prev) => ({ ...prev, [taskId]: value }));
  };

  const evaluation = useMemo(() => {
    const q1Answered = choiceAnswer.trim().length > 0;
    const q1Correct = choiceAnswer === '24';

    const q2 = checkFractionEqual(fracNum, fracDen, 5, 12);

    const q3Num = parseNumberStrict(numberAnswer);
    const q3Answered = numberAnswer.trim().length > 0;
    const q3Correct = q3Num !== null && Math.abs(q3Num - 5) <= 1e-8;

    const correctCount = Number(q1Correct) + Number(q2.correct) + Number(q3Correct);
    const answeredCount = Number(q1Answered) + Number(q2.answered) + Number(q3Answered);

    return {
      q1: { answered: q1Answered, correct: q1Correct },
      q2,
      q3: { answered: q3Answered, correct: q3Correct },
      correctCount,
      answeredCount,
    };
  }, [choiceAnswer, fracNum, fracDen, numberAnswer]);

  const handleReset = () => {
    setChoiceAnswer('');
    setFracNum('');
    setFracDen('');
    setNumberAnswer('');
    setOpenHints({});
    setSelfChecks({});
    setChecked(false);
  };

  return (
    <div className="lp-shell">
      <a className="skip-link" href="#try-main">
        Перейти к уроку и задачам
      </a>

      <header className="lp-header">
        <div className="lp-wrap">
          <div className="lp-header__inner">
            <LocalLink to="/" className="wordmark">
              <span className="wordmark__mark" aria-hidden="true" />
              <span>Математика</span>
            </LocalLink>

            <div className="lp-header__actions lp-header__actions--try">
              <AppLink path="/login" className="btn btn--quiet lp-btn-step">
                Войти
              </AppLink>
              <AppLink path="/register" className="btn lp-btn-step">
                Создать аккаунт
              </AppLink>
            </div>
          </div>
        </div>
      </header>

      <main id="try-main" className="lp-try-main">
        <div className="lp-wrap">
          <div className="lp-try-switcher-bar">
            <nav className="lp-try-switcher" aria-label="Выбор пробного урока">
              <LocalLink
                to="/try"
                className={`lp-try-switcher__item${!geometry ? ' lp-try-switcher__item--active' : ''}`}
                ariaCurrent={!geometry ? 'page' : undefined}
              >
                <BookOpen size={16} aria-hidden="true" />
                <span>Дроби</span>
              </LocalLink>
              <LocalLink
                to="/try?lesson=geometry"
                className={`lp-try-switcher__item${geometry ? ' lp-try-switcher__item--active' : ''}`}
                ariaCurrent={geometry ? 'page' : undefined}
              >
                <Triangle size={16} aria-hidden="true" />
                <span>Геометрия: высоты треугольника</span>
              </LocalLink>
            </nav>
            <span className="lp-try-switcher-note">Пробный доступ · без регистрации</span>
          </div>

          {geometry ? (
            <Suspense fallback={<p className="meta" role="status">Загружаем урок геометрии…</p>}>
              <GeometryModel construction="triangle-altitudes" standalone />
            </Suspense>
          ) : (
          <>
          <div className="lp-try-head">
            <h1 className="lp-try-title">Сложение дробей с разными знаменателями</h1>
            <p className="lp-try-lead">
              Конспект с формулами KaTeX и примером личных заметок, а рядом — три задачи с
              подсказками, самопроверкой и разбором.
            </p>
          </div>

          <div className="lp-try-grid">
            {/* Panel 1: Mini-lesson */}
            <section className="lp-try-panel" aria-labelledby="try-lesson-heading">
              <div className="lp-try-panel__bar">
                <h2 className="lp-try-panel__label" id="try-lesson-heading">
                  <BookOpen size={16} aria-hidden="true" />
                  <span>Мини-урок · Обыкновенные дроби</span>
                </h2>
                <span className="lp-pill-status lp-pill-status--accent">KaTeX + заметки</span>
              </div>

              <div className="lp-try-panel__body">
                <MathMarkdown content={SANDBOX_LESSON_MD} headingIdPrefix="try-lesson" />

                <div className="lp-try-notes-demo" aria-label="Пример личных заметок в уроке">
                  <div className="lp-try-notes-demo__head">
                    <span className="lp-try-notes-demo__title">
                      Как работают личные заметки в уроке
                    </span>
                    <div className="lp-try-notes-demo__tabs" role="tablist">
                      {SAMPLE_NOTES.map((item) => {
                        const active = item.id === activeNote.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            className={`lp-chip-btn${active ? ' lp-chip-btn--active' : ''}`}
                            onClick={() => setActiveNoteId(item.id)}
                          >
                            Заметка {item.num}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="lp-try-note-card">
                    <p className="lp-try-note-card__quote">
                      <mark className="lp-note-hl">«{activeNote.quote}»</mark>
                    </p>
                    <div className="lp-note-pin">
                      <span className="lp-note-pin__num" aria-hidden="true">
                        {activeNote.num}
                      </span>
                      <span className="lp-note-pin__text">{activeNote.note}</span>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Panel 2: 3 Interactive Mini-Tasks */}
            <section className="lp-try-panel" aria-labelledby="try-tasks-heading">
              <div className="lp-try-panel__bar">
                <h2 className="lp-try-panel__label" id="try-tasks-heading">
                  Мини-тренажёр · 3 задачи
                </h2>
                <span className="meta num">
                  Отвечено: {evaluation.answeredCount} из 3
                </span>
              </div>

              <div className="lp-sheet-body">
                {/* Task 1: Choice */}
                <article className="lp-problem" aria-labelledby={`${uid}-q1-title`}>
                  <span className="lp-problem__num" aria-hidden="true">
                    1
                  </span>
                  <div className="lp-problem__content">
                    <div className="lp-problem__head">
                      <p className="lp-problem__prompt" id={`${uid}-q1-title`}>
                        <MathText text="Какой наименьший общий знаменатель у дробей $\frac{1}{6}$ и $\frac{1}{8}$?" />
                      </p>
                    </div>

                    <div
                      className="lp-try-choices"
                      role="radiogroup"
                      aria-labelledby={`${uid}-q1-title`}
                    >
                      {CHOICE_OPTIONS.map((option) => {
                        const selected = choiceAnswer === option;
                        return (
                          <button
                            key={option}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            className={`lp-try-choice${selected ? ' lp-try-choice--selected' : ''}`}
                            onClick={() => {
                              setChoiceAnswer(option);
                              setChecked(false);
                            }}
                          >
                            <span className="lp-try-choice__dot" aria-hidden="true" />
                            <span className="num">{option}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="lp-try-task-meta">
                      <button
                        type="button"
                        className="lp-try-hint-btn"
                        aria-expanded={Boolean(openHints.q1)}
                        onClick={() => toggleHint('q1')}
                      >
                        <HelpCircle size={15} aria-hidden="true" />
                        <span>{openHints.q1 ? 'Скрыть подсказку' : 'Подсказка'}</span>
                      </button>

                      <div className="lp-try-selfcheck" role="group" aria-label="Самопроверка задачи 1">
                        {SELF_CHECK_ORDER.map((sc) => (
                          <button
                            key={sc}
                            type="button"
                            aria-pressed={selfChecks.q1 === sc}
                            className={`lp-try-sc-btn${selfChecks.q1 === sc ? ' lp-try-sc-btn--active' : ''}`}
                            onClick={() => selectSelfCheck('q1', sc)}
                          >
                            {SELF_CHECK_LABELS[sc]}
                          </button>
                        ))}
                      </div>
                    </div>

                    {openHints.q1 ? (
                      <div className="lp-try-hint-box">
                        <MathText text="Разложите оба числа на множители: $6 = 2 \cdot 3$, $8 = 2^3$. Возьмите наибольшие степени каждого множителя." />
                      </div>
                    ) : null}

                    {checked ? (
                      <div
                        className={`lp-feedback ${evaluation.q1.correct ? 'lp-feedback--ok' : 'lp-feedback--err'}`}
                        role="status"
                      >
                        {evaluation.q1.correct ? (
                          <CheckCircle2 size={18} aria-hidden="true" />
                        ) : (
                          <XCircle size={18} aria-hidden="true" />
                        )}
                        <div>
                          <strong>{evaluation.q1.correct ? 'Верно.' : 'Неверно.'}</strong>{' '}
                          <MathText text="Наименьшее общее кратное $6$ и $8$ равно $24$, потому что $24 = 6 \cdot 4 = 8 \cdot 3$, а $12$ на $8$ не делится." />
                        </div>
                      </div>
                    ) : null}
                  </div>
                </article>

                {/* Task 2: Fraction */}
                <article className="lp-problem" aria-labelledby={`${uid}-q2-title`}>
                  <span className="lp-problem__num" aria-hidden="true">
                    2
                  </span>
                  <div className="lp-problem__content">
                    <div className="lp-problem__head">
                      <p className="lp-problem__prompt" id={`${uid}-q2-title`}>
                        <MathText text="Вычислите сумму $\frac{1}{6} + \frac{1}{4}$ и запишите ответ в виде обыкновенной дроби." />
                      </p>
                    </div>

                    <div className="lp-frac-form">
                      <div
                        className={`lp-frac-input${
                          checked
                            ? evaluation.q2.correct
                              ? ' lp-frac-input--ok'
                              : ' lp-frac-input--err'
                            : ''
                        }`}
                      >
                        <label className="sr-only" htmlFor={`${uid}-q2-num`}>
                          Числитель
                        </label>
                        <input
                          id={`${uid}-q2-num`}
                          className="lp-frac-input__box"
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          placeholder="?"
                          value={fracNum}
                          onChange={(e) => {
                            setFracNum(e.target.value);
                            setChecked(false);
                          }}
                        />
                        <span className="lp-frac-input__bar" aria-hidden="true" />
                        <label className="sr-only" htmlFor={`${uid}-q2-den`}>
                          Знаменатель
                        </label>
                        <input
                          id={`${uid}-q2-den`}
                          className="lp-frac-input__box"
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          placeholder="?"
                          value={fracDen}
                          onChange={(e) => {
                            setFracDen(e.target.value);
                            setChecked(false);
                          }}
                        />
                      </div>

                      <div className="lp-frac-controls">
                        <span className="meta">
                          Введите числитель сверху и знаменатель снизу. Равные дроби вроде 10/24
                          тоже засчитываются.
                        </span>
                      </div>
                    </div>

                    <div className="lp-try-task-meta">
                      <button
                        type="button"
                        className="lp-try-hint-btn"
                        aria-expanded={Boolean(openHints.q2)}
                        onClick={() => toggleHint('q2')}
                      >
                        <HelpCircle size={15} aria-hidden="true" />
                        <span>{openHints.q2 ? 'Скрыть подсказку' : 'Подсказка'}</span>
                      </button>

                      <div className="lp-try-selfcheck" role="group" aria-label="Самопроверка задачи 2">
                        {SELF_CHECK_ORDER.map((sc) => (
                          <button
                            key={sc}
                            type="button"
                            aria-pressed={selfChecks.q2 === sc}
                            className={`lp-try-sc-btn${selfChecks.q2 === sc ? ' lp-try-sc-btn--active' : ''}`}
                            onClick={() => selectSelfCheck('q2', sc)}
                          >
                            {SELF_CHECK_LABELS[sc]}
                          </button>
                        ))}
                      </div>
                    </div>

                    {openHints.q2 ? (
                      <div className="lp-try-hint-box">
                        <MathText text="Общий знаменатель для $6$ и $4$ равен $12$. Умножьте первую дробь на $2$, вторую — на $3$." />
                      </div>
                    ) : null}

                    {checked ? (
                      <div
                        className={`lp-feedback ${evaluation.q2.correct ? 'lp-feedback--ok' : 'lp-feedback--err'}`}
                        role="status"
                      >
                        {evaluation.q2.correct ? (
                          <CheckCircle2 size={18} aria-hidden="true" />
                        ) : (
                          <XCircle size={18} aria-hidden="true" />
                        )}
                        <div>
                          <strong>{evaluation.q2.correct ? 'Верно.' : 'Неверно.'}</strong>{' '}
                          <MathText text="$\frac{1}{6} + \frac{1}{4} = \frac{2}{12} + \frac{3}{12} = \frac{5}{12}$." />
                          {evaluation.q2.reducible
                            ? ' Дробь равна правильному ответу; в несократимом виде она записывается как 5/12.'
                            : ''}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </article>

                {/* Task 3: Number */}
                <article className="lp-problem" aria-labelledby={`${uid}-q3-title`}>
                  <span className="lp-problem__num" aria-hidden="true">
                    3
                  </span>
                  <div className="lp-problem__content">
                    <div className="lp-problem__head">
                      <p className="lp-problem__prompt" id={`${uid}-q3-title`}>
                        <MathText text="Найдите числитель $x$ в равенстве $\frac{2}{3} + \frac{1}{6} = \frac{x}{6}$." />
                      </p>
                    </div>

                    <div className="lp-try-number-row">
                      <label className="lp-try-number-label" htmlFor={`${uid}-q3-num`}>
                        <MathText text="$x =$" />
                      </label>
                      <input
                        id={`${uid}-q3-num`}
                        className="input lp-try-number-input num"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="Введите число…"
                        value={numberAnswer}
                        onChange={(e) => {
                          setNumberAnswer(e.target.value);
                          setChecked(false);
                        }}
                      />
                    </div>

                    <div className="lp-try-task-meta">
                      <button
                        type="button"
                        className="lp-try-hint-btn"
                        aria-expanded={Boolean(openHints.q3)}
                        onClick={() => toggleHint('q3')}
                      >
                        <HelpCircle size={15} aria-hidden="true" />
                        <span>{openHints.q3 ? 'Скрыть подсказку' : 'Подсказка'}</span>
                      </button>

                      <div className="lp-try-selfcheck" role="group" aria-label="Самопроверка задачи 3">
                        {SELF_CHECK_ORDER.map((sc) => (
                          <button
                            key={sc}
                            type="button"
                            aria-pressed={selfChecks.q3 === sc}
                            className={`lp-try-sc-btn${selfChecks.q3 === sc ? ' lp-try-sc-btn--active' : ''}`}
                            onClick={() => selectSelfCheck('q3', sc)}
                          >
                            {SELF_CHECK_LABELS[sc]}
                          </button>
                        ))}
                      </div>
                    </div>

                    {openHints.q3 ? (
                      <div className="lp-try-hint-box">
                        <MathText text="Приведите дробь $\frac{2}{3}$ к знаменателю $6$, умножив числитель и знаменатель на $2$." />
                      </div>
                    ) : null}

                    {checked ? (
                      <div
                        className={`lp-feedback ${evaluation.q3.correct ? 'lp-feedback--ok' : 'lp-feedback--err'}`}
                        role="status"
                      >
                        {evaluation.q3.correct ? (
                          <CheckCircle2 size={18} aria-hidden="true" />
                        ) : (
                          <XCircle size={18} aria-hidden="true" />
                        )}
                        <div>
                          <strong>{evaluation.q3.correct ? 'Верно.' : 'Неверно.'}</strong>{' '}
                          <MathText text="$\frac{2}{3} = \frac{4}{6}$, значит $\frac{4}{6} + \frac{1}{6} = \frac{5}{6}$, откуда $x = 5$." />
                        </div>
                      </div>
                    ) : null}
                  </div>
                </article>

                {/* Action bar + score summary */}
                <div className="lp-try-actions">
                  <button
                    type="button"
                    className="btn lp-btn-step"
                    onClick={() => setChecked(true)}
                  >
                    Проверить ответы
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary lp-btn-step"
                    onClick={handleReset}
                  >
                    <RotateCcw size={15} aria-hidden="true" />
                    <span>Сбросить</span>
                  </button>
                </div>

                {checked ? (
                  <div className="lp-try-score" role="status" aria-live="polite">
                    <span className="lp-try-score__value num">
                      Результат: {evaluation.correctCount} из 3
                    </span>
                    <span className="meta">
                      {evaluation.correctCount === 3
                        ? 'Все задачи решены верно. В личном кабинете этот результат обновит карту владения темой.'
                        : 'Посмотрите разборы выше и попробуйте исправить ответы или повторить правило слева.'}
                    </span>
                  </div>
                ) : null}
              </div>
            </section>
          </div>
          </>
          )}

          {/* Bottom CTA */}
          <section className="lp-close-sheet lp-try-cta" aria-labelledby="try-cta-title">
            <div className="lp-close-sheet__copy">
              <h2 id="try-cta-title" className="lp-close-sheet__title">
                Сохраняйте прогресс и решайте полные темы бесплатно
              </h2>
              <p className="lp-close-sheet__text">
                Создайте аккаунт ученика, чтобы отслеживать освоение тем по FSRS, вести заметки в
                уроках и загружать фотографии тетради с телефона по{'\u00A0'}QR-коду.
              </p>
            </div>
            <div className="lp-close-sheet__actions">
              <AppLink path="/register" className="btn lp-btn-step">
                Создать аккаунт бесплатно
                <ArrowRight size={17} aria-hidden="true" />
              </AppLink>
              <AppLink path="/login" className="btn btn--secondary lp-btn-step">
                Войти
              </AppLink>
            </div>
          </section>
        </div>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap">
          <div className="lp-footer__inner">
            <div className="lp-footer__brand">
              <LocalLink to="/" className="wordmark">
                <span className="wordmark__mark" aria-hidden="true" />
                <span>Математика</span>
              </LocalLink>
              <span className="lp-footer__note">
                {isLocalHost ? 'Пробный урок · без регистрации' : `${landingHost} · пробный урок`}
              </span>
            </div>

            <nav className="lp-footer__links" aria-label="Ссылки платформы">
              <LocalLink to="/" className="lp-footer__link">
                Главная
              </LocalLink>
              <AppLink path="/register" className="lp-footer__link">
                Регистрация
              </AppLink>
              <LocalLink to="/privacy" className="lp-footer__link">
                Конфиденциальность
              </LocalLink>
              <LocalLink to="/terms" className="lp-footer__link">
                Условия
              </LocalLink>
            </nav>
          </div>
        </div>
      </footer>
    </div>
  );
}
