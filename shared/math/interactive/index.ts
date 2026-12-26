/**
 * Pure TypeScript parser, strict validator, math grading engine, and live
 * exploration evaluator for Brilliant-style interactive Markdown blocks:
 * `check`, `steps`, `explore`, `reactive`, `order`, `match`, and `geometry-interactive`.
 *
 * ZERO `eval` / `new Function` — all algebraic evaluation uses `shared/math/expression.ts`.
 */

import { parseGeometryBlock } from '../geometry.ts';
import { parseExploreBlock } from './explore.ts';
import {
  parseCheckBlock,
  parseMatchBlock,
  parseOrderBlock,
  parseStepsBlock,
} from './parsers.ts';
import { parseReactiveBlock } from './reactive.ts';
import type { InteractiveKind, ParsedInteractiveBlock } from './types.ts';

export {
  DEFAULT_GOAL_TOLERANCE,
  DEFAULT_NUMBER_TOLERANCE,
  EXPLORE_PALETTE,
  INTERACTIVE_KINDS,
  isInteractiveKind,
} from './types.ts';
export type {
  CheckAnswerType,
  CheckCoreSpec,
  CheckVerificationResult,
  ComparisonOp,
  ExploreCircleSpec,
  ExploreConditionComparison,
  ExploreFnSpec,
  ExploreGoalSpec,
  ExplorePointSpec,
  ExplorePolygonSpec,
  ExplorePolygonVertexSpec,
  ExploreReadoutSpec,
  ExploreSegmentSpec,
  ExploreSliderSpec,
  ExploreVectorSpec,
  InteractiveKind,
  InteractiveParseError,
  MatchPairSpec,
  OrderVerificationResult,
  ParsedCheckBlock,
  ParsedExploreBlock,
  ParsedInteractiveBlock,
  ParsedMatchBlock,
  ParsedOrderBlock,
  ParsedReactiveBlock,
  ParsedReactiveTemplate,
  ParsedStepsBlock,
  ReactiveCaseSpec,
  ReactiveCaseTone,
  ReactiveTemplateToken,
  ReducedFraction,
  StepItemSpec,
} from './types.ts';
export {
  computeDeterministicShuffle,
  computeInteractiveBlockId,
  hashStringFnv1a,
} from './yamlMini.ts';
export {
  checkOrderSequence,
  formatNumberDisplay,
  fractionsEqual,
  parseFractionInput,
  parseNumberInput,
  verifyCheckAnswer,
} from './checkVerifier.ts';
export {
  clampSliderValue,
  computeExploreTicks,
  evaluateExploreCircle,
  evaluateExploreCondition,
  evaluateExploreGoal,
  evaluateExplorePoint,
  evaluateExplorePolygon,
  evaluateExploreReadout,
  evaluateExploreSegment,
  evaluateExploreVector,
  formatExploreNumber,
  formatExploreTick,
  getDefaultSliderValues,
  sampleExploreFunction,
} from './exploreEngine.ts';
export { parseExploreBlock } from './explore.ts';
export {
  evaluateReactiveCases,
  parseReactiveBlock,
  parseReactiveTemplate,
  renderReactiveTemplate,
} from './reactive.ts';
export {
  parseCheckBlock,
  parseMatchBlock,
  parseOrderBlock,
  parseStepsBlock,
} from './parsers.ts';

/**
 * Strictly parses and validates an interactive fenced Markdown block.
 * Never throws; returns `{ ok: false, kind, error }` on invalid JSON/YAML or schema violations.
 */
export function parseInteractiveBlock(
  kind: InteractiveKind,
  source: string,
): ParsedInteractiveBlock {
  switch (kind) {
    case 'check':
      return parseCheckBlock(source);
    case 'steps':
      return parseStepsBlock(source);
    case 'explore':
      return parseExploreBlock(source);
    case 'reactive':
      return parseReactiveBlock(source);
    case 'order':
      return parseOrderBlock(source);
    case 'match':
      return parseMatchBlock(source);
    case 'geometry-interactive': {
      const parsed = parseGeometryBlock(source);
      return parsed.ok ? { ok: true, kind, ...parsed.value } : { ...parsed, kind };
    }
  }
}
