/**
 * SL3 — the occluder BVH must not change classification.
 *
 * `classifySectionEdges` answers "which occluders can hide this edge" through a
 * 2.5D BVH once there are 24 or more occluders. The claim is exact output
 * parity with the pre-index `wMin`-sorted scan, frozen in
 * `__fixtures__/section-classify-898bbf464.ts`: same piece count, same emission
 * order, `Object.is` on every coordinate and depth. The cases target what a
 * traversal-order change could break — random convex occluders, tessellated
 * tiles whose shared seams sit on the 1e-9 span-merge tolerance, identical
 * boxes and depths (no split axis), and one covering occluder that ends the
 * traversal early.
 */
import { describe, expect, it } from 'vitest';
import { createSectionFrame } from '../src/plan/section/frame';
import { classifySectionEdges } from '../src/plan/section/visibility';
import { classifySectionEdgesAt898bbf464 as classifyOld } from './__fixtures__/section-classify-898bbf464';
import type { SectionEdge, SectionOccluder, SectionVec2 } from '../src/plan/section/types';
import type { SectionEdgePiece } from '../src/plan/section/visibility-occlusion';

const params = {
	origin: [0, 0] as [number, number],
	along: [1, 0] as [number, number],
	normal: [0, 1] as [number, number],
	halfLength: 50,
	depthMeters: 12,
	datumMeters: 0,
	sourceKindFilter: null,
	reveal: [],
};
const frame = createSectionFrame(params);

function rng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

function boxOf(polygon: readonly SectionVec2[]) {
	let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
	for (const [u, v] of polygon) {
		minU = Math.min(minU, u); maxU = Math.max(maxU, u);
		minV = Math.min(minV, v); maxV = Math.max(maxV, v);
	}
	return { minU, maxU, minV, maxV };
}

function occluder(
	polygon: SectionVec2[],
	depth: { du: number; dv: number; c: number },
	openSides: number,
	interior: (readonly [SectionVec2, SectionVec2])[] = [],
	sourceId = 's',
): SectionOccluder {
	const box = boxOf(polygon);
	let wMin = Infinity;
	for (const u of [box.minU, box.maxU]) for (const v of [box.minV, box.maxV]) {
		wMin = Math.min(wMin, depth.du * u + depth.dv * v + depth.c);
	}
	return { sourceId, polygon, depth, meanDepth: wMin, wMin, openSides, box, interior };
}

function edge(a: [number, number, number], b: [number, number, number], id: string): SectionEdge {
	return { sourceId: id, sourceKind: 'wall', role: 'body', subRef: null, seam: id, a, b } as SectionEdge;
}

/** World point at section (u, v) and depth w. */
const at = (u: number, v: number, w: number) => frame.pointAt(u, w, v) as [number, number, number];

function sortByWMin(list: SectionOccluder[]): SectionOccluder[] {
	return list.sort((l, r) => l.wMin - r.wMin);
}

function mismatch(a: SectionEdgePiece[], b: SectionEdgePiece[]): string | null {
	if (a.length !== b.length) return `length ${a.length} vs ${b.length}`;
	for (let i = 0; i < a.length; i += 1) {
		const x = a[i]!, y = b[i]!;
		const fields: [number, number][] = [
			[x.start[0], y.start[0]], [x.start[1], y.start[1]],
			[x.end[0], y.end[0]], [x.end[1], y.end[1]],
			[x.wStart, y.wStart], [x.wEnd, y.wEnd], [x.near, y.near], [x.far, y.far],
		];
		if (x.edge !== y.edge) return `edge identity at ${i}`;
		for (const [p, q] of fields) if (!Object.is(p, q)) return `piece ${i}: ${p} vs ${q}`;
	}
	return null;
}

function compare(edges: SectionEdge[], occluders: SectionOccluder[]) {
	const fresh = classifySectionEdges(edges, occluders, frame);
	const old = classifyOld(edges, occluders, frame);
	return {
		projected: mismatch(fresh.projected, old.projected),
		hidden: mismatch(fresh.hidden, old.hidden),
		counts: [fresh.projected.length, fresh.hidden.length],
	};
}

