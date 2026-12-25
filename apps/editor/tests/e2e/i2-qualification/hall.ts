/**
 * I2 · the multilevel Grand Hall, authored only through T1's accepted Layout
 * planners: two Levels, a floor slab with two voids (the open atrium) leaving a
 * bridge between them, an upper balcony ring lit by a glazed south clerestory,
 * an offset doorway chain and a glazed corridor downstairs, and a dark lower
 * alcove behind one narrow door. Pure data: the node witnesses and the mounted
 * browser Hall build the same envelope.
 */
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { surfaceKey, type LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import { planCreateVoid } from '@portfolio/layout-core/room';
import {
	createEmptyWallFirstLayoutDocument,
	planCreateWallFirstOpening,
	planMoveWallFirstOpening,
	planWallChain,
	type LayoutDocument,
	type LayoutRegion,
	type WallFirstOpeningIntent,
} from '@portfolio/layout-core/wall';
import {
	createEmptyUnitEnvelope,
	createEmptyUnitSceneDocument,
	geographicSkyFrom,
	normalizeUnitEnvelope,
	replaceUnitData,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { captureFor } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

export const HALL = {
	width: 24,
	depth: 16,
	upper: 4.5,
	slab: 0.3,
	groundHeight: 4.2,
	upperHeight: 4,
	roof: 0.3,
} as const;

type Vec2 = [number, number];
const box = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
	[x0, z0],
	[x1, z0],
	[x1, z1],
	[x0, z1],
];

function must<T extends { kind: string }>(plan: T, what: string): Extract<T, { kind: 'success' | 'planned' }> {
	if (plan.kind !== 'success' && plan.kind !== 'planned') throw new Error(`Grand Hall: ${what} refused ${JSON.stringify(plan).slice(0, 600)}`);
	return plan as Extract<T, { kind: 'success' | 'planned' }>;
}

function chain(doc: LayoutDocument, levelId: string, id: string, points: Vec2[], height: number, close: boolean, snaps?: { pointIndex: number; wallId: string }[]) {
	return must(planWallChain({ baseline: doc, levelId, points, height, close, capture: captureFor(id), endpointHostSnaps: snaps }), id).document;
}

function region(id: string, levelId: string, role: LayoutRegion['role'], elevation: number, thickness: number, points: Vec2[]): LayoutRegion {
	return { id, levelId, role, elevation, thickness, footprint: { kind: 'polygon', points }, form: { kind: 'flat' }, intendedGaps: [] };
}

/** The Wall whose straight run lies on `axis = at` and spans `along`. */
export function wallOn(doc: LayoutDocument, levelId: string, axis: 0 | 1, at: number, along: number): string {
	const point = (id: string) => doc.junctions.find((junction) => junction.id === id)!.point;
	const wall = doc.walls.find((candidate) => {
		if (candidate.levelId !== levelId) return false;
		const a = point(candidate.startJunctionId),
			b = point(candidate.endJunctionId);
		const other = 1 - axis;
		return Math.abs(a[axis] - at) < 1e-6 && Math.abs(b[axis] - at) < 1e-6 && Math.min(a[other], b[other]) < along && Math.max(a[other], b[other]) > along;
	});
	if (!wall) throw new Error(`Grand Hall: no ${levelId} wall on ${'xz'[axis]} = ${at} through ${along}`);
	return wall.id;
}

/** Offset of `along` from the Wall's canonical start, minus half the opening. */
function offsetOn(doc: LayoutDocument, wallId: string, along: number, width: number) {
	const wall = doc.walls.find(({ id }) => id === wallId)!;
	const a = doc.junctions.find(({ id }) => id === wall.startJunctionId)!.point;
	const b = doc.junctions.find(({ id }) => id === wall.endJunctionId)!.point;
	const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
	const t = a[0] === b[0] ? (along - a[1]) / (b[1] - a[1]) : (along - a[0]) / (b[0] - a[0]);
	return t * length - width / 2;
}

function opening(doc: LayoutDocument, levelId: string, id: string, axis: 0 | 1, at: number, along: number, intent: Omit<WallFirstOpeningIntent, 'wallId' | 'offset'> & { width: number }) {
	const wallId = wallOn(doc, levelId, axis, at, along);
	const offset = offsetOn(doc, wallId, along, intent.width);
	return must(planCreateWallFirstOpening(doc, { ...intent, wallId, offset, id }, captureFor(id), levelId), id).document;
}

/** A Stage session reading of the mounted Hall: presentation only, never the physical problem. */
export type StageReading = {
	liftedRegionIds: string[];
	cutawayWallIds: string[];
	cutawayTop: number;
	sliceY: number;
};

export const HALL_IDS = {
	slab: 'hall-upper-slab',
	ground: 'hall-ground-floor',
	roof: 'hall-roof',
	clerestory: ['hall-clerestory-1', 'hall-clerestory-2', 'hall-clerestory-3'],
	upperOpening: 'hall-upper-east-window',
	corridor: ['hall-corridor-1', 'hall-corridor-2', 'hall-corridor-3', 'hall-corridor-4'],
	chain: ['hall-door-a', 'hall-door-b', 'hall-door-c'],
	alcoveDoor: 'hall-alcove-door',
} as const;

/** The accepted Hall Layout document. */
export function grandHallLayout(): LayoutDocument {
	const { width: W, depth: D, upper, slab, groundHeight, upperHeight, roof } = HALL;
	const level = (id: string, name: string, elevation: number): LayoutDocument => ({
		...createEmptyWallFirstLayoutDocument(),
		levels: [{ id, name, elevation }],
	});
	// Each Level is authored as its own working document, then stacked.
	let ground = chain(level('ground', 'Ground', 0), 'ground', 'hall-ground-shell', box(0, 0, W, D), groundHeight, true);
	// Downstairs: a glazed corridor along the north (z = 2.5 partition), a
	// doorway chain through a cross wall at offset positions, and a dark alcove
	// in the south-east corner behind one narrow door.
	ground = chain(ground, 'ground', 'hall-corridor-wall', [[0, 2.5], [W, 2.5]], groundHeight, false, [
		{ pointIndex: 0, wallId: wallOn(ground, 'ground', 0, 0, 2.5) },
		{ pointIndex: 1, wallId: wallOn(ground, 'ground', 0, W, 2.5) },
	]);
	ground = chain(ground, 'ground', 'hall-cross-west', [[5, 2.5], [5, D]], groundHeight, false, [
		{ pointIndex: 0, wallId: wallOn(ground, 'ground', 1, 2.5, 5) },
		{ pointIndex: 1, wallId: wallOn(ground, 'ground', 1, D, 5) },
	]);
	ground = chain(ground, 'ground', 'hall-alcove', [[20, D], [20, 12], [W, 12]], groundHeight, false, [
		{ pointIndex: 0, wallId: wallOn(ground, 'ground', 1, D, 20) },
		{ pointIndex: 2, wallId: wallOn(ground, 'ground', 0, W, 12) },
	]);
	// Glazed corridor: four tall windows in the north wall.
	HALL_IDS.corridor.forEach((id, i) => {
		ground = opening(ground, 'ground', id, 1, 0, 3 + 6 * i, { kind: 'window', width: 2.4, height: 2.6, sillHeight: 0.6, profile: 'rectangular' });
	});
	// Offset doorway chain: corridor → west room → Hall → alcove, each door
	// shifted so no straight line of sight passes through all of them.
	ground = opening(ground, 'ground', HALL_IDS.chain[0], 1, 2.5, 2.2, { kind: 'door', width: 1.2, height: 2.4, sillHeight: 0, profile: 'rectangular' });
	ground = opening(ground, 'ground', HALL_IDS.chain[1], 0, 5, 12.5, { kind: 'door', width: 1.4, height: 2.6, sillHeight: 0, profile: 'rectangular' });
	ground = opening(ground, 'ground', HALL_IDS.chain[2], 1, 2.5, 14, { kind: 'door', width: 1.6, height: 2.8, sillHeight: 0, profile: 'rectangular' });
	ground = opening(ground, 'ground', HALL_IDS.alcoveDoor, 0, 20, 14.8, { kind: 'door', width: 0.9, height: 2.2, sillHeight: 0, profile: 'rectangular' });
	// Upstairs: a bright south clerestory over the balcony and one east window.
	let upperDoc = chain(level('upper', 'Gallery', upper), 'upper', 'hall-upper-shell', box(0, 0, W, D), upperHeight, true);
	HALL_IDS.clerestory.forEach((id, i) => {
		upperDoc = opening(upperDoc, 'upper', id, 1, D, 6 + 6 * i, { kind: 'window', width: 3.6, height: 2.4, sillHeight: 1, profile: 'rectangular' });
	});
	upperDoc = opening(upperDoc, 'upper', HALL_IDS.upperOpening, 0, W, 6, { kind: 'window', width: 2, height: 2, sillHeight: 1, profile: 'rectangular' });
	let doc: LayoutDocument = {
		...ground,
		levels: [...ground.levels, ...upperDoc.levels],
		junctions: [...ground.junctions, ...upperDoc.junctions],
		walls: [...ground.walls, ...upperDoc.walls],
		openings: [...ground.openings, ...upperDoc.openings],
		rooms: [...ground.rooms, ...upperDoc.rooms],
		regions: [],
	};
	// Slabs: ground floor, the upper floor (balcony and bridge) and the roof.
	doc = {
		...doc,
		rooms: doc.rooms.map((room) => ({ ...room, overhead: 'open-to-sky' as const })),
		regions: [
			region(HALL_IDS.ground, 'ground', 'floor', 0, 0.3, box(0, 0, W, D)),
			region(HALL_IDS.slab, 'upper', 'floor', 0, slab, box(0, 0, W, D)),
			region(HALL_IDS.roof, 'upper', 'overhead', upperHeight, roof, box(0, 0, W, D)),
		],
	};
	// The atrium: two voids through the upper slab leave a 2 m bridge between them.
	for (const [id, x] of [
		['hall-atrium-west', 9],
		['hall-atrium-east', 16],
	] as const) {
		doc = must(
			planCreateVoid({
				baseline: doc,
				capture: captureFor(id),
				intent: { levelId: 'upper', name: id, contour: { center: [x, 8.5], width: 5, depth: 6 }, cuts: [HALL_IDS.slab], span: { bottom: -slab - 0.05, top: 0.05 } },
			}),
			id,
		).document as LayoutDocument;
	}
	const issues = compileWallFirstLayoutGeometry(doc).issues ?? [];
	if (issues.length) throw new Error(`Grand Hall: compile issues ${JSON.stringify(issues).slice(0, 800)}`);
	return doc;
}

/** Edit 1: move the upstairs east window 4 m north along its wall. */
export function moveUpperOpening(doc: LayoutDocument): LayoutDocument {
	const current = doc.openings.find(({ id }) => id === HALL_IDS.upperOpening);
	if (!current) throw new Error('Grand Hall: no upper opening');
	return must(planMoveWallFirstOpening(doc, HALL_IDS.upperOpening, current.offset + 4), 'move upper opening').document as LayoutDocument;
}

export const SCREEN_ASSET = 'i2-hall-imported-screen';
export const HALL_SCENE_IDS = {
	fixture: 'hall-west-fixture',
	finish: 'hall-ground-floor-finish',
	screen: 'hall-screen',
	columns: [0, 1, 2, 3, 4, 5].map((i) => `hall-column-${i}`),
} as const;

/**
 * The Hall's Scene: a Finish on the ground floor, a fixture in the west room
 * (out of the main pose), six repeated native columns under the bridge and
 * balcony, and a large imported screen on the east wall. Daylight from a
 * geographic Sky.
 */
export function hallScene(localHour = 12, skyGain = 1): CameraFreeSceneDocument {
	return {
		...createEmptyUnitSceneDocument(),
		environment: {
			sky: geographicSkyFrom({
				site: { latitude: 43, longitude: -79, elevation: 70, northBearing: 0 },
				instant: { utcSeconds: Date.UTC(2025, 5, 21, 4) / 1000 + localHour * 3600, offsetMinutes: -240 },
				...(skyGain === 1 ? {} : { artistic: { skyTint: [skyGain, skyGain, skyGain] as const } }),
			}),
		},
		surfaceFinishes: floorFinishes('marble-light'),
		entities: [
			{
				kind: 'light',
				light: 'point',
				id: HALL_SCENE_IDS.fixture,
				name: 'West room fixture',
				color: '#ffd9a8',
				intensity: 40,
				range: 12,
				castShadow: true,
				position: [2.5, 3.2, 9],
				rotation: [0, 0, 0],
			},
			...HALL_SCENE_IDS.columns.map((id, i) => ({
				kind: 'primitive' as const,
				primitive: 'box' as const,
				id,
				name: `Column ${i + 1}`,
				dimensions: { width: 0.5, height: HALL.groundHeight, depth: 0.5 },
				materialId: 'stone-travertine' as const,
				castShadow: true,
				receiveShadow: true,
				position: [7 + 2.5 * i, HALL.groundHeight / 2, i % 2 ? 5 : 12] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
			})),
			{
				kind: 'model',
				id: HALL_SCENE_IDS.screen,
				name: 'Imported screen',
				assetId: SCREEN_ASSET,
				fallback: 'generic',
				position: [19.9, 2.2, 6.5],
				rotation: [0, -Math.PI / 2, 0],
			},
		],
	} as CameraFreeSceneDocument;
}

/**
 * The visible floors are the walled Rooms' floors, which cover the Region tops.
 * A Room without a Finish keeps the unlit default floor, which shows no light
 * at all, so each floor the qualification reads carries a lit Finish: the ground
 * floor's (the edited one) and a fixed stone gallery floor.
 */
function floorFinishes(ground: 'marble-light' | 'wood-walnut') {
	const layout = grandHallLayout();
	const levelOf = (room: (typeof layout.rooms)[number]) =>
		layout.walls.find(({ id }) => id === room.boundary[0]!.wallId)!.levelId;
	const surfaces = (levelId: string): LayoutSurfaceRef[] => [
		{ kind: 'region-face', regionId: levelId === 'ground' ? HALL_IDS.ground : HALL_IDS.slab, face: 'top' },
		...layout.rooms.filter((room) => levelOf(room) === levelId).map(({ id }) => ({ kind: 'room-floor' as const, roomId: id })),
	];
	return [
		...surfaces('ground').map((surface) => ({ surface, finish: { materialId: ground } } as const)),
		...surfaces('upper').map((surface) => ({ surface, finish: { materialId: 'stone-travertine' } } as const)),
	].sort((a, b) => (surfaceKey(a.surface) < surfaceKey(b.surface) ? -1 : 1));
}

/** Edit 2: change the ground floor's Finish. */
export function changeLowerFinish(scene: CameraFreeSceneDocument): CameraFreeSceneDocument {
	return {
		...scene,
		surfaceFinishes: floorFinishes('wood-walnut'),
	};
}

/** Edit 3: turn off the west fixture, which is out of the main pose. */
export function fixtureOff(scene: CameraFreeSceneDocument): CameraFreeSceneDocument {
	return {
		...scene,
		entities: scene.entities.map((entity) => (entity.id === HALL_SCENE_IDS.fixture ? { ...entity, intensity: 0 } : entity)) as CameraFreeSceneDocument['entities'],
	};
}

/** The admitted Hall envelope for a Layout and a Scene. */
export async function hallEnvelope(layout: LayoutDocument, scene: CameraFreeSceneDocument = hallScene()): Promise<ProjectEnvelope> {
	const shell = await createEmptyUnitEnvelope({
		id: 'i2-grand-hall',
		name: 'I2 Grand Hall',
		acceptedRevision: { projectId: 'i2-grand-hall', revisionId: 'i2-1' },
		layout,
	});
	return normalizeUnitEnvelope(await replaceUnitData(shell, 'scene', scene));
}

/**
 * The sunlit witness: the same Hall early on the same day, when a low Sun from
 * the east enters the gallery's east window and crosses the atrium. The noon
 * control keeps the Sun high, outside every window but in narrow sill strips.
 */
export const HALL_SUNLIT_HOUR = 7.5;

/**
 * Receivers for the installed illumination readings: each is found by casting
 * from `from` along `toward` onto the first surface it meets.
 */
export const HALL_RECEIVERS = [
	{ name: 'gallery floor by the south clerestory', from: [12, 8, 15.2], toward: [0, -1, 0] },
	{ name: 'gallery bridge between the voids', from: [12.5, 8, 8.5], toward: [0, -1, 0] },
	{ name: 'gallery floor by the east window', from: [21, 8, 6], toward: [0, -1, 0] },
	{ name: 'marble under the west void', from: [9, 8, 8.5], toward: [0, -1, 0] },
	{ name: 'marble under the bridge', from: [12.5, 4, 8.5], toward: [0, -1, 0] },
	{ name: 'corridor floor by the north windows', from: [9, 3, 1.2], toward: [0, -1, 0] },
	{ name: 'alcove floor', from: [22, 3, 14], toward: [0, -1, 0] },
	{ name: 'gallery west wall', from: [3, 6, 8.5], toward: [-1, 0, 0] },
] as const satisfies readonly { name: string; from: [number, number, number]; toward: [number, number, number] }[];

/** The pinned poses: both levels in one view from the balcony; the lower hall only. */
export const HALL_POSES = {
	both: { position: [21, 7.6, 14.5] as [number, number, number], target: [8, 2, 6] as [number, number, number], fov: 62 },
	lower: { position: [18, 1.7, 9] as [number, number, number], target: [6, 1.2, 10] as [number, number, number], fov: 60 },
} as const;
