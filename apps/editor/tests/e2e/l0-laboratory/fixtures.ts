/**
 * L0 · deterministic Laboratory fixtures.
 *
 * Each fixture is an ordinary admitted `ProjectEnvelope` built by the accepted
 * Layout planners, a set of versioned optical queries, the analytic values a
 * closed form predicts for its controls, and an independently declared
 * geometric control (hand-written boxes) that the offline reference checks the
 * exported world against. Nothing here derives a value from the candidate.
 */
import { createHash } from 'node:crypto';
import { createEmptyWallFirstLayoutDocument, planWallChain, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { planCreateRegion } from '@portfolio/layout-core/room';
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';
import { buildStudyProject, STUDY_IDS, STUDY_RECIPE_VERSION, STUDY_WINDOW } from '../../fixtures/study-recipe';
import { OPTICAL_QUERY_VERSION, WORLD_FRAME, type OpticalQuery, type Vec3 } from './query';

export const FIXTURE_VERSION = 'l0-fixtures@1';

/** One Lambertian-free radiance source of the exported source table. */
export type ControlSource = {
	readonly id: string;
	readonly kind: 'constant-sky';
	/** Scene-linear radiance in the source's calibration, per Rec. 709 primary. */
	readonly radiance: Vec3;
	readonly calibration: 'relative';
	readonly up: Vec3;
	/** `sky` = the same radiance below the horizon (a full-sphere furnace). */
	readonly ground: 'sky';
	readonly angularRadius: null;
	readonly license: string;
};

/**
 * The one control source: unit radiance in every direction. It substitutes for
 * the authored Sky (the LF4 atmosphere is not a closed form) and is labelled
 * relative; no reading under it is photometric.
 */
export const CONTROL_SKY: ControlSource = {
	id: 'l0-control-sky',
	kind: 'constant-sky',
	radiance: [1, 1, 1],
	calibration: 'relative',
	up: [0, 1, 0],
	ground: 'sky',
	angularRadius: null,
	license: 'analytic definition, no asset',
};

/** A box declared by hand from the fixture's dimensions, never read from the export. */
export type ControlBox = { readonly id: string; readonly min: Vec3; readonly max: Vec3 };

export type Expectation = {
	/** Closed-form footprint mean of luminance under CONTROL_SKY. */
	readonly value: number;
	readonly derivation: string;
};

export type FixtureId = 'furnace-plane' | 'sealed-room' | 'lf1-study' | 'partition-plane';

/**
 * Predeclared reference precision. A stochastic reference keeps sampling until
 * its 95% half-width is below the target, or reports `insufficient`:
 * exposed and sentinel targets are a third of their 10% band (with an absolute
 * floor for dark sentinels); sealed targets are a third of the 1% sealed band of
 * the equally oriented exposed normalizer.
 */
export type UncertaintyPolicy = {
	readonly exposed: { readonly relative: number; readonly absolute: number };
	readonly sentinel: { readonly relative: number; readonly absolute: number };
	readonly sealed: { readonly normalizerFraction: number };
};
export const UNCERTAINTY: UncertaintyPolicy = {
	exposed: { relative: 0.1 / 3, absolute: 0 },
	sentinel: { relative: 0.1 / 3, absolute: 0.002 },
	sealed: { normalizerFraction: 0.01 / 3 },
};

export type Fixture = {
	readonly id: FixtureId;
	readonly recipe: string;
	readonly description: string;
	readonly project: ProjectEnvelope;
	readonly queries: readonly OpticalQuery[];
	/** Sealed query id → the equally oriented exposed query that normalizes it. */
	readonly normalizers: Readonly<Record<string, string>>;
	readonly expectations: Readonly<Record<string, Expectation>>;
	/** The union of these boxes must equal the exported world's bounds. */
	readonly control: { readonly boxes: readonly ControlBox[]; readonly note: string };
	readonly sources: readonly ControlSource[];
	readonly uncertainty: UncertaintyPolicy;
	readonly licenses: readonly { readonly subject: string; readonly license: string }[];
};

const UP: Vec3 = [0, 1, 0];
const PI = Math.PI;

function query(
	id: string,
	footprint: OpticalQuery['footprint'],
	side: Vec3,
	role: OpticalQuery['role'],
	recipe: string,
	quantity: OpticalQuery['quantity'] = 'hemispherical-irradiance',
	albedo?: OpticalQuery['albedo'],
): OpticalQuery {
	return {
		version: OPTICAL_QUERY_VERSION,
		id,
		footprint,
		frame: WORLD_FRAME,
		side,
		quantity,
		...(albedo ? { albedo } : {}),
		basis: 'linear-rec709-rgb',
		pathClasses: ['sky-direct'],
		sourceGroup: 'all',
		role,
		recipe,
	};
}

const area = (center: Vec3, u: Vec3, v: Vec3, grid = 4): OpticalQuery['footprint'] => ({ kind: 'area', center, u, v, grid });

function must<T extends { kind: string }>(plan: T, stage: string): Extract<T, { kind: 'success' }> {
	if (plan.kind !== 'success') throw new Error(`L0 fixture: ${stage} was refused: ${JSON.stringify(plan)}`);
	return plan as Extract<T, { kind: 'success' }>;
}

const capture = (label: string) => mintLayoutIdCapture(() => `l0-${label}`);

/** A floor Region; its top face lies at `elevation` and the slab hangs below by `thickness`. */
function region(
	baseline: LayoutDocumentFields,
	label: string,
	[x0, z0, x1, z1]: readonly [number, number, number, number],
	elevation: number,
	thickness: number,
) {
	return must(
		planCreateRegion({
			baseline,
			capture: capture(label),
			intent: {
				role: 'floor',
				footprint: [
					[x0, z0],
					[x1, z0],
					[x1, z1],
					[x0, z1],
				],
				elevation,
				thickness,
				name: label,
			},
		}),
		label,
	).document;
}

const PLANE = { half: 2, elevation: 0.5, thickness: 0.1 } as const;

async function furnacePlane(): Promise<Fixture> {
	const layout = region(createEmptyWallFirstLayoutDocument(), 'furnace-plane', [-PLANE.half, -PLANE.half, PLANE.half, PLANE.half], PLANE.elevation, PLANE.thickness);
	const project = await createUnitProject({ id: 'l0-furnace-plane', name: 'L0 · furnace plane', layout });
	const top = PLANE.elevation;
	const recipe = 'furnace-plane: 4 × 4 m floor Region, top at 0.5 m';
	return {
		id: 'furnace-plane',
		recipe: `${FIXTURE_VERSION}/furnace-plane`,
		description:
			'An isolated slab under unit constant radiance. Nothing rises above its top face, so sky-direct is the complete transport there and a unit-albedo receiver reflects exactly the sky radiance.',
		project,
		queries: [
			query('plane-top', area([0, top, 0], [3, 0, 0], [0, 0, 3]), UP, 'exposed', recipe),
			query('plane-top-outgoing', area([0, top, 0], [3, 0, 0], [0, 0, 3]), UP, 'exposed', recipe, 'outgoing-radiance', [1, 1, 1]),
			query('plane-centre', { kind: 'point', position: [0.1, top, -0.3] }, UP, 'exposed', recipe),
		],
		normalizers: {},
		expectations: {
			'plane-top': { value: PI, derivation: 'E = ∫ L cosθ dω over the open hemisphere = πL, L = 1' },
			'plane-top-outgoing': { value: 1, derivation: 'L_o = ρE/π = L for ρ = 1 (single-surface furnace)' },
			'plane-centre': { value: PI, derivation: 'E = πL at a point of the open plane' },
		},
		control: {
			boxes: [{ id: 'slab', min: [-PLANE.half, top - PLANE.thickness, -PLANE.half], max: [PLANE.half, top, PLANE.half] }],
			note: 'Region footprint ±2 m, top at its elevation, slab thickness 0.1 m below.',
		},
		sources: [CONTROL_SKY],
		uncertainty: UNCERTAINTY,
		licenses: [{ subject: 'geometry', license: 'generated by the accepted Layout planners from this file; redistributable' }],
	};
}

const ROOM = { width: 4, depth: 3, height: 3, wall: 0.2 } as const;
// Above the 3 m room top, so no participant rises over its horizon: E = πL exactly.
const FAR = { x0: 30, z0: 0, x1: 34, z1: 4, elevation: 3.5, thickness: 0.1 } as const;

async function sealedRoom(): Promise<Fixture> {
	const base = createEmptyWallFirstLayoutDocument();
	const chain = must(
		planWallChain({
			baseline: base,
			points: [
				[0, 0],
				[ROOM.width, 0],
				[ROOM.width, ROOM.depth],
				[0, ROOM.depth],
			],
			close: true,
			height: ROOM.height,
			capture: capture('sealed-room'),
			levelId: base.levels[0]!.id,
		}),
		'sealed room',
	).document;
	const layout = region(chain, 'exposed-pad', [FAR.x0, FAR.z0, FAR.x1, FAR.z1], FAR.elevation, FAR.thickness);
	const project = await createUnitProject({ id: 'l0-sealed-room', name: 'L0 · sealed room', layout });
	const h = ROOM.wall / 2;
	const recipe = 'sealed-room: closed 4 × 3 × 3 m wall chain, 0.2 m walls, plus a remote exposed pad';
	const padTop = FAR.elevation;
	return {
		id: 'sealed-room',
		recipe: `${FIXTURE_VERSION}/sealed-room`,
		description:
			'A closed Room with no opening and a Closed overhead: every interior receiver is black under any sky. A remote pad and the outer wall face are the equally oriented exposed controls.',
		project,
		queries: [
			query('room-floor', area([2, 0, 1.5], [3, 0, 0], [0, 0, 2]), UP, 'sealed', recipe),
			query('room-ceiling', area([2, ROOM.height, 1.5], [3, 0, 0], [0, 0, 2]), [0, -1, 0], 'sealed', recipe),
			query('room-wall-south-inner', area([2, 1.5, h], [3, 0, 0], [0, 2, 0]), [0, 0, 1], 'sealed', recipe),
			query('room-wall-east-inner', area([ROOM.width - h, 1.5, 1.5], [0, 0, 2], [0, 2, 0]), [-1, 0, 0], 'sealed', recipe),
			query('pad-top', area([32, padTop, 2], [3, 0, 0], [0, 0, 3]), UP, 'exposed', recipe),
			query('room-wall-south-outer', area([2, 1.5, -h], [3, 0, 0], [0, 2, 0]), [0, 0, -1], 'exposed', recipe),
		],
		normalizers: {
			'room-floor': 'pad-top',
			'room-ceiling': 'pad-top',
			'room-wall-south-inner': 'room-wall-south-outer',
			'room-wall-east-inner': 'room-wall-south-outer',
		},
		expectations: {
			'room-floor': { value: 0, derivation: 'every direction from a closed shell meets the shell' },
			'room-ceiling': { value: 0, derivation: 'closed shell' },
			'room-wall-south-inner': { value: 0, derivation: 'closed shell' },
			'room-wall-east-inner': { value: 0, derivation: 'closed shell' },
			'pad-top': { value: PI, derivation: 'open plane, E = πL' },
			'room-wall-south-outer': {
				value: PI,
				derivation: 'unobstructed outward hemisphere under a full-sphere constant sky, E = πL',
			},
		},
		control: {
			boxes: [
				{ id: 'room', min: [-h, 0, -h], max: [ROOM.width + h, ROOM.height, ROOM.depth + h] },
				{ id: 'pad', min: [FAR.x0, padTop - FAR.thickness, FAR.z0], max: [FAR.x1, padTop, FAR.z1] },
			],
			note: 'Wall chain centred on its path with 0.2 m walls from y = 0 to the 3 m Closed lid; pad as the furnace slab.',
		},
		sources: [CONTROL_SKY],
		uncertainty: UNCERTAINTY,
		licenses: [{ subject: 'geometry', license: 'generated by the accepted Layout planners from this file; redistributable' }],
	};
}

/** A server-free artwork id; the Study's Artwork is a Scene entity outside the shell. */
export const LABORATORY_ARTWORK_ID = '00000000-0000-4000-8000-000000000010';

async function study(): Promise<Fixture> {
	const { project } = await buildStudyProject({ projectId: 'l0-lf1-study', artworkAssetId: LABORATORY_ARTWORK_ID });
	const recipe = `${STUDY_RECIPE_VERSION} Layout shell under the L0 control sky`;
	const windowZ = STUDY_WINDOW.offset + STUDY_WINDOW.width / 2;
	return {
		id: 'lf1-study',
		recipe: `${FIXTURE_VERSION}/lf1-study`,
		description:
			'The LF1 Study (6 × 5 × 3 m, rounded Window in the east wall, rounded Door in the north wall) evaluated through the production Layout shell. Scene entities are declared unsupported in this producer.',
		project,
		queries: [
			query('study-window-pool', area([5.2, 0, windowZ], [1, 0, 0], [0, 0, 1]), UP, 'exposed', recipe),
			query('study-door-pool', area([1.6, 0, 4.4], [0.8, 0, 0], [0, 0, 0.6]), UP, 'exposed', recipe),
			query('study-floor-centre', area([3, 0, 2.5], [1, 0, 0], [0, 0, 1]), UP, 'exposed', recipe),
			query('study-remote-corner', area([0.6, 0, 0.6], [0.6, 0, 0], [0, 0, 0.6]), UP, 'sentinel', recipe),
			query('study-west-wall-inner', area([0.1, 1.5, 2.5], [0, 0, 2], [0, 1.6, 0]), [1, 0, 0], 'exposed', recipe),
			query('study-west-wall-outer', area([-0.1, 1.5, 2.5], [0, 0, 3], [0, 2, 0]), [-1, 0, 0], 'exposed', recipe),
			// LF5 omits a mesh above its per-mesh chart cap; coverage must say so.
			query('study-east-wall-outer', area([6.1, 1.5, 3.8], [0, 0, 1.4], [0, 2, 0]), [1, 0, 0], 'sentinel', recipe),
			query('study-artwork-wall', { kind: 'point', position: [3.1, 1.55, 0.1] }, [0, 0, 1], 'sentinel', recipe),
		],
		normalizers: {},
		expectations: {
			'study-west-wall-outer': { value: PI, derivation: 'unobstructed outward hemisphere, E = πL' },
		},
		control: {
			boxes: [{ id: 'study', min: [-0.1, 0, -0.1], max: [6.1, 3, 5.1] }],
			note: 'Wall chain 6 × 5 m centred on its path, 0.2 m walls, 3 m Closed lid, floor at 0.',
		},
		sources: [CONTROL_SKY],
		uncertainty: UNCERTAINTY,
		licenses: [
			{ subject: 'Layout shell', license: 'generated by the accepted Layout planners from the LF1 recipe; redistributable' },
			{
				subject: 'Scene entities, practical GLB and Artwork',
				license:
					'not exported: the beauty witness stays the LF1 Study (rights-cleared original Artwork, shipped catalogue GLB pins); the redistributable geometric control is the shell',
			},
		],
	};
}

const PARTITION = { half: 3, height: 2.4, wall: 0.2, canopy: 2.5, slab: 0.1 } as const;

/**
 * A cut-boundary witness: one thin wall on a floor slab, roofed on its +z side by
 * a canopy slab resting on it. The floor is one large LF5 chart whose lattice
 * straddles the wall, so a receiver beside the dark (porch) face has lattice taps
 * on the bright side. LF5 drops those taps across the wall's chart cut; a plain
 * bilinear atlas read does not.
 */
async function partitionPlane(): Promise<Fixture> {
	const { half, height, wall, canopy, slab } = PARTITION;
	const floor = region(createEmptyWallFirstLayoutDocument(), 'partition-floor', [-half, -half, half, half], 0, slab);
	const walled = must(
		planWallChain({
			baseline: floor,
			points: [
				[-half, 0],
				[half, 0],
			],
			close: false,
			height,
			thickness: wall,
			capture: capture('partition-wall'),
			levelId: floor.levels[0]!.id,
		}),
		'partition wall',
	).document;
	const layout = region(walled, 'partition-canopy', [-half, wall / 2, half, half], canopy, canopy - height);
	const project = await createUnitProject({ id: 'l0-partition-plane', name: 'L0 · partition plane', layout });
	const recipe = 'partition-plane: 6 × 6 m floor slab, 2.4 m wall along z = 0, canopy over z > 0.1';
	const face = wall / 2;
	return {
		id: 'partition-plane',
		recipe: `${FIXTURE_VERSION}/partition-plane`,
		description:
			'A thin wall dividing an open half-plane from a roofed porch. Strips 3–9 cm from each wall face test that a receiver reading keeps lattice support on its own side of the chart cut.',
		project,
		queries: [
			query('porch-face-strip', area([0, 0, face + 0.06], [2, 0, 0], [0, 0, 0.06]), UP, 'sentinel', recipe),
			query('open-face-strip', area([0, 0, -face - 0.06], [2, 0, 0], [0, 0, 0.06]), UP, 'sentinel', recipe),
			query('open-far', area([0, 0, -2.2], [2, 0, 0], [0, 0, 1]), UP, 'exposed', recipe),
			query('porch-deep', area([0, 0, 1.6], [2, 0, 0], [0, 0, 1]), UP, 'sentinel', recipe),
		],
		normalizers: {},
		expectations: {},
		control: {
			boxes: [
				{ id: 'floor', min: [-half, -slab, -half], max: [half, 0, half] },
				{ id: 'wall', min: [-half, 0, -face], max: [half, height, face] },
				{ id: 'canopy', min: [-half, height, face], max: [half, canopy, half] },
			],
			note: 'Floor slab top at 0, wall centred on z = 0 with 0.2 m thickness, canopy slab from 2.4 to 2.5 m over z ∈ [0.1, 3].',
		},
		sources: [CONTROL_SKY],
		uncertainty: UNCERTAINTY,
		licenses: [{ subject: 'geometry', license: 'generated by the accepted Layout planners from this file; redistributable' }],
	};
}

export const FIXTURE_IDS: readonly FixtureId[] = ['furnace-plane', 'sealed-room', 'lf1-study', 'partition-plane'];

export async function buildFixture(id: FixtureId): Promise<Fixture> {
	if (id === 'furnace-plane') return furnacePlane();
	if (id === 'sealed-room') return sealedRoom();
	if (id === 'lf1-study') return study();
	if (id === 'partition-plane') return partitionPlane();
	throw new Error(`L0: unknown fixture ${String(id)}`);
}

export const STUDY_EDIT_IDS = { window: STUDY_IDS.window, door: STUDY_IDS.door, lamp: STUDY_IDS.lampEmitter } as const;

/** sha256 of a UTF-8 string, hex. */
export const sha256 = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
