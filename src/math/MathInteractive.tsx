import { lazy, Suspense, useMemo } from 'react';
import { parseInteractiveBlock } from '../../shared/math/interactive';
import type { InteractiveKind } from '../../shared/math/interactive';
import { CheckBlockView } from './interactive-ui/CheckBlockView';
import { ExploreBlockView } from './interactive-ui/ExploreBlockView';
import { MatchBlockView } from './interactive-ui/MatchBlockView';
import { OrderBlockView } from './interactive-ui/OrderBlockView';
import { ReactiveBlockView } from './interactive-ui/ReactiveBlockView';
import { KIND_LABELS } from './interactive-ui/shared';
import { StepsBlockView } from './interactive-ui/StepsBlockView';
import './interactive.css';

const GeometryModel = lazy(() => import('./GeometryModel'));

export interface MathInteractiveProps {
  kind: InteractiveKind;
  source: string;
  solved?: boolean;
  onSolved?: () => void;
}

/**
 * Renders a declarative interactive Markdown block. Falls back to a note when the block
 * specification is malformed.
 */
export function MathInteractive({
  kind,
  source,
  solved = false,
  onSolved,
}: MathInteractiveProps) {
  const parsed = useMemo(() => parseInteractiveBlock(kind, source), [kind, source]);

  if (!parsed.ok) {
    return (
      <section
        className="ix-card ix-card--error"
        role="note"
        aria-label={KIND_LABELS[kind]}
      >
        <div className="ix-card__head">
          <span className="ix-badge ix-badge--neutral">{KIND_LABELS[kind]}</span>
        </div>
        <p className="ix-fallback-msg">
          Не удалось отобразить интерактивный блок: {parsed.error}.
        </p>
      </section>
    );
  }

  switch (parsed.kind) {
    case 'check':
      return <CheckBlockView spec={parsed} solved={solved} onSolved={onSolved} />;
    case 'steps':
      return <StepsBlockView spec={parsed} solved={solved} onSolved={onSolved} />;
    case 'explore':
      return <ExploreBlockView spec={parsed} solved={solved} onSolved={onSolved} />;
    case 'reactive':
      return <ReactiveBlockView spec={parsed} solved={solved} onSolved={onSolved} />;
    case 'order':
      return (
        <OrderBlockView
          spec={parsed}
          source={source}
          solved={solved}
          onSolved={onSolved}
        />
      );
    case 'match':
      return (
        <MatchBlockView
          spec={parsed}
          source={source}
          solved={solved}
          onSolved={onSolved}
        />
      );
    case 'geometry-interactive':
      return (
        <Suspense fallback={<p role="status">Загружаем построение…</p>}>
          <GeometryModel
            key={parsed.construction}
            construction={parsed.construction}
            title={parsed.title}
            prompt={parsed.prompt}
          />
        </Suspense>
      );
  }
}
