export type ExpressionAst =
  | { type: 'number'; value: number; raw: string }
  | { type: 'const'; name: 'pi'; value: number }
  | { type: 'var'; name: string }
  | { type: 'unary'; op: '-'; operand: ExpressionAst }
  | {
      type: 'binary';
      op: '+' | '-' | '*' | '/' | '^';
      left: ExpressionAst;
      right: ExpressionAst;
      implicit?: boolean;
    }
  | {
      type: 'call';
      name: 'sqrt' | 'abs' | 'sin' | 'cos' | 'tan' | 'ln' | 'log';
      arg: ExpressionAst;
    };

export type ParseExpressionResult =
  | { ok: true; ast: ExpressionAst; variables: string[]; error: null }
  | { ok: false; ast: null; variables: string[]; error: string };

export function parseExpression(input: string): ParseExpressionResult;
export function evaluateExpression(
  ast: ExpressionAst | null | undefined,
  scope?: Record<string, number>,
): number;
export function expressionsEquivalent(a: string, b: string): boolean;
export function expressionToLatex(raw: string): string;
