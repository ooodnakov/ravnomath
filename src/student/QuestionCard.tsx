import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MutableRefObject } from 'react';
import { Check, ChevronDown, Flag, Sigma } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import { Collapsible } from '@base-ui/react/collapsible';
import { Field } from '@base-ui/react/field';
import { plural, selfCheckLabels } from '../format';
import { expressionToLatex, parseExpression } from '../../shared/math/expression';
import { formatIntervalLatex, parseIntervalSet } from '../../shared/math/interval';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import { QuestionSolutionBlock, QuestionVisualBlock } from '../math/QuestionVisualBlock';
import type { PlatformLeafQuestion } from '../platform/studentTypes';
import { parseNumberSetInput } from '../questions';
import type { GrammaticalGender, QuestionVisual, SelfCheck } from '../types';
import {
  decodeMatchingDraft,
  decodeMultiChoiceDraft,
  encodeMatchingDraft,
  encodeMultiChoiceDraft,
  splitFraction,
} from './draftStorage';
import { MathKeypad } from './MathKeypad';

function scrollKeypadIntoView(el: HTMLDivElement | null): void {
  if (!el || typeof window === 'undefined') return;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior: ScrollBehavior = reduceMotion ? 'auto' : 'smooth';
  const form = el.closest('form');
  const submitBar = form?.querySelector<HTMLElement>('.submit-bar');
  const barHeight = submitBar ? submitBar.getBoundingClientRect().height : 72;
  const scrollPane = el.closest<HTMLElement>('.wb-pane__scroll');
  const rect = el.getBoundingClientRect();
  const visibleTop = scrollPane ? scrollPane.getBoundingClientRect().top + 16 : 76;
  const visibleBottom =
    (scrollPane ? scrollPane.getBoundingClientRect().bottom : window.innerHeight) -
    barHeight -
    24;

  let delta = 0;
  if (rect.bottom > visibleBottom) {
    delta = rect.bottom - visibleBottom;
  } else if (rect.top < visibleTop) {
    delta = rect.top - visibleTop;
  }

  if (delta !== 0) {
    if (scrollPane) {
      scrollPane.scrollBy({ top: delta, behavior });
    } else {
      window.scrollBy({ top: delta, behavior });
    }
  }
}

function handleRadioGroupKeyDown<T>(
  event: KeyboardEvent<HTMLButtonElement>,
  options: readonly T[],
  currentIndex: number,
  onSelect: (option: T) => void,
  refs: MutableRefObject<Array<HTMLButtonElement | null>>,
): void {
  if (options.length === 0) return;
  let nextIndex = -1;
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
    nextIndex = (currentIndex + 1) % options.length;
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
    nextIndex = (currentIndex - 1 + options.length) % options.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = options.length - 1;
  }
  if (nextIndex < 0) return;
  event.preventDefault();
  onSelect(options[nextIndex]);
  refs.current[nextIndex]?.focus();
}

