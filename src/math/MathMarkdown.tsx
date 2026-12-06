import { Fragment, useMemo } from 'react';
import { MathDiagram } from './MathDiagram';
import { MathFormula } from './MathText';
import { parseMarkdown } from './markdown.js';
import type { BlockNode, InlineNode } from './markdown.js';
import './markdown.css';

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

function renderBlocks(blocks: BlockNode[], headingIdPrefix?: string): React.ReactNode {
  return blocks.map((block, index) => {
    switch (block.type) {
      case 'heading': {
        const content = renderInlineNodes(block.children);
        const headingId = scopedHeadingId(block.id, headingIdPrefix);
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
            {renderBlocks(block.blocks, headingIdPrefix)}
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
                    {renderBlocks(item.blocks, headingIdPrefix)}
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
}

/**
 * Renders structured Markdown with KaTeX math as pure React elements.
 * Only KaTeX formulas go through `MathFormula` (`trust: false`).
 */
export function MathMarkdown({
  content,
  blocks: externalBlocks,
  className,
  headingIdPrefix,
}: MathMarkdownProps) {
  const blocks = useMemo(
    () => externalBlocks ?? parseMarkdown(content),
    [externalBlocks, content],
  );

  return (
    <div className={className ? `md ${className}` : 'md'}>
      {renderBlocks(blocks, headingIdPrefix)}
    </div>
  );
}
