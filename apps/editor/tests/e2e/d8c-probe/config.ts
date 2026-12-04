/**
 * D8c.1 fixture probe scenarios — requalification revision.
 *
 * Two reference Worlds, four shortlisted candidates, named physical emitter
 * anchors and fixed cameras. Every local coordinate is measured from the
 * retained source glTF in its own +Y-up frame (`requal/geometry-audit.json`);
 * nothing here is production data.
 *
 * Changes from the first probe, each one a validity fix:
 * - the wall mount is the resolved inner wall FACE (centreline minus half the
 *   0.2 m default thickness), not the wall centreline;
 * - the wall datum is the back face of the back plate (z = 0.007), not the
 *   node translation;
 * - anchors are named for what they are: `bulb` is the emissive bulb's centre,
 *   `glass` the diffuser's centre, `mouth` the shade's open rim;
 * - the close camera is fixed to the fixture body, so changing the emitter
 *   anchor never moves the camera;
 * - the test-owned ceiling panel's underside sits exactly on the ceiling plane.
 */
import { skyFromPreset, type SceneSky } from '@portfolio/project-model/units';
import type { SceneSkyPreset } from '@portfolio/project-model/scene';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { SceneModelEntity, ScenePrimitiveEntity } from '@portfolio/project-model/scene';
import { rotationForLightDirection } from '$lib/authoring/look/light-aim';

export type ProbeCandidateId =
	| 'hanging-industrial'
	| 'modern-ceiling'
	| 'lantern'
	| 'wall-sconce'
	| 'hanging-production'
	| 'lantern-production'
	| 'modern-production'
	| 'modern-p8'
	| 'sconce-p8';
export type ProbeWorldId = 'salon' | 'gallery';
export type ProbeSource = 'retained' | 'shipped';
export type ProbeState = 'on' | 'off';
export type ProbeView = 'room' | 'close' | 'range' | 'under' | 'p6';
export type ProbeCeiling = 'panel' | 'lid';
type Vec3 = readonly [number, number, number];

export type FixtureLight = {
	readonly kind: 'point' | 'spot';
	/** Candela. */
	readonly intensity: number;
	/** Metres; null is unbounded (the Scene omits `range`). */
	readonly range: number | null;
	/** Spot half-angle, radians. */
	readonly angle: number;
	/** Spot penumbra, 0–1. */
	readonly penumbra: number;
	readonly castShadow: boolean;
};

export type Candidate = {
	readonly id: ProbeCandidateId;
	readonly slug: string;
	readonly label: string;
	readonly mount: 'ceiling' | 'wall';
	/** Catalogue asset id for a production candidate; `source=shipped` resolves its static URL. */
	readonly shippedAssetId?:
		| 'fixture-hanging-industrial'
		| 'fixture-lantern-chandelier-01'
		| 'fixture-modern-ceiling-lamp-01';
	/** The mount datum in the source frame: canopy top centre, or back-plate back face centre. */
	readonly mountLocal: Vec3;
	/** Named emitter anchors in the source frame. */
	readonly anchors: Readonly<Record<string, Vec3>>;
	/** The fixed close-camera focus, in the source frame. */
	readonly focusLocal: Vec3;
};

