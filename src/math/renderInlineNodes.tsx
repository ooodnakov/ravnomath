import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { InlineNode } from './markdown';
import { MathFormula } from './MathText';

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export function renderInlineNodes(nodes: InlineNode[]): ReactNode {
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
