import { test } from 'bun:test';
import assert from 'node:assert/strict';
import type JXG from 'jsxgraph';
import twoTangentsCircle from '../src/math/geometry-constructions/two-tangents-circle.ts';

interface CreatedCall {
  type: string;
  parents: unknown[];
  attrs: Record<string, unknown>;
}

test('two-tangents-circle: draws square nonreflexangle marks at both tangency points', () => {
  const calls: CreatedCall[] = [];
  let gliderX = twoTangentsCircle.initial;
  const dragHandlers: Array<() => void> = [];
  let updateCount = 0;

  const mockBoard = {
    create(type: string, parents: unknown[], attrs: Record<string, unknown> = {}) {
      calls.push({ type, parents, attrs });
      if (type === 'glider') {
        return {
          __kind: 'glider',
          X: () => gliderX,
          on(event: string, cb: () => void) {
            if (event === 'drag') dragHandlers.push(cb);
          },
          setPosition(_method: unknown, coords: [number, number]) {
            gliderX = coords[0];
          },
        };
      }
      return {
        __kind: type,
        name: attrs.name,
        parents,
      };
    },
    update() {
      updateCount += 1;
    },
  } as unknown as JXG.Board;

  const colors = {
    ink: '#151b20',
    muted: '#5f6b76',
    accent: '#1f4fd8',
    paper: '#ffffff',
    accentSoft: '#e8eefc',
  };

  let draggedValue: number | null = null;
  const apply = twoTangentsCircle.setup(mockBoard, colors, (v) => {
    draggedValue = v;
  });

  const rightAngleMarks = calls.filter((c) => c.type === 'nonreflexangle');
  assert.equal(rightAngleMarks.length, 2);

  for (const mark of rightAngleMarks) {
    assert.equal(mark.parents.length, 3);
    assert.equal(mark.attrs.type, 'square');
    assert.equal(mark.attrs.orthoType, 'square');
    assert.equal(mark.attrs.withLabel, false);
    assert.equal(mark.attrs.fillOpacity, 0);
    assert.equal(mark.attrs.highlight, false);
  }

  // Contact points are A and B (the middle vertex of each angle)
  const middleNames = rightAngleMarks.map((m) => (m.parents[1] as { name?: string }).name);
  assert.deepEqual(middleNames, ['A', 'B']);

  // Verify tangent point coordinate closures evaluate cleanly across the full domain
  const pointCalls = calls.filter((c) => c.type === 'point' && (c.attrs.name === 'A' || c.attrs.name === 'B'));
  assert.equal(pointCalls.length, 2);
  for (const d of [twoTangentsCircle.min, twoTangentsCircle.initial, twoTangentsCircle.max]) {
    apply(d);
    assert.ok(updateCount > 0);
    for (const pt of pointCalls) {
      const [fx, fy] = pt.parents as [() => number, () => number];
      const x = fx();
      const y = fy();
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
      // Tangency point lies on circle of radius 2
      assert.ok(Math.abs(Math.hypot(x, y) - 2) < 1e-9);
      // Vector OA is perpendicular to vector AP: (x)(d - x) + (y)(0 - y) == 0
      assert.ok(Math.abs(x * (d - x) - y * y) < 1e-9);
    }
  }

  // Verify drag clamping
  assert.equal(dragHandlers.length, 1);
  const triggerDrag = dragHandlers[0];
  gliderX = twoTangentsCircle.max + 5;
  triggerDrag();
  assert.equal(draggedValue, twoTangentsCircle.max);

  gliderX = twoTangentsCircle.min - 5;
  triggerDrag();
  assert.equal(draggedValue, twoTangentsCircle.min);

  // Verify describe output format
  const desc = twoTangentsCircle.describe(4);
  assert.ok(desc.includes('PA = PB'));
  assert.ok(desc.includes('90°'));
});
