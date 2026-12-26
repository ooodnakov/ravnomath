import type { ExpressionAst } from '../expression.ts';
import type { GeometryBlockSpec } from '../geometry.ts';

export type InteractiveKind =
  | 'check'
  | 'steps'
  | 'explore'
  | 'reactive'
  | 'order'
  | 'match'
  | 'geometry-interactive';

export const INTERACTIVE_KINDS: readonly InteractiveKind[] = [
  'check',
  'steps',
  'explore',
  'reactive',
  'order',
  'match',
  'geometry-interactive',
] as const;

const INTERACTIVE_KIND_SET: ReadonlySet<string> = new Set<string>(INTERACTIVE_KINDS);

export function isInteractiveKind(value: string): value is InteractiveKind {
  return INTERACTIVE_KIND_SET.has(value);
}

export type CheckAnswerType = 'choice' | 'number' | 'fraction' | 'expression';

export const CHECK_TYPES: ReadonlySet<string> = new Set<CheckAnswerType>([
  'choice',
  'number',
  'fraction',
  'expression',
]);

export const EXPLORE_PALETTE: readonly string[] = [
  '#1f4fd8',
  '#2d6a4f',
  '#8a5300',
  '#46535c',
  '#b3261e',
  '#0f766e',
] as const;

export const DEFAULT_NUMBER_TOLERANCE = 1e-6;
export const DEFAULT_GOAL_TOLERANCE = 1e-4;

export interface ReducedFraction {
  num: number;
  den: number;
}

export interface CheckCoreSpec {
  prompt: string;
  type: CheckAnswerType;
  options?: string[];
  /** Canonical answer: string for choice/fraction/expression, finite number for number. */
  answer: string | number;
  /** Human-readable answer for reveal UI. */
  displayAnswer: string;
  tolerance: number;
  variables?: string[];
  hint?: string;
  explain?: string;
}

export interface ParsedCheckBlock extends CheckCoreSpec {
  ok: true;
  kind: 'check';
  title?: string;
}

export interface StepItemSpec {
  title?: string;
  body: string;
  check?: CheckCoreSpec;
}

export interface ParsedStepsBlock {
  ok: true;
  kind: 'steps';
  title?: string;
  prompt?: string;
  steps: StepItemSpec[];
}

export interface ExploreSliderSpec {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
}

export interface ExploreFnSpec {
  fn: string;
  label: string;
  dashed: boolean;
  color: string;
  ast: ExpressionAst;
}

export interface ExplorePointSpec {
  xExpr: string;
  yExpr: string;
  xAst: ExpressionAst;
  yAst: ExpressionAst;
  label?: string;
}

export interface ExploreSegmentSpec {
  x1Expr: string;
  y1Expr: string;
  x2Expr: string;
  y2Expr: string;
  x1Ast: ExpressionAst;
  y1Ast: ExpressionAst;
  x2Ast: ExpressionAst;
  y2Ast: ExpressionAst;
  label?: string;
  dashed: boolean;
  color: string;
}

export interface ExploreVectorSpec {
  x1Expr: string;
  y1Expr: string;
  x2Expr: string;
  y2Expr: string;
  x1Ast: ExpressionAst;
  y1Ast: ExpressionAst;
  x2Ast: ExpressionAst;
  y2Ast: ExpressionAst;
  label?: string;
  color: string;
}

export interface ExploreCircleSpec {
  cxExpr: string;
  cyExpr: string;
  rExpr: string;
  cxAst: ExpressionAst;
  cyAst: ExpressionAst;
  rAst: ExpressionAst;
  label?: string;
  dashed: boolean;
  color: string;
  fill: boolean;
}

export interface ExplorePolygonVertexSpec {
  xExpr: string;
  yExpr: string;
  xAst: ExpressionAst;
  yAst: ExpressionAst;
}

export interface ExplorePolygonSpec {
  vertices: ExplorePolygonVertexSpec[];
  label?: string;
  color: string;
  fill: boolean;
  dashed: boolean;
}

export interface ExploreReadoutSpec {
  label: string;
  expr: string;
  ast: ExpressionAst;
  unit?: string;
  precision?: number;
}

export type ComparisonOp = '==' | '!=' | '<' | '<=' | '>' | '>=';

export interface ExploreConditionComparison {
  op: ComparisonOp;
  left: ExpressionAst;
  right: ExpressionAst;
}

export interface ExploreGoalSpec {
  prompt: string;
  condition: string;
  /** Disjunction (OR) of conjunctions (AND) of safe AST comparisons. */
  clauses: ExploreConditionComparison[][];
  tolerance: number;
  explain?: string;
}

export interface ParsedExploreBlock {
  ok: true;
  kind: 'explore';
  title?: string;
  prompt?: string;
  xRange: [number, number];
  yRange: [number, number];
  hasPlot: boolean;
  equalAxis: boolean;
  sliders: ExploreSliderSpec[];
  fns: ExploreFnSpec[];
  points: ExplorePointSpec[];
  segments: ExploreSegmentSpec[];
  vectors: ExploreVectorSpec[];
  circles: ExploreCircleSpec[];
  polygons: ExplorePolygonSpec[];
  readouts: ExploreReadoutSpec[];
  goal?: ExploreGoalSpec;
}

export type ReactiveTemplateToken =
  | { type: 'text'; value: string }
  | {
      type: 'expr';
      raw: string;
      expr: string;
      ast: ExpressionAst;
      precision?: number;
    };

export interface ParsedReactiveTemplate {
  raw: string;
  tokens: ReactiveTemplateToken[];
}

export type ReactiveCaseTone = 'neutral' | 'ok' | 'warn';

export interface ReactiveCaseSpec {
  when: string;
  clauses: ExploreConditionComparison[][];
  text: string;
  textTemplate: ParsedReactiveTemplate;
  tone?: ReactiveCaseTone;
}

export interface ParsedReactiveBlock {
  ok: true;
  kind: 'reactive';
  title?: string;
  prompt?: string;
  sliders: ExploreSliderSpec[];
  template: string;
  parsedTemplate: ParsedReactiveTemplate;
  cases: ReactiveCaseSpec[];
  readouts: ExploreReadoutSpec[];
  goal?: ExploreGoalSpec;
}

export interface ParsedOrderBlock {
  ok: true;
  kind: 'order';
  title?: string;
  prompt: string;
  items: string[];
  hint?: string;
  explain?: string;
}

export interface MatchPairSpec {
  left: string;
  right: string;
}

export interface ParsedMatchBlock {
  ok: true;
  kind: 'match';
  title?: string;
  prompt: string;
  pairs: MatchPairSpec[];
  hint?: string;
  explain?: string;
}

export interface InteractiveParseError {
  ok: false;
  kind: InteractiveKind;
  error: string;
}

export interface ParsedGeometryBlock extends GeometryBlockSpec {
  ok: true;
  kind: 'geometry-interactive';
}

export type ParsedInteractiveBlock =
  | ParsedCheckBlock
  | ParsedStepsBlock
  | ParsedExploreBlock
  | ParsedReactiveBlock
  | ParsedOrderBlock
  | ParsedMatchBlock
  | ParsedGeometryBlock
  | InteractiveParseError;

export interface CheckVerificationResult {
  correct: boolean;
  empty?: boolean;
  invalidInput?: boolean;
  feedback: string;
}

export interface OrderVerificationResult {
  solved: boolean;
  positionCorrect: boolean[];
  correctCount: number;
  total: number;
}
