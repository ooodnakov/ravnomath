import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { InlineBlankNode, InlineChoiceNode, InlineNode } from '../../shared/math/markdown';
import { InlineBlank } from './InlineBlank';
import { MathFormula } from './MathText';

export interface InlineInteractiveRenderContext {
  nextId: (node: InlineBlankNode | InlineChoiceNode) => string;
  completedSet: ReadonlySet<string>;
  onMarkSolved: (id: string) => void;
  resetVersion: number;
}

export interface RenderInlineOptions {
  headingIdPrefix?: string;
  inlineInteractive?: InlineInteractiveRenderContext;
}

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export function renderInlineNodes(
  nodes: InlineNode[],
  options?: RenderInlineOptions,
): ReactNode {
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
        return <strong key={index}>{renderInlineNodes(node.children, options)}</strong>;
      case 'em':
        return <em key={index}>{renderInlineNodes(node.children, options)}</em>;
      case 'del':
        return <del key={index}>{renderInlineNodes(node.children, options)}</del>;
      case 'link': {
        const external = isExternalHref(node.href);
        return (
          <a
            key={index}
            href={node.href}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
          >
            {renderInlineNodes(node.children, options)}
          </a>
        );
      }
      case 'eq_ref': {
        if (node.eqNumber !== null) {
          const targetId = options?.headingIdPrefix
            ? `${options.headingIdPrefix}-eq-${node.label}`
            : `eq-${node.label}`;
          return (
            <a key={index} href={`#${targetId}`} className="md-eq-ref">
              ({node.eqNumber})
            </a>
          );
        }
        return (
          <span
            key={index}
            className="md-eq-ref md-eq-ref--missing"
            title={`Формула ${node.label} не найдена`}
          >
            (?)
          </span>
        );
      }
      case 'inline_blank':
      case 'inline_choice': {
        const interactive = options?.inlineInteractive;
        if (interactive) {
          const id = interactive.nextId(node);
          return (
            <InlineBlank
              key={`${id}-${interactive.resetVersion}`}
              node={node}
              solved={interactive.completedSet.has(id)}
              onSolved={() => interactive.onMarkSolved(id)}
              seed={id}
            />
          );
        }
        return <InlineBlank key={index} node={node} />;
      }
    }
  });
}
