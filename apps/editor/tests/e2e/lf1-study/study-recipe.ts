/**
 * LF1 · the Light & Form Study recipe.
 *
 * One deterministic builder from a fixed input set to an ordinary admitted
 * `ProjectEnvelope`. Nothing here is a production mechanism: the room comes from
 * the Layout planners, every Scene record is an ordinary entity the editor can
 * author, the lamp group is the curated fixture template, and the Camera and
 * Experience records are ordinary units. The seeder (`seed.ts`) saves the result
 * through the authenticated create-only Save path; nothing is served by a route.
 *
 * The recipe is rebuildable after any codec cut: it takes every version from the
 * owning codecs, and `STUDY_RECIPE_PINS` keeps the semantic ids, the original
 * image digest and the shipped model pins that a reviewer compares.
 */
import { createHash } from 'node:crypto';
import {
	createEmptyWallFirstLayoutDocument,
	planCreateWallFirstOpening,
	planWallChain,
	type LayoutDocumentFields,
} from '@portfolio/layout-core/wall';
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
import type {
	SceneArtworkEntity,
	SceneEntity,
	SceneFormEntity,
	SceneLightEntity,
	SceneModelEntity,
	ScenePrimitiveEntity,
	SceneSurfaceFinish,
} from '@portfolio/project-model/scene';
import { planUpdateLight } from '@portfolio/project-model/scene-planning';
import { skyFromPreset } from '@portfolio/project-model/units';
import {
	type CameraFreeSceneDocument,
	CAMERA_UNIT_FORMAT_VERSION,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	type CameraUnitPayload,
	type ExperienceUnitPayload,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { shippedModelResourceEntry } from '@portfolio/project-model/scene-planning';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';
import { CURATED_FIXTURES } from '../../../src/lib/content/fixtures';

export const STUDY_PROJECT_NAME = 'Light & Form';
export const STUDY_RECIPE_VERSION = 'lf1-study@1';

/** The one ordinary practical: a qualified catalogue fixture, ceiling mounted. */
export const STUDY_PRACTICAL_ASSET_ID = 'fixture-lantern-chandelier-01';

/** Stable semantic identities a journey and a reviewer address. */
export const STUDY_IDS = {
	room: 'lf1-room',
	window: 'lf1-window',
	door: 'lf1-door',
	cabinetBody: 'lf1-cabinet-body',
	cabinetTop: 'lf1-cabinet-top',
	cabinetFitting: 'lf1-cabinet-fitting',
	cabinetCluster: 'lf1-cabinet',
	plinth: 'lf1-plinth',
	sculpture: 'lf1-sculpture',
	sculptureCluster: 'lf1-sculpture-group',
	drape: 'lf1-drape',
	rail: 'lf1-rail',
	shutter: 'lf1-shutter',
	exterior: 'lf1-exterior-patch',
	artwork: 'lf1-artwork',
	lamp: 'lf1-practical',
	lampEmitter: 'lf1-practical-emitter',
	lampCluster: 'lf1-practical-group',
	views: { doorway: 'lf1-view-doorway', grazing: 'lf1-view-grazing', artwork: 'lf1-view-artwork' },
	experience: 'lf1-experience',
	presentation: 'lf1-presentation',
} as const;

/** Window geometry the journeys measure against. */
export const STUDY_WINDOW = { offset: 1, width: 1.4, height: 1.9, sillHeight: 0.55 } as const;
/** Shutter parked clear of the frame; closing it is a +/- move along the host. */
export const STUDY_SHUTTER = {
	size: { width: 1.6, height: 2.1, depth: 0.04 },
	open: [5.8, 1.5, 4.0] as [number, number, number],
	closed: [5.8, 1.5, 1.7] as [number, number, number],
} as const;

/** The saved Views: one pose each, shared by the recipe and the optics analysis. */
export const STUDY_VIEW_POSES = {
	doorway: { eye: [1.65, 1.55, 4.7], target: [4.6, 0.9, 1.5], fov: 50 },
	grazing: { eye: [3.4, 0.3, 3.7], target: [0.6, 0.62, 2.45], fov: 55 },
	artwork: { eye: [2.7, 1.6, 3.7], target: [2.35, 2.0, 0.4], fov: 52 },
} as const;

/** The Sky the Study is lit by; no exposure control is authored. */
export const STUDY_SKY = { preset: 'daylight', heading: 90 } as const;

/**
 * Disposable diagnostic variants. Each is the Study built again with exactly one
 * admitted source change; the saved Study (no variant) is never altered.
 * - `shutter-closed`: the Shutter entity placed at its closed position.
 * - `practical-zero`: the practical's Point emitter set to intensity 0 by the
 *   admitted light-update planner (its linked Glow follows the emitter).
 */
export type StudyVariant =
	| 'shutter-closed'
	| 'practical-zero'
	/** LF3: the same off-camera planar marker in red and neutral. */
	| 'screen-red'
	| 'screen-neutral';

/** The pinned, original, rights-cleared Artwork source (see README provenance). */
export const STUDY_ARTWORK = {
	name: 'Study in Ochre and Slate.png',
	widthMeters: 0.9,
	pixelWidth: 480,
	pixelHeight: 600,
} as const;

export type StudyRecipeInputs = {
	readonly projectId: string;
	/** The server-minted id of the uploaded original, verified by digest. */
	readonly artworkAssetId: string;
	/** Absent for the Study itself; a disposable diagnostic copy otherwise. */
	readonly variant?: StudyVariant;
};

/** Deterministic Layout identity: a readable nonce per operation. */
function capture(label: string) {
	return mintLayoutIdCapture(() => `lf1-study-${label}`);
}

function must<T extends { kind: string }>(plan: T, stage: string): Extract<T, { kind: 'success' }> {
	if (plan.kind !== 'success') {
		throw new Error(`LF1 recipe: ${stage} was refused: ${JSON.stringify(plan)}`);
	}
	return plan as Extract<T, { kind: 'success' }>;
}

function room(): { layout: LayoutDocumentFields; roomId: string; walls: readonly string[] } {
	const base = createEmptyWallFirstLayoutDocument();
	const levelId = base.levels[0]!.id;
	const chain = must(
		planWallChain({
			baseline: base,
			points: [
				[0, 0],
				[6, 0],
				[6, 5],
				[0, 5],
			],
			close: true,
			height: 3,
			capture: capture('room'),
			levelId,
		}),
		'6 × 5 room',
	);
	const window = must(
		planCreateWallFirstOpening(
			chain.document,
			{
				id: STUDY_IDS.window,
				wallId: chain.document.walls[1]!.id,
				kind: 'window',
				profile: 'rounded',
				...STUDY_WINDOW,
			},
			capture('window'),
			levelId,
		),
		'rounded window',
	);
	const door = must(
		planCreateWallFirstOpening(
			window.document,
			{
				id: STUDY_IDS.door,
				wallId: window.document.walls[2]!.id,
				kind: 'door',
				profile: 'rounded',
				offset: 3.9,
				width: 0.95,
				height: 2.2,
				sillHeight: 0,
			},
			capture('door'),
			levelId,
		),
		'rounded doorway',
	);
	const roomId = door.document.rooms[0]?.id;
	if (roomId === undefined) throw new Error('LF1 recipe: the room has no reconciled Room');
	return { layout: door.document, roomId, walls: door.document.walls.map((wall) => wall.id) };
}

function box(
	id: string,
	name: string,
	dimensions: { width: number; height: number; depth: number },
	materialId: ScenePrimitiveEntity['materialId'],
	position: [number, number, number],
	rotation: [number, number, number] = [0, 0, 0],
): ScenePrimitiveEntity {
	return {
		kind: 'primitive',
		primitive: 'box',
		id,
		name,
		dimensions,
		materialId,
		castShadow: true,
		receiveShadow: true,
		position,
		rotation,
	};
}

/** The single native, profile-extruded sculpture: a leaning, softened stele. */
function sculpture(): SceneFormEntity {
	const outline: [number, number, boolean][] = [
		[-0.12, 0, false],
		[0.12, 0, false],
		[0.13, 0.1, true],
		[0.06, 0.26, true],
		[0.1, 0.4, true],
		[0, 0.5, true],
		[-0.1, 0.38, true],
		[-0.06, 0.2, true],
		[-0.13, 0.08, true],
	];
	return {
		kind: 'form',
		id: STUDY_IDS.sculpture,
		name: 'Stele',
		position: [3.1, 0.9, 2.45],
		rotation: [0, 0, 0],
		materialId: 'stone-travertine',
		castShadow: true,
		receiveShadow: true,
		form: {
			generator: {
				kind: 'extrude',
				plane: 'elevation',
				extent: 0.16,
				outline: outline.map(([u, v, smooth], index) => ({ key: index + 1, u, v, smooth })),
				holes: [],
			},
			scale: [1, 1, 1],
			nextKey: outline.length + 1,
		},
	};
}

/** The practical, built from the curated fixture template exactly as placement does. */
function practical(): { model: SceneModelEntity; emitter: SceneLightEntity } {
	const fixture = CURATED_FIXTURES.find((candidate) => candidate.id === STUDY_PRACTICAL_ASSET_ID);
	if (fixture === undefined) throw new Error(`LF1 recipe: ${STUDY_PRACTICAL_ASSET_ID} is not curated`);
	const [bodyMember, emitterMember] = fixture.template.members;
	if (bodyMember?.kind !== 'model' || emitterMember?.kind !== 'light' || emitterMember.light !== 'point') {
		throw new Error('LF1 recipe: the curated fixture template changed shape');
	}
	const origin: [number, number, number] = [1.6, 3, 0.95];
	const at = (local: readonly number[]): [number, number, number] => [
		origin[0] + local[0]!,
		origin[1] + local[1]!,
		origin[2] + local[2]!,
	];
	return {
		model: {
			kind: 'model',
			id: STUDY_IDS.lamp,
			name: bodyMember.name,
			assetId: bodyMember.assetId,
			fallback: bodyMember.fallback,
			position: at(bodyMember.position),
			rotation: [0, 0, 0],
			scale: 1,
			fixtureGlow: { emitterId: STUDY_IDS.lampEmitter },
		},
		emitter: {
			kind: 'light',
			id: STUDY_IDS.lampEmitter,
			name: emitterMember.name,
			light: 'point',
			color: emitterMember.color,
			intensity: emitterMember.intensity,
			range: emitterMember.range,
			castShadow: emitterMember.castShadow,
			position: at(emitterMember.position),
			rotation: [0, 0, 0],
		},
	};
}

export type StudyRecipe = {
	readonly project: ProjectEnvelope;
	readonly roomId: string;
	readonly wallIds: readonly string[];
};

export async function buildStudyProject(input: StudyRecipeInputs): Promise<StudyRecipe> {
	const { layout, roomId, walls } = room();
	const lamp = practical();
	const artwork: SceneArtworkEntity = {
		kind: 'artwork',
		id: STUDY_IDS.artwork,
		name: 'Study in Ochre and Slate',
		source: {
			kind: 'image',
			assetId: input.artworkAssetId,
			pixelWidth: STUDY_ARTWORK.pixelWidth,
			pixelHeight: STUDY_ARTWORK.pixelHeight,
		},
		widthMeters: STUDY_ARTWORK.widthMeters,
		frame: { style: 'gallery', mat: true, color: 'walnut' },
		position: [3.1, 1.55, 0.11],
		rotation: [0, 0, 0],
	};
	const entities: SceneEntity[] = [
		// Low cabinet against the west wall: painted carcase, walnut veneer top, brass pull.
		box(STUDY_IDS.cabinetBody, 'Cabinet carcase', { width: 0.45, height: 0.7, depth: 1.5 }, 'plaster-painted', [0.4, 0.35, 2.5]),
		box(STUDY_IDS.cabinetTop, 'Cabinet top', { width: 0.5, height: 0.04, depth: 1.56 }, 'wood-walnut-veneer', [0.4, 0.72, 2.5]),
		{
			kind: 'primitive',
			primitive: 'cylinder',
			id: STUDY_IDS.cabinetFitting,
			name: 'Brass pull',
			dimensions: { radius: 0.012, height: 0.4 },
			materialId: 'metal-brass-satin',
			castShadow: true,
			receiveShadow: true,
			position: [0.65, 0.5, 2.5],
			rotation: [Math.PI / 2, 0, 0],
		},
		box(STUDY_IDS.plinth, 'Plinth', { width: 0.5, height: 0.9, depth: 0.5 }, 'plaster-painted', [3.1, 0.45, 2.45]),
		sculpture(),
		// A linen-covered plane on a brass rail is the honest drape substitute.
		{
			kind: 'primitive',
			primitive: 'plane',
			id: STUDY_IDS.drape,
			name: 'Linen drape',
			dimensions: { width: 1.5, height: 2.4 },
			materialId: 'textile-linen',
			castShadow: false,
			receiveShadow: true,
			position: [4.3, 1.5, 4.86],
			rotation: [0, Math.PI, 0],
		},
		{
			kind: 'primitive',
			primitive: 'cylinder',
			id: STUDY_IDS.rail,
			name: 'Drape rail',
			dimensions: { radius: 0.014, height: 1.7 },
			materialId: 'metal-brass-satin',
			castShadow: true,
			receiveShadow: true,
			position: [4.3, 2.72, 4.84],
			rotation: [0, 0, Math.PI / 2],
		},
		// The opaque shutter, parked clear of the frame; its pivot is its own centre.
		box(
			STUDY_IDS.shutter,
			'Shutter',
			{ width: STUDY_SHUTTER.size.depth, height: STUDY_SHUTTER.size.height, depth: STUDY_SHUTTER.size.width },
			'plaster-painted',
			[...(input.variant === 'shutter-closed' ? STUDY_SHUTTER.closed : STUDY_SHUTTER.open)],
		),
		// The exterior patch outside the window: a bright plane the opening looks onto.
		{
			kind: 'primitive',
			primitive: 'plane',
			id: STUDY_IDS.exterior,
			name: 'Exterior patch',
			dimensions: { width: 4, height: 3 },
			materialId: 'marble-light',
			castShadow: false,
			receiveShadow: false,
			position: [7.4, 1.5, 1.7],
			rotation: [0, -Math.PI / 2, 0],
		},
		// LF3: an off-camera planar marker on the south wall behind the Views. It
		// is visible only in the captured surroundings, so the metal reflection
		// carries a known red or neutral card at a known place.
		...(input.variant === 'screen-red' || input.variant === 'screen-neutral'
			? [
					{
						kind: 'primitive' as const,
						primitive: 'plane' as const,
						id: 'lf3-screen',
						name: input.variant === 'screen-red' ? 'Red screen' : 'Neutral screen',
						dimensions: { width: 4, height: 4 },
						materialId: (input.variant === 'screen-red'
							? 'masonry-brick-red'
							: 'plaster-painted') as ScenePrimitiveEntity['materialId'],
						castShadow: false,
						receiveShadow: true,
						// On the ceiling just above and behind the low grazing camera. It
						// is out of frame, but the floor in front reflects it directly and
						// the brass can see its edge.
						position: [2.5, 2.95, 3.2] as [number, number, number],
						rotation: [Math.PI / 2, 0, 0] as [number, number, number],
					},
				]
			: []),
		artwork,
		lamp.model,
		lamp.emitter,
	];
	const surfaceFinishes: SceneSurfaceFinish[] = [
		{ surface: { kind: 'room-floor', roomId }, finish: { materialId: 'wood-herringbone-parquet' } },
		{ surface: { kind: 'room-lid', roomId }, finish: { materialId: 'plaster-warm' } },
		...walls.flatMap((wallId) =>
			(['left', 'right'] as const).map((side) => ({
				surface: { kind: 'wall-side' as const, wallId, side },
				finish: { materialId: 'plaster-warm' as const },
			})),
		),
	];
	const catalogue = shippedModelResourceEntry(STUDY_PRACTICAL_ASSET_ID);
	if (catalogue === null) throw new Error(`LF1 recipe: ${STUDY_PRACTICAL_ASSET_ID} has no shipped pin`);
	const camera: CameraUnitPayload = {
		formatVersion: CAMERA_UNIT_FORMAT_VERSION,
		views: [
			{
				id: STUDY_IDS.views.doorway,
				label: 'Doorway',
				eye: [...STUDY_VIEW_POSES.doorway.eye],
				target: [...STUDY_VIEW_POSES.doorway.target],
				fov: STUDY_VIEW_POSES.doorway.fov,
				connectedViewIds: [],
			},
			{
				id: STUDY_IDS.views.grazing,
				label: 'Brass and parquet',
				eye: [...STUDY_VIEW_POSES.grazing.eye],
				target: [...STUDY_VIEW_POSES.grazing.target],
				fov: STUDY_VIEW_POSES.grazing.fov,
				connectedViewIds: [],
			},
			{
				id: STUDY_IDS.views.artwork,
				label: 'Artwork and lamp',
				eye: [...STUDY_VIEW_POSES.artwork.eye],
				target: [...STUDY_VIEW_POSES.artwork.target],
				fov: STUDY_VIEW_POSES.artwork.fov,
				connectedViewIds: [],
			},
		],
		connections: [],
	};
	const experience: ExperienceUnitPayload = {
		formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION,
		experiences: [
			{
				id: STUDY_IDS.experience,
				label: 'Light & Form',
				entryGuideId: null,
				welcome: null,
				presentations: [
					{
						id: STUDY_IDS.presentation,
						label: 'The Study',
						views: [
							{ viewId: STUDY_IDS.views.doorway },
							{ viewId: STUDY_IDS.views.grazing },
							{ viewId: STUDY_IDS.views.artwork },
						],
						subject: null,
						text: null,
						explorable: true,
					},
				],
				stops: [],
				guides: [],
				detours: [],
			},
		],
	};
	let scene = {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		materials: [],
		entities,
		surfaceFinishes,
		artworkLibrary: [
			{
				assetId: input.artworkAssetId,
				name: STUDY_ARTWORK.name,
				pixelWidth: STUDY_ARTWORK.pixelWidth,
				pixelHeight: STUDY_ARTWORK.pixelHeight,
			},
		],
		clusters: [
			{ id: STUDY_IDS.cabinetCluster, name: 'Cabinet', memberIds: [STUDY_IDS.cabinetBody, STUDY_IDS.cabinetTop, STUDY_IDS.cabinetFitting] },
			{ id: STUDY_IDS.sculptureCluster, name: 'Sculpture', memberIds: [STUDY_IDS.plinth, STUDY_IDS.sculpture] },
			{ id: STUDY_IDS.lampCluster, name: 'Lantern Chandelier 01', memberIds: [STUDY_IDS.lamp, STUDY_IDS.lampEmitter] },
		],
		environment: { sky: skyFromPreset(STUDY_SKY.preset, STUDY_SKY.heading) },
	} as CameraFreeSceneDocument;
	if (input.variant === 'practical-zero') {
		// The admitted light-update planner owns the edit; the linked Glow reads the emitter.
		const planned = planUpdateLight({
			context: { layout, scene, sourceContentId: 'lf1-study-variant' },
			entityId: STUDY_IDS.lampEmitter,
			update: { intensity: 0 },
		});
		if (planned.kind !== 'candidate') {
			throw new Error(`LF1 recipe: the zero-intensity practical was refused: ${JSON.stringify(planned)}`);
		}
		scene = planned.scene as CameraFreeSceneDocument;
	}
	const base = await createUnitProject({
		id: input.projectId,
		name: input.variant === undefined ? STUDY_PROJECT_NAME : `${STUDY_PROJECT_NAME} · diagnostic ${input.variant}`,
		layout,
		camera,
		experience,
		scene,
		resources: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources: [catalogue.resource] },
		dependencyLock: { formatVersion: 1, entries: [catalogue.lock] },
	});
	return { project: base, roomId, wallIds: walls };
}

/** The reproducible identity a reviewer attaches to the PR. */
export function studyRecipeIdentity(recipe: StudyRecipe, artworkAssetId: string): Record<string, unknown> {
	const scene = recipe.project.units.scene.data;
	// The server mints the Artwork asset id, so the portable digest masks it:
	// two seeds of one recipe version agree on it and differ only by that id.
	const portable = JSON.stringify(scene).split(artworkAssetId).join('<artwork-asset-id>');
	return {
		recipe: STUDY_RECIPE_VERSION,
		entityIds: scene.entities.map((entity) => entity.id),
		resourcePins: recipe.project.units.resources.data.resources.map((resource) => resource.id),
		lock: recipe.project.dependencyLock.entries.map((entry) => `${entry.domain}:${entry.subjectId}@${entry.contentRevision}`),
		sceneSha256: createHash('sha256').update(JSON.stringify(scene)).digest('hex'),
		portableSceneSha256: createHash('sha256').update(portable).digest('hex'),
	};
}