const SELF_CHECK_OPTIONS: SelfCheck[] = ['alone', 'hint', 'stuck'];
const DIAGRAM_FENCE_RE = /```(?:plot|geometry)\b/i;

interface IntervalQuickKey {
  id: string;
  label: string;
  insert: string;
  ariaLabel: string;
}

const INTERVAL_QUICK_KEYS: readonly IntervalQuickKey[] = [
  { id: 'neg-inf', label: '−∞', insert: '-∞', ariaLabel: 'Минус бесконечность' },
  { id: 'pos-inf', label: '+∞', insert: '+∞', ariaLabel: 'Плюс бесконечность' },
  { id: 'union', label: '∪', insert: ' ∪ ', ariaLabel: 'Объединение множеств' },
  { id: 'semi', label: ';', insert: '; ', ariaLabel: 'Точка с запятой' },
  { id: 'lparen', label: '(', insert: '(', ariaLabel: 'Открывающая круглая скобка' },
  { id: 'rparen', label: ')', insert: ')', ariaLabel: 'Закрывающая круглая скобка' },
  { id: 'lbracket', label: '[', insert: '[', ariaLabel: 'Открывающая квадратная скобка' },
  { id: 'rbracket', label: ']', insert: ']', ariaLabel: 'Закрывающая квадратная скобка' },
  { id: 'empty', label: '∅', insert: '∅', ariaLabel: 'Пустое множество' },
];

export interface QuestionCardProps {
  idPrefix: string;
  question: PlatformLeafQuestion;
  number: string;
  displayNumber?: string;
  isSubquestion?: boolean;
  parentVisual?: QuestionVisual;
  value: string;
  selfCheck: SelfCheck | undefined;
  grammaticalGender?: GrammaticalGender;
  hintOpened: boolean;
  skipped: boolean;
  answered?: boolean;
  needsRevision: boolean;
  error: string | undefined;
  onAnswerChange: (questionId: string, value: string) => void;
  onFractionChange: (
    questionId: string,
    part: 'numerator' | 'denominator',
    value: string,
  ) => void;
  onSelfCheckChange: (questionId: string, check: SelfCheck) => void;
  onHintOpen: (questionId: string) => void;
  onToggleSkip: (questionId: string) => void;
  offTopicFlagged?: boolean;
  offTopicBusy?: boolean;
  onReportOffTopic?: (questionId: string) => void;
  registerControl: (element: HTMLElement | null) => void;
}

export function QuestionCard({
  idPrefix,
  question,
  number,
  displayNumber,
  isSubquestion = false,
  parentVisual,
  value,
  selfCheck,
  grammaticalGender = 'neutral',
  hintOpened,
  skipped,
  answered = false,
  needsRevision,
  error,
  onAnswerChange,
  onFractionChange,
  onSelfCheckChange,
  onHintOpen,
  onToggleSkip,
  offTopicFlagged = false,
  offTopicBusy = false,
  onReportOffTopic,
  registerControl,
}: QuestionCardProps) {
  const invalid = Boolean(error) && !skipped;
  const errorId = `${idPrefix}-q-${question.id}-error`;
  const promptId = `${idPrefix}-q-${question.id}-prompt`;
  const numId = `${idPrefix}-q-${question.id}-numerator`;
  const denId = `${idPrefix}-q-${question.id}-denominator`;
  const openId = `${idPrefix}-q-${question.id}-open`;
  const exprId = `${idPrefix}-q-${question.id}-expression`;
  const intervalId = `${idPrefix}-q-${question.id}-interval`;
  const [numerator, denominator] = splitFraction(value);

  const openTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const exprInputRef = useRef<HTMLInputElement | null>(null);
  const intervalInputRef = useRef<HTMLInputElement | null>(null);
  const openKeypadRef = useRef<HTMLDivElement | null>(null);
  const exprKeypadRef = useRef<HTMLDivElement | null>(null);
  const pendingKeypadScrollRef = useRef<'open' | 'expression' | null>(null);
  const selfCheckButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const choiceButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [openKeypadVisible, setOpenKeypadVisible] = useState(false);
  const [exprKeypadVisible, setExprKeypadVisible] = useState(true);
  const [hintOpen, setHintOpen] = useState(hintOpened);
  useEffect(() => {
    if (hintOpened) setHintOpen(true);
  }, [hintOpened]);

  useEffect(() => {
    if (!openKeypadVisible || pendingKeypadScrollRef.current !== 'open') return;
    pendingKeypadScrollRef.current = null;
    const rafId = requestAnimationFrame(() => {
      scrollKeypadIntoView(openKeypadRef.current);
    });
    return () => cancelAnimationFrame(rafId);
  }, [openKeypadVisible]);

  useEffect(() => {
    if (!exprKeypadVisible || pendingKeypadScrollRef.current !== 'expression') return;
    pendingKeypadScrollRef.current = null;
    const rafId = requestAnimationFrame(() => {
      scrollKeypadIntoView(exprKeypadRef.current);
    });
    return () => cancelAnimationFrame(rafId);
  }, [exprKeypadVisible]);
  const hasMathPreview = question.type === 'open' && value.includes('$');
  const promptHasDiagram = DIAGRAM_FENCE_RE.test(question.prompt);
  const exprTrimmed = question.type === 'expression' ? value.trim() : '';
  const exprParsed = exprTrimmed ? parseExpression(exprTrimmed) : null;
  const exprLatex = exprTrimmed ? expressionToLatex(exprTrimmed) : '';
  const intervalTrimmed = question.type === 'interval' ? value.trim() : '';
  const intervalParsed = intervalTrimmed ? parseIntervalSet(intervalTrimmed) : null;
  const numSetTrimmed = question.type === 'number_set' ? value.trim() : '';
  const numSetParsed = numSetTrimmed ? parseNumberSetInput(numSetTrimmed) : null;
  const checkLabels = selfCheckLabels(grammaticalGender);
  const effectiveParentVisual =
    !isSubquestion
      ? (parentVisual ?? (question as { parentVisual?: QuestionVisual }).parentVisual)
      : undefined;

  const insertIntervalToken = (token: string) => {
    if (skipped) return;
    const el = intervalInputRef.current;
    const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : value.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const nextValue = `${value.slice(0, start)}${token}${value.slice(end)}`;
    const nextCaret = start + token.length;
    onAnswerChange(question.id, nextValue);
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(nextCaret, nextCaret);
      });
    }
  };

  const activeSelfCheckIndex = selfCheck ? SELF_CHECK_OPTIONS.indexOf(selfCheck) : -1;
  const selfCheckTabIndex = activeSelfCheckIndex >= 0 ? activeSelfCheckIndex : 0;

  const selfCheckGroup = (
    <div
      className="self-check"
      role="radiogroup"
      aria-label="Как решилось задание"
      aria-disabled={skipped || undefined}
    >
      {SELF_CHECK_OPTIONS.map((option, idx) => {
        const checked = selfCheck === option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            className="self-check__option"
            aria-checked={checked}
            data-checked={checked ? '' : undefined}
            disabled={skipped}
            tabIndex={idx === selfCheckTabIndex ? 0 : -1}
            ref={(el) => {
              selfCheckButtonRefs.current[idx] = el;
            }}
            onClick={() => onSelfCheckChange(question.id, option)}
            onKeyDown={(event) =>
              handleRadioGroupKeyDown(
                event,
                SELF_CHECK_OPTIONS,
                idx,
                (nextOption) => onSelfCheckChange(question.id, nextOption),
                selfCheckButtonRefs,
              )
            }
          >
            <span className="self-check__control" aria-hidden="true">
              {checked ? <span className="self-check__indicator" /> : null}
            </span>
            <span className="self-check__text">{checkLabels[option]}</span>
          </button>
        );
      })}
    </div>
  );

  const labelText = displayNumber || number;

  return (
    <div
      className={isSubquestion ? 'question question--sub' : 'question'}
      data-question-id={question.id}
      data-skipped={skipped || undefined}
      data-answered={answered && !skipped ? '' : undefined}
      data-revision={needsRevision || undefined}
      role={needsRevision ? 'group' : undefined}
      aria-label={needsRevision ? `Задание ${labelText} на доработку` : undefined}
    >
      <div className="question__gutter num" aria-hidden="true">
        {isSubquestion ? <span className="question__sub-num">{number}</span> : number}
      </div>
      <div className="question__content">
        <div className="question__top">
          <div className="question__prompt-block">
            {needsRevision ? (
              <span className="status-pill status-pill--warn">На доработку</span>
            ) : null}
            {promptHasDiagram ? (
              <div className="question__prompt" id={promptId}>
                <MathMarkdown content={question.prompt} className="question__prompt-md" />
              </div>
            ) : (
              <p className="question__prompt" id={promptId}>
                <MathText text={question.prompt} />
              </p>
            )}
            {question.maxPoints && question.maxPoints > 1 ? (
              <span className="question__points-hint meta num">
                До {question.maxPoints}{' '}
                {plural(question.maxPoints, ['балла', 'баллов', 'баллов'])}
              </span>
            ) : null}
          </div>
          <div className="question__actions">
            {skipped ? <span className="question__skipped">Пропущено</span> : null}
            <button
              type="button"
              className="question__skip"
              aria-pressed={skipped}
              aria-label={
                skipped ? `Вернуть задание ${labelText}` : `Пропустить задание ${labelText}`
              }
              onClick={() => onToggleSkip(question.id)}
            >
              {skipped ? 'Вернуть' : 'Пропустить'}
            </button>
          </div>
        </div>

        <div className="question__body">
          {effectiveParentVisual ? <QuestionVisualBlock visual={effectiveParentVisual} /> : null}
          {question.visual ? <QuestionVisualBlock visual={question.visual} /> : null}

          {question.type === 'open' ? (
            <div className="question__open-field">
              <div className="question__input-head">
                <label className="field__label question__label" htmlFor={openId}>
                  Развёрнутое решение
                </label>
                <button
                  type="button"
                  className="question__keypad-toggle"
                  aria-expanded={openKeypadVisible}
                  disabled={skipped}
                  onClick={() => {
                    setOpenKeypadVisible((prev) => {
                      const next = !prev;
                      if (next) pendingKeypadScrollRef.current = 'open';
                      return next;
                    });
                  }}
                >
                  <Sigma size={15} aria-hidden="true" />
                  <span>Панель формул</span>
                </button>
              </div>
              <textarea
                id={openId}
                className="input question__open-input"
                rows={4}
                autoComplete="off"
                placeholder="Запишите ход решения (можно использовать формулы $...$) или прикрепите фото тетради ниже…"
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={(el) => {
                  openTextareaRef.current = el;
                  registerControl(el);
                }}
              />
              {openKeypadVisible ? (
                <MathKeypad
                  mode="open"
                  targetRef={openTextareaRef}
                  value={value}
                  onChange={(next) => onAnswerChange(question.id, next)}
                  disabled={skipped}
                  onClose={() => setOpenKeypadVisible(false)}
                  containerRef={openKeypadRef}
                />
              ) : null}
              {hasMathPreview ? (
                <div className="question__math-preview" aria-live="polite">
                  <span className="meta">Предпросмотр формул</span>
                  <div className="question__math-preview-body">
                    <MathText text={value} />
                  </div>
                </div>
              ) : null}
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </div>
          ) : question.type === 'expression' ? (
            <div className="question__expr-field">
              <div className="question__input-head">
                <label className="field__label question__label" htmlFor={exprId}>
                  Выражение
                  {question.variables && question.variables.length > 0 ? (
                    <span className="question__expr-vars">
                      {' '}
                      · переменные: {question.variables.join(', ')}
                    </span>
                  ) : null}
                </label>
                <button
                  type="button"
                  className="question__keypad-toggle"
                  aria-expanded={exprKeypadVisible}
                  disabled={skipped}
                  onClick={() => {
                    setExprKeypadVisible((prev) => {
                      const next = !prev;
                      if (next) pendingKeypadScrollRef.current = 'expression';
                      return next;
                    });
                  }}
                >
                  <Sigma size={15} aria-hidden="true" />
                  <span>Символы</span>
                </button>
              </div>
              <input
                id={exprId}
                className="input question__expr-input"
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder={question.placeholder || 'Например: 2(x + 2)'}
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={(el) => {
                  exprInputRef.current = el;
                  registerControl(el);
                }}
              />
              {exprKeypadVisible ? (
                <MathKeypad
                  mode="expression"
                  targetRef={exprInputRef}
                  value={value}
                  onChange={(next) => onAnswerChange(question.id, next)}
                  disabled={skipped}
                  extraVariables={question.variables}
                  onClose={() => setExprKeypadVisible(false)}
                  containerRef={exprKeypadRef}
                />
              ) : null}
              {exprTrimmed ? (
                <div className="question__math-preview question__expr-preview" aria-live="polite">
                  <span className="meta">Запись</span>
                  <div className="question__expr-preview-body">
                    <MathFormula value={exprLatex} />
                  </div>
                  {exprParsed && !exprParsed.ok ? (
                    <span className="question__expr-hint">{exprParsed.error}</span>
                  ) : null}
                </div>
              ) : null}
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </div>
          ) : question.type === 'choice' ? (
            (() => {
              const activeChoiceIdx = question.options.indexOf(value);
              const choiceTabIdx = activeChoiceIdx >= 0 ? activeChoiceIdx : 0;
              return (
                <>
                  <div
                    className="choice-group"
                    role="radiogroup"
                    aria-labelledby={promptId}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    aria-disabled={skipped || undefined}
                    ref={question.options.length === 0 ? registerControl : undefined}
                  >
                    {question.options.map((option, idx) => {
                      const checked = value === option;
                      return (
                        <button
                          key={option}
                          type="button"
                          role="radio"
                          className="choice"
                          aria-checked={checked}
                          data-checked={checked ? '' : undefined}
                          disabled={skipped}
                          tabIndex={idx === choiceTabIdx ? 0 : -1}
                          ref={(el) => {
                            choiceButtonRefs.current[idx] = el;
                            if (idx === 0) registerControl(el);
                          }}
                          onClick={() => onAnswerChange(question.id, option)}
                          onKeyDown={(event) =>
                            handleRadioGroupKeyDown(
                              event,
                              question.options,
                              idx,
                              (nextOption) => onAnswerChange(question.id, nextOption),
                              choiceButtonRefs,
                            )
                          }
                        >
                          <span className="choice__control" aria-hidden="true">
                            {checked ? <span className="choice__indicator" /> : null}
                          </span>
                          <MathText className="choice__text" text={option} />
                        </button>
                      );
                    })}
                  </div>
                  {invalid ? (
                    <p className="field__error question__error" id={errorId}>
                      {error}
                    </p>
                  ) : null}
                </>
              );
            })()
          ) : question.type === 'multi_choice' ? (
            (() => {
              const selectedSet = new Set(decodeMultiChoiceDraft(value));
              const handleToggleOption = (option: string) => {
                const next = question.options.filter((opt) =>
                  opt === option ? !selectedSet.has(opt) : selectedSet.has(opt),
                );
                onAnswerChange(question.id, encodeMultiChoiceDraft(next));
              };
              return (
                <div className="question__multi-field">
                  <span className="field__label question__label">
                    Выберите один или несколько вариантов
                  </span>
                  <div
                    className="choice-group"
                    role="group"
                    aria-labelledby={promptId}
                    aria-describedby={invalid ? errorId : undefined}
                    ref={question.options.length === 0 ? registerControl : undefined}
                  >
                    {question.options.map((option, idx) => {
                      const checked = selectedSet.has(option);
                      return (
                        <button
                          key={option}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          className="choice choice--multi"
                          data-checked={checked ? '' : undefined}
                          disabled={skipped}
                          ref={idx === 0 ? registerControl : undefined}
                          onClick={() => handleToggleOption(option)}
                        >
                          <span className="choice__checkbox" aria-hidden="true">
                            {checked ? <Check size={13} strokeWidth={2.75} /> : null}
                          </span>
                          <MathText className="choice__text" text={option} />
                        </button>
                      );
                    })}
                  </div>
                  {invalid ? (
                    <p className="field__error question__error" id={errorId}>
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            })()
          ) : question.type === 'number_set' ? (
            <Field.Root className="field question__field question__field--wide">
              <Field.Label className="field__label question__label">
                Ответы (через точку с запятой)
              </Field.Label>
              <Field.Control
                className="input num"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="Например: -2; 5 или ±3"
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={registerControl}
              />
              {numSetTrimmed && numSetParsed ? (
                numSetParsed.ok ? (
                  <div className="number-set-preview" aria-live="polite">
                    <span className="meta">
                      Распознано чисел: {numSetParsed.values.length}
                    </span>
                    <div className="number-set-chips">
                      {numSetParsed.values.map((numVal, idx) => (
                        <span key={`${numVal}-${idx}`} className="number-set-chip num">
                          {String(numVal).replace('.', ',')}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="question__math-preview question__expr-preview" aria-live="polite">
                    <span className="question__expr-hint">{numSetParsed.error}</span>
                  </div>
                )
              ) : null}
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </Field.Root>
          ) : question.type === 'interval' ? (
            <div className="question__expr-field question__interval-field">
              <label className="field__label question__label" htmlFor={intervalId}>
                Числовой промежуток
              </label>
              <input
                id={intervalId}
                className="input question__expr-input"
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder={question.placeholder || 'Например: (-∞; 2] ∪ (4; +∞)'}
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={(el) => {
                  intervalInputRef.current = el;
                  registerControl(el);
                }}
              />
              <div
                className="math-keypad interval-keypad"
                role="toolbar"
                aria-label="Символы числового промежутка"
              >
                {INTERVAL_QUICK_KEYS.map((key) => (
                  <button
                    key={key.id}
                    type="button"
                    className="math-keypad__btn"
                    title={key.ariaLabel}
                    aria-label={key.ariaLabel}
                    disabled={skipped}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => insertIntervalToken(key.insert)}
                  >
                    {key.label}
                  </button>
                ))}
              </div>
              {intervalTrimmed && intervalParsed ? (
                <div className="question__math-preview question__expr-preview" aria-live="polite">
                  {intervalParsed.ok ? (
                    <>
                      <span className="meta">Запись</span>
                      <div className="question__expr-preview-body">
                        <MathFormula value={formatIntervalLatex(intervalParsed)} />
                      </div>
                    </>
                  ) : (
                    <span className="question__expr-hint">{intervalParsed.error}</span>
                  )}
                </div>
              ) : null}
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </div>
          ) : question.type === 'matching' ? (
            (() => {
              const pairs = decodeMatchingDraft(value);
              const hasRightMath = question.right.some((opt) => opt.includes('$'));
              const handlePairChange = (leftKey: string, rightValue: string) => {
                const next = { ...pairs };
                if (!rightValue) {
                  delete next[leftKey];
                } else {
                  next[leftKey] = rightValue;
                }
                onAnswerChange(question.id, encodeMatchingDraft(next));
              };
              return (
                <div
                  className="question__matching"
                  role="group"
                  aria-labelledby={promptId}
                  aria-describedby={invalid ? errorId : undefined}
                >
                  <span className="field__label question__label">Установите соответствие</span>
                  {hasRightMath ? (
                    <div className="matching-legend">
                      <span className="meta">Варианты для сопоставления:</span>
                      <ol className="matching-legend__list">
                        {question.right.map((rightItem, rIdx) => (
                          <li key={rightItem} className="matching-legend__item">
                            <span className="matching-legend__num num">{rIdx + 1}.</span>
                            <MathText text={rightItem} />
                          </li>
                        ))}
                      </ol>
                    </div>
                  ) : null}
                  <div className="matching-list">
                    {question.left.map((leftItem, idx) => {
                      const selectId = `${idPrefix}-q-${question.id}-match-${idx}`;
                      const currentRight = pairs[leftItem] ?? '';
                      return (
                        <div key={leftItem} className="matching-row">
                          <label className="matching-row__left" htmlFor={selectId}>
                            <span className="matching-row__num num">{idx + 1}.</span>
                            <span className="matching-row__text">
                              <MathText text={leftItem} />
                            </span>
                          </label>
                          <span className="matching-row__arrow" aria-hidden="true">
                            →
                          </span>
                          <div className="matching-row__control">
                            <AppSelect
                              id={selectId}
                              className="matching-row__select"
                              value={currentRight}
                              disabled={skipped}
                              ariaInvalid={invalid && !currentRight}
                              triggerRef={idx === 0 ? registerControl : undefined}
                              onValueChange={(nextValue) =>
                                handlePairChange(leftItem, nextValue)
                              }
                              options={[
                                { value: '', label: 'Выберите вариант…' },
                                ...question.right.map((rightItem, rIdx) => {
                                  const displayText = hasRightMath
                                    ? `${rIdx + 1}. ${rightItem}`
                                    : rightItem;
                                  return {
                                    value: rightItem,
                                    label: displayText,
                                    node: hasRightMath ? (
                                      <MathText text={displayText} />
                                    ) : undefined,
                                  };
                                }),
                              ]}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {invalid ? (
                    <p className="field__error question__error" id={errorId}>
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            })()
          ) : question.type === 'fraction' ? (
            <div
              className="question__field fraction-field"
              role="group"
              aria-labelledby={promptId}
            >
              <div className="fraction-field__row">
                <div className="fraction-field__part">
                  <label
                    className="field__label question__label"
                    htmlFor={numId}
                  >
                    Числитель
                  </label>
                  <input
                    id={numId}
                    className="input num"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={numerator}
                    onChange={(event) =>
                      onFractionChange(question.id, 'numerator', event.target.value)
                    }
                    aria-label="Числитель"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    disabled={skipped}
                    ref={registerControl}
                  />
                </div>
                <span className="fraction-field__slash" aria-hidden="true">
                  /
                </span>
                <div className="fraction-field__part">
                  <label
                    className="field__label question__label"
                    htmlFor={denId}
                  >
                    Знаменатель
                  </label>
                  <input
                    id={denId}
                    className="input num"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={denominator}
                    onChange={(event) =>
                      onFractionChange(question.id, 'denominator', event.target.value)
                    }
                    aria-label="Знаменатель"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    disabled={skipped}
                  />
                </div>
              </div>
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </div>
          ) : (
            <Field.Root className="field question__field">
              <Field.Label className="field__label question__label">Ответ</Field.Label>
              <Field.Control
                className="input"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Введите число"
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={registerControl}
              />
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </Field.Root>
          )}

          {question.hint ? (
            <Collapsible.Root
              className="question__footer"
              open={hintOpen}
              disabled={skipped}
              onOpenChange={(open) => {
                setHintOpen(open);
                if (open) onHintOpen(question.id);
              }}
            >
              <div className="question__controls">
                <Collapsible.Trigger type="button" className="question__hint-trigger">
                  Подсказка
                  <ChevronDown className="question__hint-icon" size={16} aria-hidden="true" />
                </Collapsible.Trigger>
                {onReportOffTopic ? (
                  <button
                    type="button"
                    className={`question__offtopic${offTopicFlagged ? ' question__offtopic--flagged' : ''}`}
                    aria-pressed={offTopicFlagged}
                    disabled={offTopicFlagged || offTopicBusy}
                    onClick={() => onReportOffTopic(question.id)}
                  >
                    {offTopicFlagged ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      <Flag size={14} aria-hidden="true" />
                    )}
                    <span>
                      {offTopicBusy
                        ? 'Отправляем…'
                        : offTopicFlagged
                          ? 'Отмечено: не по теме'
                          : 'Не по теме'}
                    </span>
                  </button>
                ) : null}
              </div>
              <Collapsible.Panel className="question__hint-panel">
                <p className="question__hint-text">
                  <MathText text={question.hint} />
                </p>
              </Collapsible.Panel>
            </Collapsible.Root>
          ) : onReportOffTopic ? (
            <div className="question__footer">
              <div className="question__controls">
                <button
                  type="button"
                  className={`question__offtopic${offTopicFlagged ? ' question__offtopic--flagged' : ''}`}
                  aria-pressed={offTopicFlagged}
                  disabled={offTopicFlagged || offTopicBusy}
                  onClick={() => onReportOffTopic(question.id)}
                >
                  {offTopicFlagged ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Flag size={14} aria-hidden="true" />
                  )}
                  <span>
                    {offTopicBusy
                      ? 'Отправляем…'
                      : offTopicFlagged
                        ? 'Отмечено: не по теме'
                        : 'Не по теме'}
                  </span>
                </button>
              </div>
            </div>
          ) : null}
          {question.solution ? <QuestionSolutionBlock solution={question.solution} /> : null}
        </div>
      </div>
      <div className="question__rail">{selfCheckGroup}</div>
    </div>
  );
}
