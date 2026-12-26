import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { MathFormula } from './MathText';
import { computeInteractiveBlockId, hashStringFnv1a } from '../../shared/math/interactive';
import { collectEquationNumbers, collectInteractiveIds, computeInlineInteractiveId, parseMarkdownDocument } from '../../shared/math/markdown';
import { EquationContext } from './interactive-ui/shared';
import type { BlockNode, QuoteVariant } from '../../shared/math/markdown';
import { renderInlineNodes } from './renderInlineNodes';
import type { RenderInlineOptions } from './renderInlineNodes';
import './markdown.css';

export { renderInlineNodes };

const LazyMathDiagram = lazy(() =>
  import('./MathDiagram').then((m) => ({ default: m.MathDiagram })),
);
const LazyMathInteractive = lazy(() =>
  import('./MathInteractive').then((m) => ({ default: m.MathInteractive })),
);

const PROGRESS_STORAGE_PREFIX = 'anymath:interactive:v1:';

const DEFAULT_COLLAPSIBLE_TITLE: Record<QuoteVariant, string> = {
  proof: 'Доказательство',
  solution: 'Решение',
  rule: 'Правило',
  example: 'Пример',
  important: 'Важно',
  default: 'Заметка',
};

function scopedHeadingId(id: string, prefix?: string): string {
  return prefix ? `${prefix}-${id}` : id;
}

