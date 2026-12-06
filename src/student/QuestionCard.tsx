import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Paperclip, Sigma } from 'lucide-react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Field } from '@base-ui/react/field';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { plural, selfCheckLabels } from '../format';
import { expressionToLatex, parseExpression } from '../math/expression.js';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import { SolutionUploader } from '../platform/SolutionUploader';
import type { PlatformLeafQuestion, SubmissionAttachment } from '../platform/studentTypes';
import type { GrammaticalGender, SelfCheck } from '../types';
import { isSelfCheck, splitFraction } from './draftStorage';
import { MathKeypad } from './MathKeypad';

const SELF_CHECK_OPTIONS: SelfCheck[] = ['alone', 'hint', 'stuck'];
const DIAGRAM_FENCE_RE = /```(?:plot|geometry)\b/i;

export interface QuestionCardProps {
  idPrefix: string;
  question: PlatformLeafQuestion;
  number: string;
  displayNumber?: string;
  isSubquestion?: boolean;
  value: string;
  selfCheck: SelfCheck | undefined;
  grammaticalGender?: GrammaticalGender;
  hintOpened: boolean;
  skipped: boolean;
  needsRevision: boolean;
  error: string | undefined;
  assignmentId?: string;
  homeworkId?: string;
  allowAttachments: boolean;
  attachments: SubmissionAttachment[];
  onAttachmentsChange: (
    updater: (prev: SubmissionAttachment[]) => SubmissionAttachment[],
  ) => void;
  onAnswerChange: (questionId: string, value: string) => void;
  onFractionChange: (
    questionId: string,
    part: 'numerator' | 'denominator',
    value: string,
  ) => void;
  onSelfCheckChange: (questionId: string, check: SelfCheck) => void;
  onHintOpen: (questionId: string) => void;
  onToggleSkip: (questionId: string) => void;
  registerControl: (element: HTMLElement | null) => void;
}

export function QuestionCard({
  idPrefix,
  question,
  number,
  displayNumber,
  isSubquestion = false,
  value,
  selfCheck,
  grammaticalGender = 'neutral',
  hintOpened,
  skipped,
  needsRevision,
  error,
  assignmentId,
  homeworkId,
  allowAttachments,
  attachments,
  onAttachmentsChange,
  onAnswerChange,
  onFractionChange,
  onSelfCheckChange,
  onHintOpen,
  onToggleSkip,
  registerControl,
}: QuestionCardProps) {
  const invalid = Boolean(error) && !skipped;
  const errorId = `${idPrefix}-q-${question.id}-error`;
  const promptId = `${idPrefix}-q-${question.id}-prompt`;
  const numId = `${idPrefix}-q-${question.id}-numerator`;
  const denId = `${idPrefix}-q-${question.id}-denominator`;
  const openId = `${idPrefix}-q-${question.id}-open`;
  const exprId = `${idPrefix}-q-${question.id}-expression`;
  const [numerator, denominator] = splitFraction(value);

  const openTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const exprInputRef = useRef<HTMLInputElement | null>(null);

  const ownAttachmentCount = attachments.filter((a) => a.questionId === question.id).length;
  const [uploaderOpen, setUploaderOpen] = useState(
    () => question.type === 'open' || ownAttachmentCount > 0,
  );
  const [openKeypadVisible, setOpenKeypadVisible] = useState(false);
  const [exprKeypadVisible, setExprKeypadVisible] = useState(true);
  const [hintOpen, setHintOpen] = useState(hintOpened);
  useEffect(() => {
    if (hintOpened) setHintOpen(true);
  }, [hintOpened]);
  const canAttach = allowAttachments && Boolean(assignmentId || homeworkId);
  const showUploader =
    canAttach &&
    (question.type === 'open' || uploaderOpen || ownAttachmentCount > 0);
  const hasMathPreview = question.type === 'open' && value.includes('$');
  const promptHasDiagram = DIAGRAM_FENCE_RE.test(question.prompt);
  const exprTrimmed = question.type === 'expression' ? value.trim() : '';
  const exprParsed = exprTrimmed ? parseExpression(exprTrimmed) : null;
  const exprLatex = exprTrimmed ? expressionToLatex(exprTrimmed) : '';
  const checkLabels = selfCheckLabels(grammaticalGender);

  const selfCheckGroup = (
    <RadioGroup
      className="self-check"
      value={selfCheck ?? ''}
      onValueChange={(next) => {
        if (isSelfCheck(next)) onSelfCheckChange(question.id, next);
      }}
      aria-label="Как решилось задание"
      disabled={skipped}
    >
      {SELF_CHECK_OPTIONS.map((option) => (
        <label key={option} className="self-check__option">
          <Radio.Root value={option} className="self-check__control">
            <Radio.Indicator className="self-check__indicator" />
          </Radio.Root>
          <span className="self-check__text">{checkLabels[option]}</span>
        </label>
      ))}
    </RadioGroup>
  );

  const labelText = displayNumber || number;

  return (
    <div
      className={isSubquestion ? 'question question--sub' : 'question'}
      data-question-id={question.id}
      data-skipped={skipped || undefined}
      data-revision={needsRevision || undefined}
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
                  onClick={() => setOpenKeypadVisible((prev) => !prev)}
                >
                  <Sigma size={15} aria-hidden="true" />
                  <span>Панель формул</span>
                </button>
              </div>
              {openKeypadVisible ? (
                <MathKeypad
                  mode="open"
                  targetRef={openTextareaRef}
                  value={value}
                  onChange={(next) => onAnswerChange(question.id, next)}
                  disabled={skipped}
                />
              ) : null}
              <textarea
                id={openId}
                className="input question__open-input"
                rows={4}
                autoComplete="off"
                placeholder="Запишите ход решения (можно использовать формулы $...$) или прикрепите фото…"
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
                  onClick={() => setExprKeypadVisible((prev) => !prev)}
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
            <>
              <RadioGroup
                className="choice-group"
                value={value}
                onValueChange={(next: string) => onAnswerChange(question.id, next)}
                aria-labelledby={promptId}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                tabIndex={-1}
                ref={registerControl}
              >
                {question.options.map((option) => (
                  <label key={option} className="choice">
                    <Radio.Root value={option} className="choice__control">
                      <Radio.Indicator className="choice__indicator" />
                    </Radio.Root>
                    <MathText className="choice__text" text={option} />
                  </label>
                ))}
              </RadioGroup>
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </>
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

          {canAttach ? (
            showUploader ? (
              <div className="question__attach-wrap">
                {question.type !== 'open' ? (
                  <div className="question__attach-head">
                    <span className="question__attach-title">
                      <Paperclip size={14} aria-hidden="true" />
                      <span>Фото или PDF к заданию {labelText}</span>
                      {ownAttachmentCount > 0 ? (
                        <span className="question__attach-badge num">{ownAttachmentCount}</span>
                      ) : null}
                    </span>
                    {ownAttachmentCount === 0 ? (
                      <button
                        type="button"
                        className="question__attach-collapse"
                        onClick={() => setUploaderOpen(false)}
                      >
                        Свернуть
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <SolutionUploader
                  assignmentId={assignmentId}
                  homeworkId={assignmentId ? undefined : homeworkId}
                  questionId={question.id}
                  attachments={attachments}
                  onAttachmentsChange={onAttachmentsChange}
                  disabled={skipped}
                />
              </div>
            ) : (
              <button
                type="button"
                className="question__attach-toggle"
                disabled={skipped}
                onClick={() => setUploaderOpen(true)}
              >
                <Paperclip size={15} aria-hidden="true" />
                <span>Прикрепить фото решения</span>
                {ownAttachmentCount > 0 ? (
                  <span className="question__attach-badge num">{ownAttachmentCount}</span>
                ) : null}
              </button>
            )
          ) : null}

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
              </div>
              <Collapsible.Panel className="question__hint-panel">
                <p className="question__hint-text">
                  <MathText text={question.hint} />
                </p>
              </Collapsible.Panel>
            </Collapsible.Root>
          ) : null}
        </div>
      </div>
      <div className="question__rail">{selfCheckGroup}</div>
    </div>
  );
}
