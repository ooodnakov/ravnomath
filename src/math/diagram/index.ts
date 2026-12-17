import { parseChartDiagram } from './chart.ts';
import { parseGeometryDiagram } from './geometry.ts';
import { parseNumberLineDiagram } from './numberline.ts';
import { parsePlotDiagram } from './plot.ts';
import type { DiagramKind, ParsedDiagram } from './shared.ts';

export {
  DIAGRAM_KINDS,
  PLOT_COLORS,
  computeNiceTicks,
  formatTickNumber,
  isDiagramKind,
  samplePlotFunction,
} from './shared.ts';
export type {
  ChartDatum,
  ChartSubtype,
  DiagramKind,
  DiagramParseError,
  GeometryAngle,
  GeometryCircle,
  GeometryPoint,
  GeometryPolygon,
  GeometryRightAngle,
  GeometryScaleMetrics,
  GeometrySegment,
  NumberLineInterval,
  NumberLinePoint,
  ParsedChartDiagram,
  ParsedDiagram,
  ParsedGeometryDiagram,
  ParsedNumberLineDiagram,
  ParsedPlotDiagram,
  PlotFunctionSpec,
  PlotPointSpec,
} from './shared.ts';
export { parsePlotDiagram } from './plot.ts';
export { computeGeometryMetrics, parseGeometryDiagram } from './geometry.ts';
export { parseNumberLineDiagram } from './numberline.ts';
export { parseChartDiagram } from './chart.ts';

export function parseDiagram(kind: DiagramKind, source: string): ParsedDiagram {
  switch (kind) {
    case 'plot':
      return parsePlotDiagram(source);
    case 'geometry':
      return parseGeometryDiagram(source);
    case 'numberline':
      return parseNumberLineDiagram(source);
    case 'chart':
      return parseChartDiagram(source);
    default: {
      const unknown: string = kind;
      return { ok: false, kind: 'plot', error: `Неизвестный тип схемы: «${unknown}»` };
    }
  }
}