function CollapsibleQuote({
  variant,
  defaultOpen,
  summary,
  children,
}: {
  variant: QuoteVariant;
  defaultOpen?: boolean;
  summary: React.ReactNode;
  children: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(Boolean(defaultOpen));

  return (
    <details
      className={`md-quote md-quote--${variant} md-quote--collapsible`}
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="md-quote__summary">
        <span className="md-quote__caret" aria-hidden="true" />
        <span className="md-quote__summary-label">{summary}</span>
      </summary>
      <div className="md-quote__body">{children}</div>
    </details>
  );
}

function loadCompletedProgress(storageKey: string, validIds: readonly string[]): Set<string> {
  if (typeof window === 'undefined' || validIds.length === 0) return new Set();
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return new Set();
    const list = (parsed as { completed?: unknown }).completed;
    if (!Array.isArray(list)) return new Set();
    const allowed = new Set(validIds);
    const out = new Set<string>();
    for (const entry of list) {
      if (typeof entry === 'string' && allowed.has(entry)) {
        out.add(entry);
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

function saveCompletedProgress(storageKey: string, completed: ReadonlySet<string>): void {
  if (typeof window === 'undefined') return;
  try {
    if (completed.size === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify({ completed: [...completed] }));
    }
  } catch {
    // Ignore storage quota or private-mode errors calmly
  }
}

interface RenderContext {
  headingIdPrefix?: string;
  interactiveCursor: { index: number };
  inlineOptions: RenderInlineOptions;
  completedSet: ReadonlySet<string>;
  onMarkSolved: (id: string) => void;
  resetVersion: number;
}

function renderBlocks(blocks: BlockNode[], ctx: RenderContext): React.ReactNode {
  return blocks.map((block, index) => {
    switch (block.type) {
      case 'heading': {
        const content = renderInlineNodes(block.children, ctx.inlineOptions);
        const headingId = scopedHeadingId(block.id, ctx.headingIdPrefix);
        if (block.level <= 2) {
          return (
            <h2 key={index} id={headingId} className="md-h2">
              {content}
            </h2>
          );
        }
        if (block.level === 3) {
          return (
            <h3 key={index} id={headingId} className="md-h3">
              {content}
            </h3>
          );
        }
        return (
          <h4 key={index} id={headingId} className="md-h4">
            {content}
          </h4>
        );
      }
      case 'paragraph':
        return (
          <p key={index} className="md-p">
            {renderInlineNodes(block.children, ctx.inlineOptions)}
          </p>
        );
      case 'math_block': {
        const eqId = block.label
          ? scopedHeadingId(`eq-${block.label}`, ctx.headingIdPrefix)
          : undefined;
        if (block.label && block.eqNumber !== undefined) {
          return (
            <div key={index} id={eqId} className="md-formula md-formula--numbered">
              <div className="md-formula__body">
                <MathFormula value={block.value} display />
              </div>
              <span className="md-formula__number" aria-label={`Формула ${block.eqNumber}`}>
                ({block.eqNumber})
              </span>
            </div>
          );
        }
        return (
          <div key={index} id={eqId} className="md-formula">
            <MathFormula value={block.value} display />
          </div>
        );
      }
      case 'blockquote': {
        if (block.collapsible) {
          const summaryContent = block.titleChildren?.length
            ? renderInlineNodes(block.titleChildren, ctx.inlineOptions)
            : DEFAULT_COLLAPSIBLE_TITLE[block.variant];
          return (
            <CollapsibleQuote
              key={index}
              variant={block.variant}
              defaultOpen={block.defaultOpen}
              summary={summaryContent}
            >
              {renderBlocks(block.blocks, ctx)}
            </CollapsibleQuote>
          );
        }
        return (
          <blockquote
            key={index}
            className={`md-quote md-quote--${block.variant}`}
          >
            {block.titleChildren?.length ? (
              <div className="md-quote__title">
                {renderInlineNodes(block.titleChildren, ctx.inlineOptions)}
              </div>
            ) : null}
            {renderBlocks(block.blocks, ctx)}
          </blockquote>
        );
      }
      case 'list': {
        const Tag = block.ordered ? 'ol' : 'ul';
        return (
          <Tag
            key={index}
            className={`md-list${block.ordered ? ' md-list--ordered' : ''}`}
            start={block.ordered && block.start !== 1 ? block.start : undefined}
          >
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex} className="md-list__item">
                <div className="md-list__text">
                  {renderInlineNodes(item.children, ctx.inlineOptions)}
                </div>
                {item.blocks.length ? (
                  <div className="md-list__nested">
                    {renderBlocks(item.blocks, ctx)}
                  </div>
                ) : null}
              </li>
            ))}
          </Tag>
        );
      }
      case 'table':
        return (
          <div key={index} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.header.map((cell, colIndex) => (
                    <th
                      key={colIndex}
                      style={
                        block.alignments[colIndex]
                          ? { textAlign: block.alignments[colIndex] ?? undefined }
                          : undefined
                      }
                    >
                      {renderInlineNodes(cell, ctx.inlineOptions)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, colIndex) => (
                      <td
                        key={colIndex}
                        style={
                          block.alignments[colIndex]
                            ? { textAlign: block.alignments[colIndex] ?? undefined }
                            : undefined
                        }
                      >
                        {renderInlineNodes(cell, ctx.inlineOptions)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'code_block':
        return (
          <pre key={index} className="md-pre">
            <code>{block.value}</code>
          </pre>
        );
      case 'diagram':
        return (
          <Suspense key={index} fallback={null}>
            <LazyMathDiagram kind={block.kind} source={block.source} />
          </Suspense>
        );
      case 'interactive': {
        if (block.kind === 'geometry-interactive') {
          return (
            <Suspense key={index} fallback={null}>
              <LazyMathInteractive kind={block.kind} source={block.source} />
            </Suspense>
          );
        }
        const blockSeq = ctx.interactiveCursor.index;
        ctx.interactiveCursor.index += 1;
        const blockId = computeInteractiveBlockId(block.kind, block.source, blockSeq);
        return (
          <Suspense key={`${blockId}-${ctx.resetVersion}`} fallback={null}>
            <LazyMathInteractive
              kind={block.kind}
              source={block.source}
              solved={ctx.completedSet.has(blockId)}
              onSolved={() => ctx.onMarkSolved(blockId)}
            />
          </Suspense>
        );
      }
      case 'hr':
        return <hr key={index} className="md-hr" />;
    }
  });
}

interface MathMarkdownProps {
  content: string;
  blocks?: BlockNode[];
  className?: string;
  headingIdPrefix?: string;
  noteKey?: string;
}

/**
 * Renders structured Markdown with KaTeX math and Brilliant-style interactive
 * blocks as pure React elements. Only KaTeX formulas go through `MathFormula` (`trust: false`).
 */
export function MathMarkdown({
  content,
  blocks: externalBlocks,
  className,
  headingIdPrefix,
  noteKey,
}: MathMarkdownProps) {
  const { blocks, equations } = useMemo(
    () => externalBlocks
      ? { blocks: externalBlocks, equations: collectEquationNumbers(externalBlocks) }
      : parseMarkdownDocument(content),
    [externalBlocks, content],
  );
  const equationContext = useMemo(() => ({ equations, headingIdPrefix }), [equations, headingIdPrefix]);

  const interactiveIds = useMemo(() => collectInteractiveIds(blocks), [blocks]);

  const storageKey = useMemo(() => {
    const cleanKey = typeof noteKey === 'string' ? noteKey.trim() : '';
    if (cleanKey) return `${PROGRESS_STORAGE_PREFIX}note:${cleanKey}`;
    const seed = content || interactiveIds.join('|');
    return `${PROGRESS_STORAGE_PREFIX}hash:${hashStringFnv1a(seed)}`;
  }, [noteKey, content, interactiveIds]);

  const [completedSet, setCompletedSet] = useState<Set<string>>(() =>
    loadCompletedProgress(storageKey, interactiveIds),
  );
  const [resetVersion, setResetVersion] = useState(0);

  useEffect(() => {
    setCompletedSet(loadCompletedProgress(storageKey, interactiveIds));
  }, [storageKey, interactiveIds]);

  const handleMarkSolved = useCallback(
    (id: string) => {
      setCompletedSet((prev) => {
        if (prev.has(id)) return prev;
        const next = new Set(prev);
        next.add(id);
        saveCompletedProgress(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const handleResetProgress = useCallback(() => {
    const empty = new Set<string>();
    setCompletedSet(empty);
    saveCompletedProgress(storageKey, empty);
    setResetVersion((v) => v + 1);
  }, [storageKey]);

  const totalInteractive = interactiveIds.length;
  const completedCount = interactiveIds.reduce(
    (acc, id) => (completedSet.has(id) ? acc + 1 : acc),
    0,
  );
  const allComplete = totalInteractive > 0 && completedCount === totalInteractive;
  const progressPct =
    totalInteractive > 0 ? Math.round((completedCount / totalInteractive) * 100) : 0;

  const inlineCursor = { index: 0 };
  const inlineOptions: RenderInlineOptions = {
    headingIdPrefix,
    inlineInteractive: {
      nextId: (node) => {
        const id = computeInlineInteractiveId(node.type, node.raw, inlineCursor.index);
        inlineCursor.index += 1;
        return id;
      },
      completedSet,
      onMarkSolved: handleMarkSolved,
      resetVersion,
    },
  };

  const renderedBlocks = renderBlocks(blocks, {
    headingIdPrefix,
    interactiveCursor: { index: 0 },
    inlineOptions,
    completedSet,
    onMarkSolved: handleMarkSolved,
    resetVersion,
  });

  return (
    <div className={className ? `md ${className}` : 'md'}>
      {totalInteractive > 0 ? (
        <div
          className={allComplete ? 'md-progress md-progress--complete' : 'md-progress'}
          role="region"
          aria-label="Прогресс по интерактивным заданиям"
        >
          <div className="md-progress__info">
            <div className="md-progress__label">
              <span>
                Интерактивные задания: {completedCount} из {totalInteractive}
              </span>
            </div>
            <div className="md-progress__track" aria-hidden="true">
              <div className="md-progress__fill" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
          {completedCount > 0 ? (
            <button
              type="button"
              className="ix-btn ix-btn--ghost"
              onClick={handleResetProgress}
            >
              Сбросить прогресс
            </button>
          ) : null}
        </div>
      ) : null}
      <EquationContext value={equationContext}>{renderedBlocks}</EquationContext>
    </div>
  );
}
