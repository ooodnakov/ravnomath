export interface MathPart {
  type: 'text' | 'math';
  value: string;
  display: boolean;
}

export function splitMath(input: string): MathPart[];
export function hasMath(input: string): boolean;