export const CANDIDATES: Record<ProbeCandidateId, Candidate> = {
	'hanging-industrial': {
		id: 'hanging-industrial',
		slug: 'hanging_industrial_lamp',
		label: 'Hanging Industrial Lamp',
		mount: 'ceiling',
		mountLocal: [0, 0.01534, 0],
		anchors: {
			// The emissive map's hot texels: y −1.123…−0.995, r 0.045.
			bulb: [0, -1.059, 0],
			// The transmissive dome's bounds centre (the first probe's "bulb").
			glass: [0, -1.183, 0],
			// The guard's lowest ring.
			mouth: [0, -1.329, 0]
		},
		focusLocal: [0, -1.15, 0]
	},
	'modern-ceiling': {
		id: 'modern-ceiling',
		slug: 'modern_ceiling_lamp_01',
		label: 'Modern Ceiling Lamp 01',
		mount: 'ceiling',
		mountLocal: [0, 1.1726, 0],
		anchors: {
			// `modern_ceiling_globe` is the bulb (y 0.377…0.463); `_glass` is the globe.
			bulb: [0, 0.42, 0.002],
			glass: [0, 0.375, 0.002],
			// The globe's open bottom rim, r 0.155.
			mouth: [0, 0.222, 0.002]
		},
		focusLocal: [0, 0.375, 0]
	},
	lantern: {
		id: 'lantern',
		slug: 'lantern_chandelier_01',
		label: 'Lantern Chandelier 01',
		mount: 'ceiling',
		mountLocal: [0.0011718, 0.01232924, 0.00852132],
		anchors: {
			bulb: [0.001, -0.516, -0.001],
			// The glazed box's centre (glass y −0.782…−0.529).
			glass: [-0.019, -0.655, 0.002]
		},
		focusLocal: [0, -0.6, 0]
	},
	// D8c.2 production derivatives. Their pivot is already the mount datum, so
	// mountLocal is the origin; anchors and focus are the source values minus
	// the source mount datum. These are the exact bytes the catalogue ships.
	'hanging-production': {
		id: 'hanging-production',
		slug: 'hanging_industrial_lamp',
		label: 'Hanging Industrial Lamp (production)',
		mount: 'ceiling',
		shippedAssetId: 'fixture-hanging-industrial',
		mountLocal: [0, 0, 0],
		anchors: {
			bulb: [0, -1.07433720549196, 0],
			glass: [0, -1.19833720549196, 0],
			mouth: [0, -1.34433720549196, 0]
		},
		focusLocal: [0, -1.16533720549196, 0]
	},
	'lantern-production': {
		id: 'lantern-production',
		slug: 'lantern_chandelier_01',
		label: 'Lantern Chandelier 01 (production)',
		mount: 'ceiling',
		shippedAssetId: 'fixture-lantern-chandelier-01',
		mountLocal: [0, 0, 0],
		anchors: {
			bulb: [-0.000171796309850642, -0.5283292379478954, -0.009521324392462536],
			glass: [-0.020171796309850642, -0.6673292379478954, -0.006521324392462536]
		},
		focusLocal: [-0.000171796309850642, -0.6123292379478954, -0.009521324392462536]
	},
	'modern-production': {
		id: 'modern-production',
		slug: 'modern_ceiling_lamp_01',
		label: 'Modern Ceiling Lamp 01 (production)',
		mount: 'ceiling',
		shippedAssetId: 'fixture-modern-ceiling-lamp-01',
		mountLocal: [0, 0, 0],
		anchors: {
			bulb: [0, -0.7526436614990235, 0.002],
			glass: [0, -0.7976436614990235, 0.002]
		},
		focusLocal: [0, -0.7976436614990235, 0]
	},
	'wall-sconce': {
		id: 'wall-sconce',
		slug: 'industrial_wall_sconce',
		label: 'Industrial Wall Sconce',
		mount: 'wall',
		// Back face of the back plate (z 0.007), plate centre in X/Y.
		mountLocal: [0.0015, 0.1514, 0.007],
		anchors: {
			// Bulb primitive bounds centre.
			bulb: [0, 0.107, 0.1915],
			// The shade's open rim: y 0.04, r 0.076 about z 0.183.
			mouth: [0, 0.04, 0.183]
		},
		focusLocal: [0, 0.15, 0.12]
	},
	'modern-p8': {
		id: 'modern-p8',
		slug: 'modern_ceiling_lamp_01',
		label: 'Modern Ceiling Lamp 01 (P8)',
		mount: 'ceiling',
		mountLocal: [0, 0, 0],
		anchors: {
			bulb: [0, -0.7526436614990234, 0.002],
			glass: [0, -0.7976436614990234, 0.002]
		},
		focusLocal: [0, -0.7976436614990234, 0]
	},
	'sconce-p8': {
		id: 'sconce-p8',
		slug: 'industrial_wall_sconce',
		label: 'Industrial Wall Sconce (P8)',
		mount: 'wall',
		mountLocal: [0, 0, 0],
		anchors: {
			bulb: [-0.001505080685979625, -0.0443837057131308, 0.1845333625525236],
			mouth: [-0.001505080685979625, -0.1113837057131308, 0.1760333625525236]
		},
		focusLocal: [-0.001505080685979625, -0.0013837057131308, 0.1130333625525236]
	}
};

