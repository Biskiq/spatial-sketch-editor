/**
 * SL3c scalability census: dense architecture, beyond the separated 48-Wall
 * fixture. This asserts deterministic work counts, not wall-clock thresholds:
 * the guard is that feature-edge suppression is scoped to its own source, so
 * the candidate × suppressed product is never paid globally.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import {
	evaluateLayoutSection,
	type SectionParameters,
} from '@portfolio/layout-core/world';
import type { WorkObserver } from '../src/kernel/work-observer';

const SIZE = 9;
const GEN = { generationId: 'gen-dense-section' };

function denseDocument(): LayoutDocumentWallFirst {
	const base = createEmptyWallFirstLayoutDocument();
	const junctions: LayoutDocumentWallFirst['junctions'] = [];
	const walls: LayoutDocumentWallFirst['walls'] = [];
	const openings: LayoutDocumentWallFirst['openings'] = [];
	const regions: LayoutDocumentWallFirst['regions'] = [];
	for (let row = 0; row < SIZE; row += 1) {
		for (let column = 0; column < SIZE; column += 1) {
			junctions.push({ id: `j-${row}-${column}`, point: [column * 4, row * 4] as LayoutVec2 });
		}
	}
	for (let row = 0; row < SIZE; row += 1) {
		for (let column = 0; column + 1 < SIZE; column += 1) {
			const id = `wh-${row}-${column}`;
			walls.push({
				id,
				levelId: 'floor',
				startJunctionId: `j-${row}-${column}`,
				endJunctionId: `j-${row}-${column + 1}`,
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' as const },
				centerline: { kind: 'line' as const },
			});
			if ((row + column) % 2 === 0) {
				openings.push({
					id: `door-${id}`,
					wallId: id,
					kind: 'door' as const,
					offset: 1,
					width: 0.9,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular' as const,
				});
			}
		}
	}
	for (let row = 0; row + 1 < SIZE; row += 1) {
		for (let column = 0; column < SIZE; column += 1) {
			const id = `wv-${row}-${column}`;
			walls.push({
				id,
				levelId: 'floor',
				startJunctionId: `j-${row}-${column}`,
				endJunctionId: `j-${row + 1}-${column}`,
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' as const },
				centerline: { kind: 'line' as const },
			});
			if ((row + column) % 3 === 0) {
				openings.push({
					id: `win-${id}`,
					wallId: id,
					kind: 'window' as const,
					offset: 1.2,
					width: 1.5,
					height: 1.2,
					sillHeight: 0.9,
					profile: 'rectangular' as const,
				});
			}
		}
	}
	for (let row = 0; row + 1 < SIZE; row += 1) {
		for (let column = 0; column + 1 < SIZE; column += 1) {
			if ((row + column) % 3 !== 0) continue;
			regions.push({
				id: `region-${row}-${column}`,
				levelId: 'floor',
				role: 'floor' as const,
				footprint: {
					kind: 'polygon' as const,
					points: [
						[column * 4 + 1, row * 4 + 1],
						[column * 4 + 3, row * 4 + 1],
						[column * 4 + 3, row * 4 + 3],
						[column * 4 + 1, row * 4 + 3],
					] as LayoutVec2[],
				},
				elevation: 0.2,
				thickness: 0.15,
				form: { kind: 'flat' as const },
				intendedGaps: [],
			});
		}
	}
	return {
		...base,
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		junctions,
		walls,
		openings,
		regions,
	};
}

function parameters(halfLength: number): SectionParameters {
	return {
		origin: [16, 0],
		along: [0, 1],
		normal: [1, 0],
		halfLength,
		depthMeters: 40,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
	};
}

function census() {
	const counts: Record<string, number> = {};
	const observer: WorkObserver = {
		span() {},
		count(name, amount) {
			counts[name] = (counts[name] ?? 0) + amount;
		},
	};
	return { counts, observer };
}

describe('SL3c dense Section census', () => {
	it('pays suppression within each source on a full-width cut', () => {
		const compiled = compileWallFirstLayoutGeometry(denseDocument()).geometry;
		expect(compiled.walls).toHaveLength(144);
		const full = census();
		const result = evaluateLayoutSection(compiled, parameters(42), GEN, full.observer);
		expect(result.kind).toBe('evaluated');
		expect(compiled.walls).toHaveLength(144);
		expect(full.counts['section:source']).toBe(225);
		expect(full.counts['section:source-candidate']).toBe(118);
		expect(full.counts['section:wall']).toBe(76);
		expect(full.counts['section:face']).toBe(5767);
		expect(full.counts['section:feature-candidate']).toBe(19615);
		// 6025 shared world edges before view-parallel segments were skipped: an
		// edge that projects to a point can never be a feature edge, so it can
		// never need suppressing.
		expect(full.counts['section:suppression-segment']).toBe(5099);
		// The old global scan paid feature-candidate × suppression-segment. The
		// per-source index pays under 2% of it; this bound fails if it regresses.
		expect(full.counts['section:suppression-compare']).toBeLessThanOrEqual(
			Math.ceil(
				(full.counts['section:feature-candidate']! *
					full.counts['section:suppression-segment']!) /
					50,
			),
		);
		// Source order is not allowed to change the result or the census.
		const reversed = census();
		const again = evaluateLayoutSection(
			{ ...compiled, walls: [...compiled.walls].reverse() },
			parameters(42),
			GEN,
			reversed.observer,
		);
		expect(again.kind).toBe('evaluated');
		if (result.kind !== 'evaluated' || again.kind !== 'evaluated') return;
		expect(again.section).toEqual(result.section);
		expect(reversed.counts).toEqual(full.counts);
	});

	it('rejects nearly every source before it reaches geometry on a narrow cut', () => {
		const compiled = compileWallFirstLayoutGeometry(denseDocument()).geometry;
		const narrow = census();
		const result = evaluateLayoutSection(compiled, parameters(1), GEN, narrow.observer);
		expect(result.kind).toBe('evaluated');
		expect(narrow.counts['section:source']).toBe(225);
		expect(narrow.counts['section:source-candidate']).toBe(13);
		expect(narrow.counts['section:wall']).toBe(9);
		expect(narrow.counts['section:face']).toBe(648);
		if (result.kind === 'evaluated') {
			expect(result.section.fragments.length).toBe(73);
		}
	});
});