describe('SL3 occluder index — exact parity with the pre-index classifier', () => {
	it('random convex occluders, random edges, 40 seeds', () => {
		let hiddenTotal = 0;
		for (let seed = 1; seed <= 40; seed += 1) {
			const r = rng(seed);
			const occluders: SectionOccluder[] = [];
			const n = 24 + Math.floor(r() * 300);
			for (let i = 0; i < n; i += 1) {
				const cu = -40 + r() * 80, cv = r() * 8, s = 0.2 + r() * (r() < 0.1 ? 30 : 3);
				const k = 3 + Math.floor(r() * 3);
				const polygon: SectionVec2[] = [];
				for (let j = 0; j < k; j += 1) {
					const a = (2 * Math.PI * j) / k + r() * 0.3;
					polygon.push([cu + s * Math.cos(a), cv + s * Math.sin(a)]);
				}
				const depth = { du: (r() - 0.5) * 0.4, dv: (r() - 0.5) * 0.4, c: r() * 12 };
				const open = r() < 0.5 ? 15 : Math.floor(r() * 16);
				const interior = r() < 0.2 ? [[polygon[0]!, polygon[1]!] as const] : [];
				occluders.push(occluder(polygon, depth, open, interior, `o${i % 7}`));
			}
			sortByWMin(occluders);
			const edges: SectionEdge[] = [];
			for (let i = 0; i < 400; i += 1) {
				const u = -45 + r() * 90, v = r() * 9, w = r() * 13;
				const du = (r() - 0.5) * (r() < 0.2 ? 60 : 6), dv = (r() - 0.5) * 4, dw = (r() - 0.5) * 4;
				edges.push(edge(at(u, v, w), at(u + du, v + dv, w + dw), `e${i}`));
			}
			const result = compare(edges, occluders);
			expect({ seed, ...result, counts: undefined }).toEqual({ seed, projected: null, hidden: null, counts: undefined });
			hiddenTotal += result.counts[1]!;
		}
		expect(hiddenTotal).toBeGreaterThan(500);
	});

	it('tessellated tiles sharing seams (1e-9 merge boundaries), edges along and across seams', () => {
		for (let seed = 1; seed <= 20; seed += 1) {
			const r = rng(1000 + seed);
			const occluders: SectionOccluder[] = [];
			const tile = 0.5 + r();
			for (let i = 0; i < 12; i += 1) for (let j = 0; j < 6; j += 1) {
				const u0 = -6 + i * tile, v0 = j * tile;
				// Triangulated tiles: two triangles per square, same plane.
				const depth = { du: 0, dv: 0, c: 1 + (seed % 3) * 1e-7 };
				const a: SectionVec2 = [u0, v0], b: SectionVec2 = [u0 + tile, v0];
				const c: SectionVec2 = [u0 + tile, v0 + tile], d: SectionVec2 = [u0, v0 + tile];
				occluders.push(occluder([a, b, c], depth, 0, [[a, c]]));
				occluders.push(occluder([a, c, d], depth, 0, [[a, c]]));
			}
			sortByWMin(occluders);
			const edges: SectionEdge[] = [];
			for (let i = 0; i < 300; i += 1) {
				const k = Math.floor(r() * 12), l = Math.floor(r() * 6);
				const u = -6 + k * tile + (r() < 0.5 ? 0 : r() * tile);
				const v = l * tile + (r() < 0.5 ? 0 : r() * tile);
				const w = 1 + (r() - 0.5) * 2e-6 + (r() < 0.5 ? 3 : 0);
				const horizontal = r() < 0.5;
				const len = r() * 8;
				edges.push(edge(at(u, v, w), at(horizontal ? u + len : u, horizontal ? v : v + len, w + (r() - 0.5) * 1e-6), `t${i}`));
			}
			const result = compare(edges, occluders);
			expect({ seed, p: result.projected, h: result.hidden }).toEqual({ seed, p: null, h: null });
		}
	});

	it('degenerate BVH inputs: identical boxes and depths, one covering front occluder, mixed huge/tiny', () => {
		const r = rng(77);
		const same: SectionOccluder[] = [];
		for (let i = 0; i < 64; i += 1) {
			same.push(occluder([[0, 0], [4, 0], [4, 3], [0, 3]], { du: 0, dv: 0, c: 2 }, 15, [], `same${i}`));
		}
		const cover = occluder([[-60, -1], [60, -1], [60, 20], [-60, 20]], { du: 0, dv: 0, c: 0.01 }, 15);
		const mixed: SectionOccluder[] = [cover];
		for (let i = 0; i < 200; i += 1) {
			const u = -40 + r() * 80, v = r() * 8;
			mixed.push(occluder([[u, v], [u + 0.01, v], [u, v + 0.01]], { du: 0, dv: 0, c: r() * 5 }, 15));
		}
		const edges: SectionEdge[] = [];
		for (let i = 0; i < 300; i += 1) {
			const u = -45 + r() * 90, v = r() * 9, w = r() * 6;
			edges.push(edge(at(u, v, w), at(u + (r() - 0.5) * 10, v + (r() - 0.5) * 3, w + (r() - 0.5)), `d${i}`));
		}
		for (const set of [same, sortByWMin(mixed), sortByWMin([...same, ...mixed])]) {
			const result = compare(edges, set);
			expect([result.projected, result.hidden]).toEqual([null, null]);
		}
	});
});