type CameraSpec = { position: Vec3; target: Vec3; fov: number };

export type World = {
	readonly id: ProbeWorldId;
	readonly label: string;
	readonly points: readonly LayoutVec2[];
	readonly height: number;
	readonly wallThickness: number;
	readonly skyPreset: SceneSkyPreset;
	readonly skyHeading: number;
	readonly ceilingMount: readonly [number, number];
	/** A point on the mount wall's CENTRELINE and the inward normal. */
	readonly wallCentre: Vec3;
	readonly wallNormal: Vec3;
	readonly wallYaw: number;
	readonly closeOffset: { ceiling: Vec3; wall: Vec3; fov: number };
	readonly underOffset: { ceiling: Vec3; wall: Vec3; fov: number };
	readonly room: { ceiling: CameraSpec; wall: CameraSpec };
	readonly range: { ceiling: CameraSpec; wall: CameraSpec };
	readonly context: readonly ScenePrimitiveEntity[];
};

function box(
	id: string,
	name: string,
	size: Vec3,
	position: Vec3,
	materialId: ScenePrimitiveEntity['materialId']
): ScenePrimitiveEntity {
	return {
		kind: 'primitive',
		primitive: 'box',
		id,
		name,
		dimensions: { width: size[0], height: size[1], depth: size[2] },
		materialId,
		castShadow: true,
		receiveShadow: true,
		position: [position[0], position[1], position[2]],
		rotation: [0, 0, 0]
	};
}

function rug(id: string, size: readonly [number, number], position: Vec3): ScenePrimitiveEntity {
	return {
		kind: 'primitive',
		primitive: 'plane',
		id,
		name: id,
		dimensions: { width: size[0], height: size[1] },
		materialId: 'textile-carpet-loop',
		castShadow: false,
		receiveShadow: true,
		position: [position[0], position[1], position[2]],
		rotation: [-Math.PI / 2, 0, 0]
	};
}

export const WORLDS: Record<ProbeWorldId, World> = {
	salon: {
		id: 'salon',
		label: 'Salon',
		points: [
			[0, -4],
			[7, -4],
			[7, 2],
			[0, 2]
		],
		height: 3.2,
		wallThickness: 0.2,
		skyPreset: 'dusk',
		skyHeading: -35,
		ceilingMount: [3.5, -1],
		wallCentre: [7, 1.6, -1],
		wallNormal: [-1, 0, 0],
		wallYaw: -Math.PI / 2,
		closeOffset: { ceiling: [0.95, -0.35, 0.95], wall: [-0.85, -0.12, 0.65], fov: 36 },
		underOffset: { ceiling: [0.35, -1.1, 0.35], wall: [-0.55, -0.75, 0.25], fov: 50 },
		room: {
			ceiling: { position: [1.3, 1.45, 1.1], target: [3.5, 1.95, -1], fov: 50 },
			wall: { position: [4.6, 1.5, 0.9], target: [6.9, 1.2, -1], fov: 50 }
		},
		range: {
			ceiling: { position: [3.5, 2.9, 1.55], target: [3.5, 0.2, -3.3], fov: 62 },
			wall: { position: [3.2, 2.2, -1], target: [6.9, 0.6, -1], fov: 62 }
		},
		context: [
			box('salon-table', 'Salon table', [1.4, 0.75, 0.8], [3.5, 0.375, -1], 'wood-walnut-veneer'),
			rug('salon-rug', [3.4, 2.6], [3.5, 0.004, -1]),
			box('salon-sofa', 'Salon sofa', [2.2, 0.78, 0.85], [1.2, 0.39, -3.35], 'textile-linen'),
			box('salon-sideboard', 'Salon sideboard', [1.6, 0.82, 0.45], [5.9, 0.41, -3.55], 'wood-oak-veneer'),
			box('salon-console', 'Salon console', [0.4, 0.8, 1.2], [6.65, 0.4, -1], 'wood-oak-veneer')
		]
	},
	gallery: {
		id: 'gallery',
		label: 'Gallery',
		points: [
			[0, -7],
			[12, -7],
			[12, 0],
			[0, 0]
		],
		height: 4.2,
		wallThickness: 0.2,
		skyPreset: 'overcast',
		skyHeading: 20,
		ceilingMount: [3.0, -3.5],
		wallCentre: [3.0, 1.7, -7],
		wallNormal: [0, 0, 1],
		wallYaw: 0,
		closeOffset: { ceiling: [1.0, -0.45, 0.95], wall: [0.7, -0.12, 0.8], fov: 36 },
		underOffset: { ceiling: [0.35, -1.2, 0.35], wall: [0.25, -0.75, 0.55], fov: 50 },
		room: {
			ceiling: { position: [0.9, 1.6, -1.6], target: [3.0, 2.35, -3.5], fov: 50 },
			wall: { position: [3.0, 1.6, -3.6], target: [3.0, 1.3, -6.9], fov: 50 }
		},
		range: {
			ceiling: { position: [3.0, 3.5, -0.45], target: [3.0, 0.3, -6.2], fov: 64 },
			wall: { position: [3.0, 2.4, -2.6], target: [3.0, 0.5, -6.9], fov: 64 }
		},
		context: [
			box('gallery-bench', 'Gallery bench', [1.8, 0.44, 0.45], [3.0, 0.22, -2.4], 'wood-oak-planks'),
			box('gallery-panel-a', 'Gallery panel A', [1.4, 1.0, 0.04], [1.35, 1.55, -6.88], 'plaster-painted'),
			box('gallery-panel-b', 'Gallery panel B', [1.4, 1.0, 0.04], [4.65, 1.55, -6.88], 'plaster-painted'),
			box('gallery-plinth', 'Gallery plinth', [0.45, 1.0, 0.45], [5.6, 0.5, -5.9], 'concrete-polished')
		]
	}
};

