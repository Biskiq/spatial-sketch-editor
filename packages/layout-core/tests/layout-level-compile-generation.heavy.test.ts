/**
 * ML2 review — generation identity, normalization and store ownership.
 *
 * These are the regressions the review asked for beyond the merge contract:
 *
 * - the generation is a fixed-size digest; per-record digests are memoized, so a
 *   one-Wall edit on a single-Level document rebuilds only the changed records
 *   and stays bounded; a warm multi-Level compile rebuilds only the edited
 *   Level's generation;
 * - whole-Level reuse survives the normalization admission performs, so it fires
 *   on a structurally equal clone, on a ledger-only change and on an add/delete;
 * - the document session matches a cold compile across a multi-step edit list;
 * - a frozen multi-Level session-less read re-serves its recorded compile;
 * - a plan step cannot lend the project's Level store to a foreign document.
 */
import { describe, expect, it } from 'vitest';

import {
	compileLayoutDocument,
	compileLayoutDocumentFreshly,
	compileWallFirstLayoutGeometry,
	createLayoutDocumentCompileSession,
	withLayoutDocumentCompileSession,
} from '@portfolio/layout-core/geometry';
import { projectLevel } from '@portfolio/layout-core/level';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import {
	createEmptyWallFirstLayoutDocument,
	type LayoutDocument,
	type LayoutDocumentWallFirst,
	type LayoutLevel,
	type LayoutWall,
} from '@portfolio/layout-core/wall';

const WALL_HEIGHT = 3;
const WALL_THICKNESS = 0.2;
const SQUARE_SIDE = 4;
const SQUARE_SPACING = 6;

type LevelSpec = { readonly id: string; readonly name: string; readonly elevation: number };
type RoomRecord = LayoutDocumentWallFirst['rooms'][number];

const FOUR_LEVELS: readonly LevelSpec[] = [
	{ id: 'level-0', name: 'Ground', elevation: 0 },
	{ id: 'level-1', name: 'Gallery', elevation: 3 },
	{ id: 'level-2', name: 'Mezzanine', elevation: 6 },
	{ id: 'level-3', name: 'Upper', elevation: 9 },
];

function enclosure(levelId: string, prefix: string, x: number, z: number) {
	const points: Array<[number, number]> = [
		[x, z],
		[x + SQUARE_SIDE, z],
		[x + SQUARE_SIDE, z + SQUARE_SIDE],
		[x, z + SQUARE_SIDE],
	];
	const junctions = points.map((point, index) => ({ id: `${prefix}-j${index}`, point }));
	const walls: LayoutWall[] = points.map((_, index) => ({
		id: `${prefix}-w${index}`,
		levelId,
		startJunctionId: `${prefix}-j${index}`,
		endJunctionId: `${prefix}-j${(index + 1) % points.length}`,
		thickness: WALL_THICKNESS,
		height: WALL_HEIGHT,
		top: { kind: 'level' },
		centerline: { kind: 'line' },
	}));
	return {
		junctions,
		walls,
		room: {
			id: `${prefix}-room`,
			name: `${prefix} room`,
			boundary: walls.map((wall) => ({ wallId: wall.id, direction: 'forward' as const })),
			virtualEdges: [],
			overhead: 'closed' as const,
		},
	};
}

function storeys(specs: readonly LevelSpec[], count: number): LayoutDocument {
	const base = createEmptyWallFirstLayoutDocument();
	const levels: LayoutLevel[] = specs.map((spec) => ({ ...spec }));
	const junctions: LayoutDocumentWallFirst['junctions'] = [];
	const walls: LayoutWall[] = [];
	const rooms: RoomRecord[] = [];
	for (const spec of specs) {
		for (let index = 0; index < count; index += 1) {
			const built = enclosure(
				spec.id,
				`${spec.id}-s${index}`,
				(index % 5) * SQUARE_SPACING,
				Math.floor(index / 5) * SQUARE_SPACING,
			);
			junctions.push(...built.junctions);
			walls.push(...built.walls);
			rooms.push(built.room);
		}
	}
	return { ...base, levels, junctions, walls, rooms } as LayoutDocument;
}

function twoLevels(): LayoutDocument {
	return storeys(
		[
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'upper', name: 'Upper', elevation: 3 },
		],
		1,
	);
}

function withWall(
	document: LayoutDocument,
	wallId: string,
	change: (wall: LayoutWall) => LayoutWall,
): LayoutDocument {
	return { ...document, walls: document.walls.map((wall) => (wall.id === wallId ? change(wall) : wall)) };
}

function withLevel(
	document: LayoutDocument,
	levelId: string,
	change: (level: LayoutLevel) => LayoutLevel,
): LayoutDocument {
	return {
		...document,
		levels: document.levels.map((level) => (level.id === levelId ? change(level) : level)),
	};
}

function cloneDocument(document: LayoutDocument): LayoutDocument {
	return JSON.parse(JSON.stringify(document)) as LayoutDocument;
}

function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
	}
	return value;
}

