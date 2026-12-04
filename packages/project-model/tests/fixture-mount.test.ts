/**
 * T2 P8 — the shared Scene fixture-mount predicate.
 *
 * The witness is command evidence: it carries the host facets, the measured
 * body and the exact revisions. These tests pin the predicate's refusals and
 * the wall duplicate's +0.5 m re-run; they never write a project.
 */
import { describe, expect, it } from 'vitest';
import {
	qualifySceneFixtureMount,
	shiftWallFixtureMount,
	type SceneFixtureMountWitness,
} from '../src/scene-planning/fixture-mount';
import type {
	MountBody,
	MountFacet,
	MountFrame,
	MountFootprint,
} from '@portfolio/layout-core/geometry';

const LID = 2.4;

const REVISIONS = {
	sourceContentId: 'content-1',
	revisionId: 'revision-1',
	layoutGenerationId: 's1',
	supportGenerationId: 'scene-support@content-1',
};

function rectangle(half: number): MountFootprint['outline'] {
	return [
		[-half, -half],
		[half, -half],
		[half, half],
		[-half, half],
	];
}

function overheadFrame(): MountFrame {
	return {
		basis: 'overhead',
		surface: 'room-lid:room-1',
		origin: [0, LID, 0],
		normal: [0, -1, 0],
		tangent: [1, 0, 0],
		up: [0, 0, 1],
	};
}

function lid(): MountFacet {
	return {
		surface: 'room-lid:room-1',
		owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
		polygon: [
			[-0.6, LID, -0.6],
			[0.6, LID, -0.6],
			[0.6, LID, 0.6],
			[-0.6, LID, 0.6],
		],
		normal: [0, -1, 0],
	};
}

function floor(): MountFacet {
	return {
		surface: 'room-floor:room-1',
		owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
		polygon: [
			[-2, 0, -2],
			[2, 0, -2],
			[2, 0, 2],
			[-2, 0, 2],
		],
		normal: [0, 1, 0],
	};
}

function ceilingWitness(overrides: Partial<SceneFixtureMountWitness> = {}): SceneFixtureMountWitness {
	return {
		fixtureId: 'fixture-hanging-industrial',
		basis: 'overhead',
		surface: 'room-lid:room-1',
		frame: overheadFrame(),
		footprint: { outline: rectangle(0.26) },
		body: { footprint: rectangle(0.26), minY: LID - 1.2, maxY: LID },
		facets: [lid()],
		levels: [floor(), lid()],
		contactMinY: -1.2,
		support: {
			kind: 'overhead',
			orderKey: 'room-lid:room-1',
			generationId: REVISIONS.supportGenerationId,
			elevation: LID,
		},
		revisions: REVISIONS,
		...overrides,
	};
}

describe('qualifySceneFixtureMount', () => {
	it('certifies a ceiling fixture hanging from the nearest lid', () => {
		const qualified = qualifySceneFixtureMount(ceilingWitness());
		expect(qualified.kind).toBe('certified');
		if (qualified.kind !== 'certified') return;
		expect(qualified.surface).toBe('room-lid:room-1');
		expect(qualified.witnessCount).toBe(1);
	});

	it('refuses a witness prepared for another revision before touching geometry', () => {
		const qualified = qualifySceneFixtureMount(ceilingWitness(), {
			sourceContentId: 'content-2',
			revisionId: 'revision-1',
		});
		expect(qualified.kind).toBe('refused');
		if (qualified.kind === 'refused') expect(qualified.code).toBe('stale-revisions');
	});

	it('refuses a witness whose host no longer covers the footprint', () => {
		const qualified = qualifySceneFixtureMount(
			ceilingWitness({ facets: [{ ...lid(), polygon: [] }] }),
		);
		expect(qualified.kind).toBe('refused');
		if (qualified.kind === 'refused') expect(qualified.code).toBe('host-does-not-cover');
	});

	it('refuses a body that crosses the floor', () => {
		const qualified = qualifySceneFixtureMount(
			ceilingWitness({
				body: { footprint: rectangle(0.26), minY: -0.05, maxY: LID },
			}),
		);
		expect(qualified.kind).toBe('refused');
		if (qualified.kind === 'refused') expect(qualified.code).toBe('body-does-not-clear');
	});

	it('refuses an unidentified revision', () => {
		const qualified = qualifySceneFixtureMount(
			ceilingWitness({ revisions: { ...REVISIONS, revisionId: '' } }),
		);
		expect(qualified.kind).toBe('refused');
		if (qualified.kind === 'refused') expect(qualified.code).toBe('invalid-witness');
	});
});