/**
 * A flush plank slab over the whole floor: stands in for a Painted Room floor
 * (the unpainted Layout floor is an unlit basic surface, so no light can read on it).
 */
export function floorSlab(world: World): ScenePrimitiveEntity {
	const xs = world.points.map((p) => p[0]);
	const zs = world.points.map((p) => p[1]);
	const slab = box(
		`${world.id}-floor`,
		`${world.label} floor`,
		[Math.max(...xs) - Math.min(...xs), 0.002, Math.max(...zs) - Math.min(...zs)],
		[(Math.max(...xs) + Math.min(...xs)) / 2, 0.001, (Math.max(...zs) + Math.min(...zs)) / 2],
		'wood-oak-planks'
	);
	return { ...slab, castShadow: false };
}

/**
 * The panel hangs this far below the Layout lid so the two never share a plane
 * (coplanar faces z-fight); the ceiling mount datum is the panel's underside.
 */
export const PANEL_DROP = 0.003;

/** The test-owned painted-plaster ceiling panel (stands in for a Painted lid). */
export function ceilingPanel(world: World): ScenePrimitiveEntity {
	const xs = world.points.map((p) => p[0]);
	const zs = world.points.map((p) => p[1]);
	return box(
		`${world.id}-ceiling`,
		`${world.label} ceiling`,
		[Math.max(...xs) - Math.min(...xs), 0.04, Math.max(...zs) - Math.min(...zs)],
		[(Math.max(...xs) + Math.min(...xs)) / 2, world.height - PANEL_DROP + 0.02, (Math.max(...zs) + Math.min(...zs)) / 2],
		'plaster-painted'
	);
}

export const LIGHT_COLOR = '#ffd6a5';

function applyYaw(yaw: number, value: Vec3): [number, number, number] {
	const cos = Math.cos(yaw);
	const sin = Math.sin(yaw);
	return [value[0] * cos + value[2] * sin, value[1], -value[0] * sin + value[2] * cos];
}

