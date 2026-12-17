/**
 * Pure TypeScript parser, strict validator, math grading engine, and live
 * exploration evaluator for Brilliant-style interactive Markdown blocks:
 * `check`, `steps`, `explore`, `order`, `match`, and `geometry-interactive`.
 *
 * ZERO `eval` / `new Function` — all algebraic evaluation uses `src/math/expression.ts`.
 */

import { parseGeometryBlock } from '../geometry.ts';
import { parseExploreBlock } from './explore.ts';
import {
  parseCheckBlock,
  parseMatchBlock,
  parseOrderBlock,
  parseStepsBlock,
} from './parsers.ts';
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
  ExploreConditionComparison,
  ExploreFnSpec,
  ExploreGoalSpec,
  ExplorePointSpec,
  ExploreReadoutSpec,
  ExploreSliderSpec,
  InteractiveKind,
  InteractiveParseError,
  MatchPairSpec,
  OrderVerificationResult,
  ParsedCheckBlock,
  ParsedExploreBlock,
  ParsedInteractiveBlock,
  ParsedMatchBlock,
  ParsedOrderBlock,
  ParsedStepsBlock,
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
  evaluateExploreGoal,
  evaluateExplorePoint,
  evaluateExploreReadout,
  formatExploreNumber,
  formatExploreTick,
  getDefaultSliderValues,
  sampleExploreFunction,
} from './exploreEngine.ts';
export { parseExploreBlock } from './explore.ts';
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
