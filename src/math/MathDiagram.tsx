import { memo, useId, useMemo } from 'react';
import { parseDiagram } from '../../shared/math/diagram';
import type { DiagramKind } from '../../shared/math/diagram';
import { ChartSvg } from './diagram-svg/ChartSvg';
import { GeometrySvg } from './diagram-svg/GeometrySvg';
import { NumberLineSvg } from './diagram-svg/NumberLineSvg';
import { PlotSvg } from './diagram-svg/PlotSvg';

const DIAGRAM_ERROR_LABELS: Record<DiagramKind, { aria: string; accusative: string }> = {
  plot: { aria: 'График не построен', accusative: 'график' },
  geometry: { aria: 'Чертёж не построен', accusative: 'чертёж' },
  numberline: { aria: 'Числовая прямая не построена', accusative: 'числовую прямую' },
  chart: { aria: 'Диаграмма не построена', accusative: 'диаграмму' },
};

export interface MathDiagramProps {
  kind: DiagramKind;
  source: string;
}

export const MathDiagram = memo(function MathDiagram({ kind, source }: MathDiagramProps) {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const parsed = useMemo(() => parseDiagram(kind, source), [kind, source]);

  if (!parsed.ok) {
    const labels = DIAGRAM_ERROR_LABELS[kind] ?? DIAGRAM_ERROR_LABELS.geometry;
    return (
      <figure
        className="md-diagram md-diagram--error"
        role="img"
        aria-label={labels.aria}
      >
        <p className="md-diagram__fallback">
          Не удалось построить {labels.accusative}: {parsed.error}
        </p>
      </figure>
    );
  }

  if (parsed.kind === 'plot') {
    return <PlotSvg data={parsed} uid={uid} />;
  }
  if (parsed.kind === 'numberline') {
    return <NumberLineSvg data={parsed} uid={uid} />;
  }
  if (parsed.kind === 'chart') {
    return <ChartSvg data={parsed} uid={uid} />;
  }

  return <GeometrySvg data={parsed} />;
});