function add(a: Vec3, b: Vec3): [number, number, number] {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export type Scenario = {
	readonly candidate: Candidate;
	readonly world: World;
	/** The probe GLB variant served from the retention store (`probe-<variant>.glb`). */
	readonly variant: string;
	/** `shipped` resolves a production candidate through the visitor static registry. */
	readonly source: ProbeSource;
	readonly state: ProbeState;
	readonly view: ProbeView;
	readonly anchorName: string;
	/** Extra local offset applied to the anchor, metres. */
	readonly anchorNudge: Vec3;
	readonly aim: 'down' | 'out';
	readonly light: FixtureLight;
	readonly sky: SceneSky;
	readonly ceiling: ProbeCeiling;
	/** `slab` emulates a Painted floor; `layout` keeps the Layout floor (unlit unless Painted). */
	readonly floor: 'slab' | 'layout';
	/**
	 * Paint every Wall side, the lid and the floor through Scene `surfaceFinishes`
	 * (the product Paint path). An unpainted Wall is half self-lit
	 * (`DEFAULT_WALL_UNLIT_SHARE`); a Painted one is fully lit.
	 */
	readonly paint: boolean;
	/** Whether the fixture body casts shadows (emulates the asset's castShadow). */
	readonly bodyShadow: boolean;
	/** Diagnostic only (not a product parameter): the shadow camera's near plane. */
	readonly shadowNear: number | null;
	readonly noCast: readonly string[];
	readonly hud: boolean;
	readonly mask: boolean;
	/** Test-only P6 patch witness: adds a receiver and exposes projected patches. */
	readonly p6: boolean;
	/** P7 linked Glow evaluation on the candidate globe. */
	readonly glow: boolean;
};

function num(search: URLSearchParams, key: string, fallback: number): number {
	const value = search.get(key);
	if (value === null) return fallback;
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) throw new Error(`${key} must be finite`);
	return parsed;
}

export function readScenario(search: URLSearchParams): Scenario {
	const candidateId = (search.get('candidate') ?? 'hanging-industrial') as ProbeCandidateId;
	const worldId = (search.get('world') ?? 'salon') as ProbeWorldId;
	const candidate = CANDIDATES[candidateId];
	const world = WORLDS[worldId];
	if (candidate === undefined) throw new Error(`unknown candidate ${candidateId}`);
	if (world === undefined) throw new Error(`unknown world ${worldId}`);
	const anchorName = search.get('anchor') ?? 'bulb';
	if (candidate.anchors[anchorName] === undefined) throw new Error(`unknown anchor ${anchorName}`);
	const nudge = (search.get('nudge') ?? '0,0,0').split(',').map(Number);
	if (nudge.length !== 3 || nudge.some((v) => !Number.isFinite(v))) throw new Error('nudge is x,y,z');
	const skyPreset = (search.get('sky') ?? world.skyPreset) as SceneSkyPreset;
	return {
		candidate,
		world,
		variant: search.get('variant') ?? 'stripped',
		source: search.get('source') === 'shipped' ? 'shipped' : 'retained',
		state: (search.get('state') ?? 'on') as ProbeState,
		view: (search.get('view') ?? 'close') as ProbeView,
		anchorName,
		anchorNudge: [nudge[0]!, nudge[1]!, nudge[2]!],
		aim: (search.get('aim') ?? 'down') as 'down' | 'out',
		light: {
			kind: (search.get('kind') ?? 'point') as 'point' | 'spot',
			intensity: num(search, 'intensity', Math.PI),
			range: search.get('range') === '0' ? null : num(search, 'range', 6),
			angle: (num(search, 'angle', 45) * Math.PI) / 180,
			penumbra: num(search, 'penumbra', 0.5),
			castShadow: search.get('shadow') === '1'
		},
		sky: skyFromPreset(skyPreset, world.skyHeading),
		ceiling: (search.get('ceiling') ?? (search.get('paint') === '1' ? 'lid' : 'panel')) as ProbeCeiling,
		floor: (search.get('floor') ?? (search.get('paint') === '1' ? 'layout' : 'slab')) as 'slab' | 'layout',
		paint: search.get('paint') === '1',
		bodyShadow: search.get('bodyShadow') !== '0',
		noCast: (search.get('noCast') ?? '').split(',').filter(Boolean),
		shadowNear: search.get('shadowNear') === null ? null : num(search, 'shadowNear', 0.5),
		hud: search.get('hud') === '1',
		mask: search.get('mask') === '1',
		p6: search.get('p6') === '1',
		glow: search.get('glow') === '1'
	};
}

/** The mount datum in world metres: the ceiling plane, or the inner wall face. */
export function mountWorld(scenario: Scenario): [number, number, number] {
	const { world, candidate } = scenario;
	if (candidate.mount === 'ceiling') {
		const drop = scenario.ceiling === 'panel' ? PANEL_DROP : 0;
		return [world.ceilingMount[0], world.height - drop, world.ceilingMount[1]];
	}
	const half = world.wallThickness / 2;
	return add(world.wallCentre, [world.wallNormal[0] * half, 0, world.wallNormal[2] * half]);
}

