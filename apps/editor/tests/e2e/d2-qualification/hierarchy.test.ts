/**
 * D2 hierarchy construction: matched coarse dimension, verified connectivity, the
 * semantic divider, the room container and multi-level termination.
 */
import { describe, expect, it } from 'vitest';
import { ARMS, buildHierarchy } from '$lib/render/diffuse/hierarchy';
import { graphOf } from './model';

/** 24 patches in two strongly coupled rooms, weakly coupled to each other. */
function twoRooms() {
  const n = 24;
  const areas = Array.from({ length: n }, () => 1);
  const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const same = Math.floor(i / 12) === Math.floor(j / 12);
      const s = same ? 0.2 : 0.002;
      S[i]![j] = s;
      S[j]![i] = s;
    }
  return graphOf({
    areas,
    S,
    centroids: Array.from({ length: n }, (_, i) => [i % 12, Math.floor(i / 12), 0] as [number, number, number]),
    roles: Array.from({ length: n }, (_, i) => `room-floor:r${1 + Math.floor(i / 12)}`),
    containers: Array.from({ length: n }, (_, i) => `room:r${1 + Math.floor(i / 12)}`),
    paths: Array.from({ length: n }, (_, i) => `room${Math.floor(i / 12)}`),
  });
}

/** 1000 verified patches in a chain: multiple levels must reduce to the target. */
function chain(n: number) {
  const areas = Array.from({ length: n }, () => 1);
  const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i + 1 < n; i++) {
    S[i]![i + 1] = 0.5;
    S[i + 1]![i] = 0.5;
  }
  return graphOf({
    areas,
    S,
    centroids: Array.from({ length: n }, (_, i) => [i, 0, 0] as [number, number, number]),
  });
}

describe('D2 hierarchy', () => {
  it('matches the coarse dimension across all four arms', () => {
    const graph = twoRooms();
    const dimensions = ARMS.map((arm) => buildHierarchy(graph, arm, 6));
    for (const hierarchy of dimensions) {
      expect(hierarchy.usable).toBe(true);
      expect(hierarchy.counts.coarse).toBe(6);
      expect(hierarchy.counts.levels).toBeGreaterThanOrEqual(1);
    }
  });

  it('keeps every aggregate connected through verified links', () => {
    const graph = twoRooms();
    for (const arm of ARMS) {
      const hierarchy = buildHierarchy(graph, arm, 6);
      const pool = hierarchy.bottom.finePool;
      const groups = new Map<number, number[]>();
      for (let i = 0; i < graph.n; i++) groups.set(pool[i]!, [...(groups.get(pool[i]!) ?? []), i]);
      for (const members of groups.values()) {
        const inside = new Set(members);
        const seen = new Set([members[0]!]);
        const stack = [members[0]!];
        while (stack.length) {
          const i = stack.pop()!;
          for (let e = graph.ptr[i]!; e < graph.ptr[i + 1]!; e++) {
            const j = graph.col[e]!;
            if (!inside.has(j) || seen.has(j)) continue;
            seen.add(j);
            stack.push(j);
          }
        }
        expect(seen.size).toBe(members.length);
      }
    }
  });

  it('never puts two opposite sides in one aggregate', () => {
    const areas = [1, 1, 1, 1];
    const S = [
      [0, 0, 0.4, 0.4],
      [0, 0, 0.4, 0.4],
      [0.4, 0.4, 0, 0],
      [0.4, 0.4, 0, 0],
    ];
    const graph = graphOf({
      areas,
      S,
      normals: [
        [0, 1, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, -1, 0],
      ],
      roles: Array.from({ length: 4 }, () => 'wall-side:w1:left'),
      containers: Array.from({ length: 4 }, () => 'wall:w1'),
    });
    for (const arm of ARMS) {
      const hierarchy = buildHierarchy(graph, arm, 2);
      const pool = hierarchy.bottom.finePool;
      for (const i of [0, 1]) {
        expect(pool[i]).not.toBe(pool[2]);
        expect(pool[i]).not.toBe(pool[3]);
      }
    }
  });

  it('does not let one semantic label join across a divider', () => {
    const areas = [1, 1, 1, 1];
    const S = [
      [0, 0.6, 0, 0],
      [0.6, 0, 0, 0],
      [0, 0, 0, 0.6],
      [0, 0, 0.6, 0],
    ];
    const graph = graphOf({
      areas,
      S,
      roles: Array.from({ length: 4 }, () => 'wall-side:divider:left'),
      containers: Array.from({ length: 4 }, () => 'wall:divider'),
    });
    const hierarchy = buildHierarchy(graph, 'constructive', 2);
    const pool = hierarchy.bottom.finePool;
    expect(pool[0]).toBe(pool[1]);
    expect(pool[2]).toBe(pool[3]);
    expect(pool[0]).not.toBe(pool[2]);
  });

  it('groups a whole room container when its role table names one', () => {
    const areas = [1, 1, 1, 1];
    const S = [
      [0, 0.5, 0.05, 0.05],
      [0.5, 0, 0.05, 0.05],
      [0.05, 0.05, 0, 0.5],
      [0.05, 0.05, 0.5, 0],
    ];
    const graph = graphOf({
      areas,
      S,
      normals: [
        [0, 1, 0],
        [0, 0, 1],
        [0, 1, 0],
        [0, 0, 1],
      ],
      roles: ['room-floor:r1', 'wall-side:w1:left', 'room-floor:r2', 'wall-side:w2:left'],
      containers: ['room:r1', 'room:r1', 'room:r2', 'room:r2'],
    });
    const hierarchy = buildHierarchy(graph, 'room', 2);
    const pool = hierarchy.bottom.finePool;
    expect(pool[0]).toBe(pool[1]);
    expect(pool[2]).toBe(pool[3]);
    expect(pool[0]).not.toBe(pool[2]);
  });

  it('is deterministic for the same graph and arm', () => {
    const graph = twoRooms();
    for (const arm of ARMS) {
      const a = buildHierarchy(graph, arm, 6).bottom.finePool;
      const b = buildHierarchy(graph, arm, 6).bottom.finePool;
      expect(Array.from(a)).toEqual(Array.from(b));
    }
  });

  it('builds several levels and stops at the bound on a long chain', () => {
    const hierarchy = buildHierarchy(chain(1000), 'graph', 16);
    expect(hierarchy.counts.levels).toBeGreaterThanOrEqual(2);
    expect(hierarchy.counts.coarse).toBeLessThanOrEqual(16);
    expect(hierarchy.counts.coarse).toBeGreaterThanOrEqual(2);
    expect(hierarchy.counts.fine).toBe(1000);
  });
});
