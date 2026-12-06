export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'break' }
  | { type: 'math'; value: string; display: boolean }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] };

export interface ListItemNode {
  children: InlineNode[];
  blocks: BlockNode[];
}

export type TableAlign = 'left' | 'center' | 'right' | null;
export type QuoteVariant = 'default' | 'rule' | 'example' | 'important';
export type DiagramKind = 'plot' | 'geometry';

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; id: string; text: string; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'math_block'; value: string }
  | { type: 'blockquote'; variant: QuoteVariant; blocks: BlockNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItemNode[] }
  | { type: 'table'; alignments: TableAlign[]; header: InlineNode[][]; rows: InlineNode[][][] }
  | { type: 'code_block'; lang: string; value: string }
  | { type: 'diagram'; kind: DiagramKind; source: string }
  | { type: 'hr' };

export interface HeadingSummary {
  id: string;
  level: 1 | 2 | 3 | 4;
  text: string;
  children: InlineNode[];
}

export function parseInline(input: string): InlineNode[];
export function parseMarkdown(input: string): BlockNode[];
export function extractHeadings(blocks: BlockNode[]): HeadingSummary[];