export function poses(scenario: Scenario): {
	mount: [number, number, number];
	bodyPosition: [number, number, number];
	bodyRotation: [number, number, number];
	anchor: [number, number, number];
	anchorLocal: [number, number, number];
	focus: [number, number, number];
	lightRotation: [number, number, number];
} {
	const { candidate, world } = scenario;
	const mount = mountWorld(scenario);
	const yaw = candidate.mount === 'ceiling' ? 0 : world.wallYaw;
	const offset = applyYaw(yaw, candidate.mountLocal);
	const bodyPosition: [number, number, number] = [mount[0] - offset[0], mount[1] - offset[1], mount[2] - offset[2]];
	const anchorLocal = add(candidate.anchors[scenario.anchorName]!, scenario.anchorNudge);
	const anchor = add(bodyPosition, applyYaw(yaw, anchorLocal));
	const focus = add(bodyPosition, applyYaw(yaw, candidate.focusLocal));
	const direction = scenario.aim === 'down' ? applyYaw(yaw, [0, -1, 0]) : applyYaw(yaw, [0, 0, 1]);
	return {
		mount,
		bodyPosition,
		bodyRotation: [0, yaw, 0],
		anchor,
		anchorLocal,
		focus,
		lightRotation: scenario.light.kind === 'spot' ? rotationForLightDirection(direction) : [0, 0, 0]
	};
}

export function modelEntity(
	scenario: Scenario,
	pose: ReturnType<typeof poses>,
	assetId = `probe-${scenario.candidate.slug}`,
	fixtureGlow?: { readonly emitterId: string }
): SceneModelEntity {
	return {
		kind: 'model',
		id: `probe-body-${scenario.candidate.id}`,
		name: `${scenario.candidate.label} body`,
		assetId,
		fallback: 'lamp',
		...(fixtureGlow === undefined ? {} : { fixtureGlow }),
		position: [...pose.bodyPosition],
		rotation: [...pose.bodyRotation]
	};
}

/** A test-owned receiver for the P6 patch witness, clear of the narrow Spot beam. */
export function p6Receiver(world: World, mount: [number, number, number]): ScenePrimitiveEntity {
	return { ...box('p6-receiver', 'P6 receiver', [0.5, 1.8, 0.5], [mount[0] - 1.2, 0.9, mount[2] - 0.4], 'plaster-painted'), castShadow: false };
}

/** The three P6 patch centres: painted lid, Wall and receiver top. */
export function p6PatchPoints(
	world: World,
	mount: [number, number, number]
): { lid: [number, number, number]; wall: [number, number, number]; receiver: [number, number, number] } {
	const wallZ = Math.min(...world.points.map((point) => point[1])) + world.wallThickness / 2 + 0.001;
	return {
		lid: [mount[0] + 0.25, mount[1] - 0.002, mount[2] + 0.25],
		wall: [mount[0], 1.8, wallZ],
		receiver: [mount[0] - 1.2, 1.801, mount[2] - 0.4]
	};
}

/** Fixed cameras: none of them depends on the emitter anchor. */
export function cameraFor(
	scenario: Scenario,
	pose: ReturnType<typeof poses>
): { position: [number, number, number]; target: [number, number, number]; fov: number } {
	const { world, candidate, view } = scenario;
	const kind = candidate.mount;
	if (view === 'p6') {
		return {
			position: [pose.mount[0] + 1.1, pose.mount[1] - 1.5, pose.mount[2] + 1.1],
			target: [pose.mount[0], pose.mount[1] - 0.55, pose.mount[2]],
			fov: 64
		};
	}
	if (view === 'close' || view === 'under') {
		const spec = view === 'close' ? world.closeOffset : world.underOffset;
		return { position: add(pose.focus, spec[kind]), target: [...pose.focus], fov: spec.fov };
	}
	const spec = view === 'range' ? world.range[kind] : world.room[kind];
	return { position: [...spec.position], target: [...spec.target], fov: spec.fov };
}