/** Run work under the production observer and return the named counts it saw. */
function observe<T>(work: () => T): { readonly result: T; readonly counts: Map<string, number> } {
	const counts = new Map<string, number>();
	const previous = setWorkObserver({
		span: () => {},
		count: (name, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
	});
	try {
		return { result: work(), counts };
	} finally {
		setWorkObserver(previous);
	}
}

const GENERATION = /^lg1-[0-9a-f]{32}$/;

describe('ML2 review · generation size and locality', () => {
	it('keeps one fixed-size generation per Level and rebuilds only the edited Level', () => {
		const document = storeys(FOUR_LEVELS, 5);
		const session = createLayoutDocumentCompileSession();
		const cold = observe(() => session.compile(document));
		expect(cold.result.generationId).toMatch(GENERATION);
		for (const level of cold.result.levels) expect(level.generation).toMatch(GENERATION);

		const edited = withWall(document, 'level-1-s0-w0', (wall) => ({
			...wall,
			thickness: WALL_THICKNESS * 1.25,
		}));
		const warm = observe(() => session.compile(edited));
		expect(warm.result.stats.levelsReused).toBe(3);
		expect(warm.result.generationId).toMatch(GENERATION);
		for (const level of warm.result.levels) expect(level.generation).toMatch(GENERATION);

		// One Level's digest plus the document digest, not four Levels plus one.
		expect(cold.counts.get('generation:built')).toBe(5);
		expect(warm.counts.get('generation:built')).toBe(2);
		const coldChars = cold.counts.get('generation:chars') ?? 0;
		const warmChars = warm.counts.get('generation:chars') ?? 0;
		expect(coldChars).toBeGreaterThan(0);
		expect(warmChars).toBeGreaterThan(0);
		expect(warmChars).toBeLessThan(coldChars * 0.4);

		// The removed anti-pattern re-escaped the document; a one-Wall edit must
		// not resurrect it.
		expect(warm.counts.get('cache-key:json-chars') ?? 0).toBeLessThan(500_000);
	});

	it('bounds a one-Wall edit on a single-Level document', () => {
		const document = storeys([{ id: 'ground', name: 'Ground', elevation: 0 }], 105);
		const session = createLayoutDocumentCompileSession();
		const cold = session.compile(document);
		expect(cold.geometry.walls).toHaveLength(420);

		const edited = withWall(document, 'ground-s0-w0', (wall) => ({
			...wall,
			thickness: WALL_THICKNESS * 1.25,
		}));
		const warm = observe(() => session.compile(edited));
		expect(warm.result.stats.levelsReused).toBe(0);
		// Before per-record caching this rebuilt the 1.57 M-character digest at
		// 420 Walls. A one-Wall edit now rereads only the changed records, then
		// frames one short digest per record: ~98 k characters here, well below
		// the old whole-document cost.
		const chars = warm.counts.get('generation:chars') ?? 0;
		expect(chars).toBeGreaterThan(0);
		expect(chars).toBeLessThan(120_000);
	});
});

describe('ML2 review · whole-Level reuse after normalization', () => {
	it('reuses every Level of a structurally equal clone', () => {
		const document = twoLevels();
		const session = createLayoutDocumentCompileSession();
		const first = session.compile(document);
		const clone = cloneDocument(document);
		expect(clone).not.toBe(document);
		expect(clone.walls).not.toBe(document.walls);
		expect(clone.walls[0]).not.toBe(document.walls[0]);

		const second = session.compile(clone);
		expect(second.stats.levelsReused).toBe(2);
		expect(second.stats.wallsEvaluated).toBe(0);
		expect(second.stats.cold).toBe(false);
		expect(second.stats.signatureVisits).toBe(0);
		expect(second.generationId).toBe(first.generationId);
	});

	it('ignores the copy-on-write identity ledger and only recompiles the Level that moved', () => {
		const document = twoLevels();
		const ledger = {
			cursor: 12,
			rooms: {},
			junctions: {},
			walls: {},
			openings: {},
			voids: {},
			regions: {},
		};
		const session = createLayoutDocumentCompileSession();
		const first = session.compile({ ...document, identity: ledger });
		const second = session.compile({ ...document, identity: { ...ledger, cursor: 99 } });
		expect(second.stats.levelsReused).toBe(2);
		expect(second.generationId).toBe(first.generationId);

		// Removing a Room on Upper changes that projection (and the ledger); Ground
		// still names exactly its retained records.
		const withoutUpperRoom = {
			...document,
			rooms: document.rooms.filter((room) => !room.id.startsWith('upper')),
		};
		const third = session.compile(withoutUpperRoom);
		expect(third.levels.map((level) => level.wholeReused)).toEqual([true, false]);
		expect(third.stats.levelsReused).toBe(1);
	});

	it('matches a cold document compile across a four-step edit list', () => {
		const base = twoLevels();
		const edits: LayoutDocument[] = [
			withWall(base, 'upper-s0-w0', (wall) => ({ ...wall, thickness: 0.3 })),
			withLevel(base, 'upper', (level) => ({ ...level, elevation: 3.75 })),
			{ ...base, rooms: base.rooms.filter((room) => !room.id.startsWith('upper')) },
			{
				...base,
				identity: {
					cursor: 42,
					rooms: {},
					junctions: {},
					walls: {},
					openings: {},
					regions: {},
					voids: {},
				},
			},
		];
		const session = createLayoutDocumentCompileSession();
		session.compile(base);
		for (const edit of edits) {
			const warm = session.compile(edit);
			const cold = compileLayoutDocumentFreshly(edit);
			expect(warm.geometry).toEqual(cold.geometry);
			expect(warm.issues).toEqual(cold.issues);
			expect(warm.generationId).toBe(cold.generationId);
		}
	});
});

describe('ML2 review · a session-less multi-Level read', () => {
	it('re-serves the recorded compile of the same frozen document', () => {
		const document = deepFreeze(twoLevels());
		const first = observe(() => compileLayoutDocument(document));
		expect(first.counts.get('compile:walls')).toBe(8);

		const second = observe(() => compileLayoutDocument(document));
		expect(second.counts.get('compile:passive-read')).toBe(1);
		expect(second.counts.get('compile:walls') ?? 0).toBe(0);
		expect(second.result.generationId).toBe(first.result.generationId);
		expect(second.result.geometry).toBe(first.result.geometry);
	});
});

describe('ML2 review · the bound document store is not ambient', () => {
	it('keeps the project store when a plan step compiles a foreign document', () => {
		const document = twoLevels();
		const session = createLayoutDocumentCompileSession();
		session.compile(document);
		const retained = session.retained();

		const foreign = storeys([{ id: 'ground', name: 'Foreign Ground', elevation: 0 }], 10);
		const foreignResult = withLayoutDocumentCompileSession(session, () =>
			compileWallFirstLayoutGeometry(foreign),
		);
		expect(foreignResult.geometry.walls).toHaveLength(40);
		expect(session.retained()).toEqual(retained);
	});

	it('still routes a candidate derived from the project Level to its store', () => {
		const document = twoLevels();
		const capabilities = createLayoutDocumentCompileSession();
		capabilities.compile(document);
		const projection = projectLevel(document, 'ground');
		const edited = {
			...projection,
			walls: projection.walls.map((wall) =>
				wall.id === 'ground-s0-w0' ? { ...wall, thickness: WALL_THICKNESS * 1.5 } : wall,
			),
		};
		const warm = observe(() =>
			withLayoutDocumentCompileSession(capabilities, () =>
				compileWallFirstLayoutGeometry(edited as unknown as LayoutDocumentWallFirst),
			),
		);
		expect(warm.counts.get('compile:walls')).toBe(1);
	});
});

describe('ML2 review · document counters describe this compile', () => {
	it('does not report a fully reused compile as cold or replay its earlier signature visits', () => {
		const document = twoLevels();
		const session = createLayoutDocumentCompileSession();
		session.compile(document);
		const reused = session.compile(document);
		expect(reused.stats.levelsReused).toBe(2);
		expect(reused.stats.cold).toBe(false);
		expect(reused.stats.signatureVisits).toBe(0);
		expect(reused.stats.wallsEvaluated).toBe(0);
	});

	it('does not count an invalid Opening as reused', () => {
		const base = twoLevels();
		const extra = enclosure('ground', 'ground-extra', 12, 0);
		const document = {
			...base,
			junctions: [...base.junctions, ...extra.junctions],
			walls: [...base.walls, ...extra.walls],
			rooms: [...base.rooms, extra.room],
			openings: [
				{
					id: 'ground-orphan-door',
					// No Wall hosts this Opening, so the compiler never emits it.
					wallId: 'ground-missing-wall',
					kind: 'door' as const,
					offset: 1,
					width: 1,
					height: 2.2,
					sillHeight: 0,
					profile: 'rectangular' as const,
				},
			],
		} as LayoutDocument;
		const session = createLayoutDocumentCompileSession();
		const cold = session.compile(document);
		expect(cold.stats.openingsEvaluated).toBe(0);
		expect(cold.stats.openingsReused).toBe(0);

		// A Wall on the independent Ground square moves so Ground reuses every
		// unaffected unit.
		const edited = withWall(document, 'ground-extra-w0', (wall) => ({
			...wall,
			thickness: WALL_THICKNESS * 1.25,
		}));
		const warm = session.compile(edited);
		expect(warm.stats.levelsReused).toBe(1);
		expect(warm.stats.wallsReused).toBeGreaterThan(0);
		// The orphan Opening was never a compiled Opening; authored-count
		// arithmetic would report it as reused.
		expect(warm.stats.openingsReused).toBe(0);
	});
});

describe('ML2 review · a disposed host still answers canonically', () => {
	it('falls back to a cold document compile without repopulating the store', () => {
		const document = twoLevels();
		const session = createLayoutDocumentCompileSession();
		session.compile(document);
		session.dispose();
		const after = session.compile(document);
		const cold = compileLayoutDocumentFreshly(document);
		expect(after.geometry).toEqual(cold.geometry);
		expect(after.generationId).toBe(cold.generationId);
		expect(session.retained().levels).toBe(0);
	});
});