describe('shiftWallFixtureMount', () => {
	const wall: MountFrame = {
		basis: 'wall',
		surface: 'wall-side:left:wall-1',
		origin: [0.5, 1, 0.1],
		normal: [0, 0, 1],
		tangent: [1, 0, 0],
		up: [0, 1, 0],
	};
	const body: MountBody = {
		footprint: [
			[0.25, 0.25],
			[0.75, 0.25],
			[0.75, 1.75],
			[0.25, 1.75],
		],
		minY: 0.5,
		maxY: 1.5,
	};
	const wallWitness: SceneFixtureMountWitness = {
		fixtureId: 'fixture-wall-sconce',
		basis: 'wall',
		surface: 'wall-side:left:wall-1',
		frame: wall,
		footprint: {
			outline: [
				[-0.25, -0.25],
				[0.25, -0.25],
				[0.25, 0.25],
				[-0.25, 0.25],
			],
		},
		body,
		facets: [
			{
				surface: 'wall-side:left:wall-1',
				owner: { kind: 'room', id: 'room-1', floorId: 'floor-1' },
				polygon: [
					[-10, 0, 0.1],
					[10, 0, 0.1],
					[10, 3, 0.1],
					[-10, 3, 0.1],
				],
				normal: [0, 0, 1],
			},
		],
		levels: [floor()],
		contactMinY: 0.5,
		support: null,
		revisions: REVISIONS,
	};

	it('shifts +0.5 m along the signed wall tangent', () => {
		const shifted = shiftWallFixtureMount(wallWitness, 0.5);
		expect(shifted.kind).toBe('shifted');
		if (shifted.kind !== 'shifted') return;
		expect(shifted.witness.frame.origin[0]).toBeCloseTo(1, 9);
		expect(shifted.witness.body.footprint[0]![0]).toBeCloseTo(0.75, 9);
		expect(qualified(shifted.witness)).toBe(true);
	});

	it('refuses a duplicate with no distance', () => {
		const shifted = shiftWallFixtureMount(wallWitness, 0);
		expect(shifted.kind).toBe('refused');
		if (shifted.kind === 'refused') expect(shifted.code).toBe('invalid-distance');
	});

	it('refuses a duplicate whose footprint loses its host', () => {
		const narrow = {
			...wallWitness,
			facets: wallWitness.facets.map((facet) => ({
				...facet,
				polygon: [
					[0, 0, 0.1],
					[0.6, 0, 0.1],
					[0.6, 3, 0.1],
					[0, 3, 0.1],
				] as const,
			})),
		};
		const shifted = shiftWallFixtureMount(narrow, 0.5);
		expect(shifted.kind).toBe('shifted');
		if (shifted.kind !== 'shifted') return;
		expect(qualified(shifted.witness)).toBe(false);
	});

	it('never reads a Wall contact as a floor exemption', () => {
		// The sconce's contact is a vertical face on the wall; it can never
		// excuse its body crossing the floor underneath it.
		const shifted = shiftWallFixtureMount(
			{ ...wallWitness, body: { ...body, minY: -0.02 } },
			0.5,
		);
		expect(shifted.kind).toBe('shifted');
		if (shifted.kind !== 'shifted') return;
		const verdict = qualifySceneFixtureMount(shifted.witness);
		expect(verdict.kind).toBe('refused');
		if (verdict.kind === 'refused') expect(verdict.code).toBe('body-does-not-clear');
	});

	it('refuses a non-wall mount', () => {
		const shifted = shiftWallFixtureMount(ceilingWitness(), 0.5);
		expect(shifted.kind).toBe('refused');
		if (shifted.kind === 'refused') expect(shifted.code).toBe('missing-host');
	});

	function qualified(witness: SceneFixtureMountWitness): boolean {
		return qualifySceneFixtureMount(witness).kind === 'certified';
	}
});
