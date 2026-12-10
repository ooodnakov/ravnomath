import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { MathDiagram } from './MathDiagram';
import { MathInteractive } from './MathInteractive';
import { MathFormula } from './MathText';
import { computeInteractiveBlockId, hashStringFnv1a, parseInteractiveBlock } from './interactive';
import { parseMarkdown } from './markdown';
import type { BlockNode, InlineNode } from './markdown';
import './markdown.css';

const PROGRESS_STORAGE_PREFIX = 'anymath:interactive:v1:';

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export function renderInlineNodes(nodes: InlineNode[]): React.ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={index}>{node.value}</Fragment>;
      case 'break':
        return <br key={index} />;
      case 'math':
        return <MathFormula key={index} value={node.value} display={node.display} />;
      case 'code':
        return (
          <code key={index} className="md-code">
            {node.value}
          </code>
        );
      case 'strong':
        return <strong key={index}>{renderInlineNodes(node.children)}</strong>;
      case 'em':
        return <em key={index}>{renderInlineNodes(node.children)}</em>;
      case 'del':
        return <del key={index}>{renderInlineNodes(node.children)}</del>;
      case 'link': {
        const external = isExternalHref(node.href);
        return (
          <a
            key={index}
            href={node.href}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
          >
            {renderInlineNodes(node.children)}
          </a>
        );
      }
    }
  });
}

function scopedHeadingId(id: string, prefix?: string): string {
  return prefix ? `${prefix}-${id}` : id;
}

function collectInteractiveIds(blocks: BlockNode[]): string[] {
  const ids: string[] = [];
  let seq = 0;
  const walk = (list: BlockNode[]) => {
    for (const block of list) {
      if (block.type === 'interactive') {
        if (block.kind === 'geometry-interactive') continue;
        const blockId = computeInteractiveBlockId(block.kind, block.source, seq);
        seq += 1;
        if (parseInteractiveBlock(block.kind, block.source).ok) {
          ids.push(blockId);
        }
      } else if (block.type === 'blockquote') {
        walk(block.blocks);
      } else if (block.type === 'list') {
        for (const item of block.items) {
          walk(item.blocks);
        }
      }
    }
  };
  walk(blocks);
  return ids;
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
  completedSet: ReadonlySet<string>;
  onMarkSolved: (id: string) => void;
  resetVersion: number;
}

function renderBlocks(blocks: BlockNode[], ctx: RenderContext): React.ReactNode {
  return blocks.map((block, index) => {
    switch (block.type) {
      case 'heading': {
        const content = renderInlineNodes(block.children);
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
            {renderInlineNodes(block.children)}
          </p>
        );
      case 'math_block':
        return (
          <div key={index} className="md-formula">
            <MathFormula value={block.value} display />
          </div>
        );
      case 'blockquote':
        return (
          <blockquote
            key={index}
            className={`md-quote md-quote--${block.variant}`}
          >
            {renderBlocks(block.blocks, ctx)}
          </blockquote>
        );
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
                <div className="md-list__text">{renderInlineNodes(item.children)}</div>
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
                      {renderInlineNodes(cell)}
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
                        {renderInlineNodes(cell)}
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
        return <MathDiagram key={index} kind={block.kind} source={block.source} />;
      case 'interactive': {
        if (block.kind === 'geometry-interactive') {
          return <MathInteractive key={index} kind={block.kind} source={block.source} />;
        }
        const blockSeq = ctx.interactiveCursor.index;
        ctx.interactiveCursor.index += 1;
        const blockId = computeInteractiveBlockId(block.kind, block.source, blockSeq);
        return (
          <MathInteractive
            key={`${blockId}-${ctx.resetVersion}`}
            kind={block.kind}
            source={block.source}
            solved={ctx.completedSet.has(blockId)}
            onSolved={() => ctx.onMarkSolved(blockId)}
          />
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
  const blocks = useMemo(
    () => externalBlocks ?? parseMarkdown(content),
    [externalBlocks, content],
  );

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

  const renderedBlocks = renderBlocks(blocks, {
    headingIdPrefix,
    interactiveCursor: { index: 0 },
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
      {renderedBlocks}
    </div>
  );
}
