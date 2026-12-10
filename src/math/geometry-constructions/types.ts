import type JXG from 'jsxgraph';

export interface GeometryColors {
  ink: string;
  muted: string;
  accent: string;
  paper: string;
  accentSoft: string;
}

export interface GeometryConstruction {
  title: string;
  instruction: string;
  prompt: string;
  controlLabel: string;
  min: number;
  max: number;
  step: number;
  initial: number;
  boundingBox: [number, number, number, number];
  describe(value: number): string;
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void): (value: number) => void;
}
