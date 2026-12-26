/**
 * G4 Stage 6b WS0 · the representative exhibition World.
 *
 * Ordinary F2 source, authored through the production layout planners and
 * material admission path:
 * - three ground-level gallery rooms in a row (west, centre, east) with
 *   doorways and window openings;
 * - a low-sun geographic sky, room floor finishes, plinths, benches and warm
 *   fixtures;
 * - thin-pane glazing (`pbr-thin-pane/v1`) filling the window openings;
 * - polished metal PBR exhibits (a sphere, a wall mirror panel and a brass
 *   cylinder) with a resource-backed metallic-roughness material;
 * - refractive exhibits (a clear glass sphere and an amber glass block) with
 *   `optical-solid/v1` material resources;
 * - a framed Artwork laid flat between the brass cylinder and the glass orb: the
 *   one genuinely matte (Lambert, no interface) receiver. Every other receiver
 *   keeps an ordinary dielectric or metallic response.
 *
 * The `noDielectric` variant is the labelled matched control: the two optical
 * solids are removed while everything else stays the same, so the production
 * caustic admission path can be exercised against the dielectric-withheld
 * baseline. `localHour` produces a second accepted source for the real
 * epoch-change journey.
 *
 * The `matteCourt` variant is an open court whose every diffuse surface is
 * Lambert: one floor-covering Artwork under two polished metals and a clear
 * glass orb. No path from its view reaches a surface that needs the explicit-U
 * store, so the retained-Q field can be qualified there on its own. In the full
 * exhibition light also reaches the Artwork by way of glossy walls and floors.
 */
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { surfaceKey, type LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import {
	createEmptyWallFirstLayoutDocument,
	planCreateWallFirstOpening,
	planWallChain,
	type LayoutDocument,
	type LayoutRegion,
	type WallFirstOpeningIntent,
} from '@portfolio/layout-core/wall';
import {
	createViewportCameraState,
	evaluateViewport,
	inspectionPoseFromView,
	type ViewportEvaluation,
} from '@portfolio/camera-core/viewport';
import {
	RESOURCE_UNIT_FORMAT_VERSION,
	createEmptyUnitSceneDocument,
	geographicSkyFrom,
	prepareUnitRuntime,
	type CameraFreeSceneDocument,
	type CloudLayer,
	type FogVolume,
	type ProjectEnvelope,
	type UnitRuntimeReady,
} from '@portfolio/project-model/units';
import {
	DEFAULT_CRAFT_SURFACE_RECIPE,
	NEUTRAL_RECIPE,
	expectedMaterialLockCapability,
	readRecipeWithHash,
	type Recipe,
} from '@portfolio/project-model/materials';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';
import { grandHallLayout } from '../i2-qualification/hall';
import { HALL_EXHIBITION_POSES, hallExhibitionScene } from './hall-exhibition';
import { captureFor } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

export const EXHIBITION = {
	width: 14,
	depth: 9,
	height: 3.2,
	wallThickness: 0.22,
	partitionWestX: 4.6,
	partitionEastX: 9.4,
} as const;

export const EXHIBITION_IDS = {
	project: 'g4-stage-6b-exhibition',
	acceptedRevision: 'g4-stage-6b-1',
	level: 'ground',
	floorRegion: 'gallery-ground-floor',
	shell: 'gallery-shell',
	partitionWest: 'gallery-partition-west',
	partitionEast: 'gallery-partition-east',
	entities: {
		mirrorSphere: 'exhibit-mirror-sphere',
		brassForm: 'exhibit-brass-form',
		mirrorPanel: 'exhibit-mirror-panel',
		matteArtwork: 'exhibit-matte-artwork',
		glassOrb: 'exhibit-glass-orb',
		glassBlock: 'exhibit-glass-block',
		benchWest: 'gallery-bench-west',
		uFloorReceiver: 'exhibit-ws8-u-floor-receiver',
		benchCentre: 'gallery-bench-centre',
		plinthMirror: 'plinth-mirror',
		plinthOrb: 'plinth-glass-orb',
		plinthBrass: 'plinth-brass',
		plinthBlock: 'plinth-glass-block',
		colourWall: 'dynamic-colour-wall',
		neutralPanel: 'dynamic-neutral-panel',
		baffle: 'dynamic-baffle',
		lights: ['gallery-light-west', 'gallery-light-centre', 'gallery-light-east'] as const,
		panes: [
			'pane-north-west',
			'pane-north-centre',
			'pane-north-east',
			'pane-east',
			'pane-south',
		] as const,
	},
	materials: {
		glazing: 'finish-glazing',
		opticalClear: 'finish-optical-clear',
		opticalAmber: 'finish-optical-amber',
		mirror: 'finish-mirror-polished',
		caster: 'finish-ws2-caster',
		diffuse: 'finish-ws2-diffuse',
		uReceiver: 'finish-ws8-u-receiver',
		brass: 'finish-brass-polished',
		red: 'finish-dynamic-red',
		black: 'finish-dynamic-black',
		neutral: 'finish-dynamic-neutral',
	},
} as const;

/** Uniform opaque 4 × 3 sRGB 188 grey PNG (linear reflectance about 0.50). */
export const EXHIBITION_ARTWORK = {
	source: {
		kind: 'image',
		assetId: '00000000-0000-4000-8000-0000000006b0',
		pixelWidth: 4,
		pixelHeight: 3,
	},
	mime: 'image/png',
	base64: 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAADklEQVR42mPYgwQYcHIAA80acWYeyQkAAAAASUVORK5CYII=',
} as const;

export const EXHIBITION_SUN_HOUR = 8.2;
export const EXHIBITION_EDIT_SUN_HOUR = 9.6;
export const EXHIBITION_SKY_GAIN = 1.5;

/**
 * What every take of the `dynamic` variant is lit and shown with. A red wall stands in the light of the
 * centre fixture. Beside it a neutral panel faces the room, and a baffle keeps the fixture off it, so
 * what it shows has met another surface first. With `blackWall` the red is gone and all else is as it was.
 *
 * The exposure is held, so no edit of the light changes it. Nothing else is done to the picture: no
 * white balance (the display's white is D65, as are the renderer's primaries), no look and no grade.
 */
export const DYNAMIC_TAKE = {
	localHour: 8.2,
	/** Candela of each fixture. */
	fixture: 1600,
	exposureEV: -8.5,
	whiteBalance: 'none (D65)',
	grade: 'none',
} as const;
export const EXHIBITION_CLOUDS: CloudLayer = {
	base: 1200,
	top: 2600,
	coverage: 0.45,
	opticalDepth: 5,
	seed: 7,
	originX: 0,
	originZ: 0,
	phaseX: 0,
	phaseZ: 0,
	precipitation: 0.2,
};
export const EXHIBITION_FOG: readonly FogVolume[] = [
	{
		id: 'gallery-fog',
		center: [7, 1.5, 4.5],
		halfSize: [6, 1.5, 4],
		yaw: 0,
		density: 0.03,
		albedo: [0.9, 0.9, 0.9],
		g: 0.6,
	},
];

export type ExhibitionWorldOptions = {
	readonly variant?: ExhibitionVariant;
	readonly localHour?: number;
	readonly revisionId?: string;
	readonly compact?: boolean;
	/** How many galleries stand apart from each other, four in a row. All but the first have `-gn` after each id. */
	readonly galleries?: number;
	readonly preview?: boolean;
	/** Linear gain on the disc-free sky (`artistic.skyTint`, channels in [0, 4]). */
	readonly skyGain?: number;
	/** Gain on the centre gallery fixture. */
	readonly lampGain?: number;
	/** The fixtures cast shadows. */
	readonly lampShadows?: boolean;
	readonly clouds?: CloudLayer;
	readonly fog?: readonly FogVolume[];
	/** WS8 dielectric medium-edit journey: changed amber transmittance and Cauchy coefficients. */
	readonly mediumEdit?: boolean;
	/** The coloured wall of the `dynamic` variant is black: a control without its bounced colour. */
	readonly blackWall?: boolean;
	/** A tall white screen stands free in the centre gallery. */
	readonly screen?: boolean;
	/** A glowing panel hangs in the centre gallery, and lights it that many times as strongly. */
	readonly panel?: number;
	/** The floor of the centre gallery is of light marble, and the plinth under the glass orb of dark wood. */
	readonly paint?: boolean;
	/** One object that stands somewhere else, by so many metres, is turned, or has other sides. */
	readonly moved?: {
		readonly id: string;
		readonly by?: readonly [number, number, number];
		readonly turn?: readonly [number, number, number];
		/** How many times as large each of its measures is. */
		readonly size?: Readonly<Record<string, number>>;
	};
};

type Vec2 = [number, number];
type Vec3 = [number, number, number];
const GALLERY_STEP = { x: EXHIBITION.width + 6, z: EXHIBITION.depth + 6 } as const;
const galleryAt = (n: number): Vec2 => [(n % 4) * GALLERY_STEP.x, Math.floor(n / 4) * GALLERY_STEP.z];
const inGallery = (id: string, n: number) => (n ? `${id}-g${n}` : id);
const box = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
	[x0, z0],
	[x1, z0],
	[x1, z1],
	[x0, z1],
];

function must<T extends { kind: string }>(
	plan: T,
	what: string,
): Extract<T, { kind: 'success' | 'planned' }> {
	if (plan.kind !== 'success' && plan.kind !== 'planned')
		throw new Error(`Exhibition: ${what} refused ${JSON.stringify(plan).slice(0, 600)}`);
	return plan as Extract<T, { kind: 'success' | 'planned' }>;
}

function chain(
	doc: LayoutDocument,
	levelId: string,
	id: string,
	points: Vec2[],
	height: number,
	close: boolean,
	snaps?: { pointIndex: number; wallId: string }[],
): LayoutDocument {
	return must(
		planWallChain({
			baseline: doc,
			levelId,
			points,
			height,
			close,
			capture: captureFor(id),
			endpointHostSnaps: snaps,
		}),
		id,
	).document;
}

function region(
	id: string,
	levelId: string,
	role: LayoutRegion['role'],
	elevation: number,
	thickness: number,
	points: Vec2[],
): LayoutRegion {
	return {
		id,
		levelId,
		role,
		elevation,
		thickness,
		footprint: { kind: 'polygon', points },
		form: { kind: 'flat' },
		intendedGaps: [],
	};
}

/** The Wall whose straight run lies on `axis = at` and spans `along`. */
export function wallOn(doc: LayoutDocument, levelId: string, axis: 0 | 1, at: number, along: number): string {
	const point = (id: string) => doc.junctions.find((junction) => junction.id === id)!.point;
	const wall = doc.walls.find((candidate) => {
		if (candidate.levelId !== levelId) return false;
		const a = point(candidate.startJunctionId);
		const b = point(candidate.endJunctionId);
		const other = 1 - axis;
		return (
			Math.abs(a[axis] - at) < 1e-6 &&
			Math.abs(b[axis] - at) < 1e-6 &&
			Math.min(a[other], b[other]) < along &&
			Math.max(a[other], b[other]) > along
		);
	});
	if (!wall) throw new Error(`Exhibition: no ${levelId} wall on ${'xz'[axis]} = ${at} through ${along}`);
	return wall.id;
}

function offsetOn(doc: LayoutDocument, wallId: string, along: number, width: number): number {
	const wall = doc.walls.find(({ id }) => id === wallId)!;
	const a = doc.junctions.find(({ id }) => id === wall.startJunctionId)!.point;
	const b = doc.junctions.find(({ id }) => id === wall.endJunctionId)!.point;
	const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
	const alongZ = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]);
	const t = alongZ ? (along - a[1]) / (b[1] - a[1]) : (along - a[0]) / (b[0] - a[0]);
	return t * length - width / 2;
}

function opening(
	doc: LayoutDocument,
	levelId: string,
	id: string,
	axis: 0 | 1,
	at: number,
	along: number,
	intent: Omit<WallFirstOpeningIntent, 'wallId' | 'offset'> & { width: number },
): LayoutDocument {
	const wallId = wallOn(doc, levelId, axis, at, along);
	const offset = offsetOn(doc, wallId, along, intent.width);
	return must(
		planCreateWallFirstOpening(doc, { ...intent, wallId, offset, id }, captureFor(id), levelId),
		id,
	).document;
}

/** The garden-gallery openings; glazing panes are placed to fill the windows. */
export const EXHIBITION_OPENINGS = {
	northWest: { kind: 'window', axis: 1, at: 0, along: 2.3, width: 1.9, height: 1.5, sillHeight: 0.95 },
	northCentre: { kind: 'window', axis: 1, at: 0, along: 7.0, width: 2.2, height: 1.5, sillHeight: 0.95 },
	northEast: { kind: 'window', axis: 1, at: 0, along: 11.7, width: 1.9, height: 1.5, sillHeight: 0.95 },
	south: { kind: 'window', axis: 1, at: 9, along: 7.0, width: 1.8, height: 1.4, sillHeight: 1.05 },
	east: { kind: 'window', axis: 0, at: 14, along: 4.5, width: 2.6, height: 1.8, sillHeight: 0.85 },
	doorWest: { kind: 'door', axis: 0, at: 4.6, along: 4.5, width: 1.3, height: 2.25, sillHeight: 0 },
	doorEast: { kind: 'door', axis: 0, at: 9.4, along: 4.5, width: 1.3, height: 2.25, sillHeight: 0 },
} as const;

/** Compact single-room WS2 scene: open-top 6 m x 6 m diffuse shell, no openings. */
export const EXHIBITION_WS2 = { width: 6, depth: 6, height: 3 } as const;

/** The accepted exhibition Layout document: three ground-level rooms in a row. */
export function exhibitionLayout(options: { compact?: boolean; galleries?: number } = {}): LayoutDocument {
	if (options.compact) {
		const { width: W, depth: D } = EXHIBITION_WS2;
		const doc: LayoutDocument = {
			...createEmptyWallFirstLayoutDocument(),
			levels: [{ id: EXHIBITION_IDS.level, name: 'Ground', elevation: 0 }],
			regions: [region(EXHIBITION_IDS.floorRegion, EXHIBITION_IDS.level, 'floor', 0, 0.3, box(0, 0, W, D))],
		};
		const compiled = compileWallFirstLayoutGeometry(doc);
		if ((compiled.issues ?? []).length > 0) {
			throw new Error(`Exhibition compact: compile issues ${JSON.stringify(compiled.issues).slice(0, 800)}`);
		}
		return doc;
	}
	const { width: W, depth: D, height: H, partitionWestX: PW, partitionEastX: PE } = EXHIBITION;
	let doc: LayoutDocument = {
		...createEmptyWallFirstLayoutDocument(),
		levels: [{ id: EXHIBITION_IDS.level, name: 'Ground', elevation: 0 }],
	};
	const regions: LayoutRegion[] = [];
	for (let n = 0; n < (options.galleries ?? 1); n++) {
		const [x, z] = galleryAt(n);
		const id = (name: string) => inGallery(name, n);
		const { level } = EXHIBITION_IDS;
		doc = chain(doc, level, id(EXHIBITION_IDS.shell), box(x, z, x + W, z + D), H, true);
		for (const [name, at] of [
			[EXHIBITION_IDS.partitionWest, x + PW],
			[EXHIBITION_IDS.partitionEast, x + PE],
		] as const)
			doc = chain(doc, level, id(name), [[at, z], [at, z + D]], H, false, [
				{ pointIndex: 0, wallId: wallOn(doc, level, 1, z, at) },
				{ pointIndex: 1, wallId: wallOn(doc, level, 1, z + D, at) },
			]);
		for (const [name, spec] of Object.entries(EXHIBITION_OPENINGS)) {
			const [at, along] = spec.axis === 0 ? [x + spec.at, z + spec.along] : [z + spec.at, x + spec.along];
			doc = opening(doc, level, id(`gallery-${name}`), spec.axis, at, along, {
				kind: spec.kind,
				width: spec.width,
				height: spec.height,
				sillHeight: spec.sillHeight,
			});
		}
		regions.push(region(id(EXHIBITION_IDS.floorRegion), level, 'floor', 0, 0.3, box(x, z, x + W, z + D)));
	}
	doc = { ...doc, regions };
	const compiled = compileWallFirstLayoutGeometry(doc);
	if ((compiled.issues ?? []).length > 0) {
		throw new Error(`Exhibition: compile issues ${JSON.stringify(compiled.issues).slice(0, 800)}`);
	}
	return doc;
}

export type ExhibitionMaterialHashes = {
	readonly glazing: string;
	readonly opticalClear: string;
	readonly opticalAmber: string;
	readonly mirror: string;
	readonly caster: string;
	readonly diffuse: string;
	readonly uReceiver: string;
	readonly brass: string;
	readonly red: string;
	readonly black: string;
	readonly neutral: string;
};

export type ExhibitionRecipes = {
	readonly glazing: Recipe;
	readonly opticalClear: Recipe;
	readonly opticalAmber: Recipe;
	readonly mirror: Recipe;
	readonly caster: Recipe;
	readonly diffuse: Recipe;
	readonly uReceiver: Recipe;
	readonly brass: Recipe;
	readonly red: Recipe;
	readonly black: Recipe;
	readonly neutral: Recipe;
};

async function readExhibitionRecipe(name: string, input: unknown): Promise<{ recipe: Recipe; hash: string }> {
	const result = await readRecipeWithHash(input);
	if (!result.success) {
		throw new Error(`Exhibition: material ${name} refused ${JSON.stringify(result).slice(0, 600)}`);
	}
	return { recipe: result.recipe, hash: result.hash };
}

export async function exhibitionMaterials(
	options: Pick<ExhibitionWorldOptions, 'mediumEdit'> = {},
): Promise<{
	readonly recipes: ExhibitionRecipes;
	readonly hashes: ExhibitionMaterialHashes;
}> {
	const glazing = await readExhibitionRecipe('glazing', {
		profile: 'pbr-thin-pane/v1',
		color: '#a9d6ea',
		roughness: 0.04,
	});
	const opticalClear = await readExhibitionRecipe('opticalClear', {
		profile: 'optical-solid/v1',
		transmittance: [0.93, 0.98, 0.96],
		distance: 0.6,
		refraction: { kind: 'constant', ior: 1.52 },
		roughness: 0.02,
	});
	const opticalAmber = await readExhibitionRecipe('opticalAmber', {
		profile: 'optical-solid/v1',
		transmittance: options.mediumEdit ? [0.91, 0.6, 0.25] : [0.96, 0.72, 0.36],
		distance: options.mediumEdit ? 0.95 : 0.8,
		refraction: options.mediumEdit
			? { kind: 'cauchy', a: 1.56, b: 0.013, unit: 'micrometre' }
			: { kind: 'cauchy', a: 1.49, b: 0.008, unit: 'micrometre' },
		roughness: options.mediumEdit ? 0.05 : 0.03,
	});
	// Dark-metal F0 values: linear base colour stays low enough that the current
	// opaque passivity guard (which accounts base colour plus specular) admits
	// forward transport. They remain metallic and reflective.
	const mirror = await readExhibitionRecipe('mirror', {
		...NEUTRAL_RECIPE,
		color: '#9a9894',
		roughness: 0.03,
		metalness: 1,
	});
	const brass = await readExhibitionRecipe('brass', {
		...NEUTRAL_RECIPE,
		color: '#a37f3d',
		roughness: 0.05,
		metalness: 1,
	});
	const caster = await readExhibitionRecipe('caster', {
		...DEFAULT_CRAFT_SURFACE_RECIPE,
		substrate: { kind: 'ceramic', color: [0.2, 0.19, 0.18], ior: 2 },
		roughness: 0.03,
		anisotropy: 0,
	});
	const diffuse = await readExhibitionRecipe('diffuse', {
		...NEUTRAL_RECIPE,
		color: '#c8c0b2',
		roughness: 0.85,
		metalness: 0,
	});
	// WS8 accepted U receiver: coated ceramic (coupled-dielectric-diffuse family).
	const uReceiver = await readExhibitionRecipe('uReceiver', {
		...DEFAULT_CRAFT_SURFACE_RECIPE,
		substrate: { kind: 'ceramic', color: [0.46, 0.36, 0.27], ior: 1.5 },
		roughness: 0.38,
		anisotropy: 0,
		coat: { weight: 0.6, roughness: 0.14 },
	});
	const matte = (name: string, color: string) =>
		readExhibitionRecipe(name, { ...NEUTRAL_RECIPE, color, roughness: 0.9, metalness: 0 });
	const red = await matte('red', '#c2301f');
	const black = await matte('black', '#0a0a0a');
	const neutral = await matte('neutral', '#dcdcdc');
	return {
		recipes: {
			red: red.recipe,
			black: black.recipe,
			neutral: neutral.recipe,
			glazing: glazing.recipe,
			opticalClear: opticalClear.recipe,
			opticalAmber: opticalAmber.recipe,
			mirror: mirror.recipe,
			caster: caster.recipe,
			diffuse: diffuse.recipe,
			uReceiver: uReceiver.recipe,
			brass: brass.recipe,
		},
		hashes: {
			red: red.hash,
			black: black.hash,
			neutral: neutral.hash,
			glazing: glazing.hash,
			opticalClear: opticalClear.hash,
			opticalAmber: opticalAmber.hash,
			mirror: mirror.hash,
			caster: caster.hash,
			diffuse: diffuse.hash,
			uReceiver: uReceiver.hash,
			brass: brass.hash,
		},
	};
}

export const exhibitionInstant = (localHour: number) => ({
	utcSeconds: Math.round(Date.UTC(2025, 5, 21, 4) / 1000 + localHour * 3600),
	offsetMinutes: -240,
});

function exhibitionSky(
	localHour: number,
	options: Pick<ExhibitionWorldOptions, 'skyGain' | 'clouds'> = {},
) {
	return geographicSkyFrom({
		site: { latitude: 43, longitude: -79, elevation: 70, northBearing: 0 },
		instant: exhibitionInstant(localHour),
		...(options.clouds ? { clouds: options.clouds } : {}),
		...(options.skyGain === undefined
			? {}
			: {
					artistic: {
						skyTint: [options.skyGain, options.skyGain, options.skyGain] as const,
					},
				}),
	});
}

/**
 * A glazing pane is a zero-thickness planar sheet: the shared pane admission
 * refuses a closed box (`pane-nonplanar` / `pane-thick`), and a refused pane
 * makes every path that crosses it uncertain. WS1f root-caused the 85.8% G3
 * withholding on the exhibition to the original 12 mm box glazing.
 */
const paneEntity = (
	id: string,
	name: string,
	position: Vec3,
	dimensions: { width: number; height: number; rotationY?: number },
) => ({
	kind: 'primitive' as const,
	primitive: 'plane' as const,
	id,
	name,
	position,
	rotation: [0, dimensions.rotationY ?? 0, 0] as Vec3,
	dimensions: { width: dimensions.width, height: dimensions.height },
	materialId: 'tile-ceramic-white' as const,
	materialInstanceId: EXHIBITION_IDS.materials.glazing,
	castShadow: false,
	receiveShadow: false,
});

/** Paint the visible floors; each room's floor gets its own finish. */
function exhibitionFloorFinishes(layout: LayoutDocument, paint = false) {
	const compiled = compileWallFirstLayoutGeometry(layout).geometry;
	const roomFinish = (centerX: number) =>
		centerX < EXHIBITION.partitionWestX
			? 'marble-light'
			: centerX < EXHIBITION.partitionEastX
				? paint
					? 'marble-light'
					: 'wood-walnut-veneer'
				: 'stone-travertine';
	const surfaces: { surface: { kind: 'region-face'; regionId: string; face: 'top' } | { kind: 'room-floor'; roomId: string }; finish: { materialId: 'marble-light' | 'wood-walnut-veneer' | 'stone-travertine' } }[] = [
		{
			surface: { kind: 'region-face', regionId: EXHIBITION_IDS.floorRegion, face: 'top' },
			finish: { materialId: 'stone-travertine' },
		},
	];
	for (const { id } of layout.regions ?? [])
		if (id !== EXHIBITION_IDS.floorRegion)
			surfaces.push({ surface: { kind: 'region-face', regionId: id, face: 'top' }, finish: { materialId: 'stone-travertine' } });
	if (compiled) {
		for (const room of compiled.rooms) {
			const centerX = ((room.bounds2.min[0] + room.bounds2.max[0]) / 2) % GALLERY_STEP.x;
			surfaces.push({
				surface: { kind: 'room-floor', roomId: room.roomId },
				finish: { materialId: roomFinish(centerX) },
			});
		}
	}
	const key = ({ surface }: { surface: LayoutSurfaceRef }) => surfaceKey(surface);
	return surfaces.sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

export type ExhibitionVariant =
	| 'full'
	| 'noDielectric'
	| 'ws2'
	| 'matteCourt'
	| 'ws8U'
	| 'ws8Dielectric'
	/** The gallery in bright light, for things that move: see `DYNAMIC_TAKE`. */
	| 'dynamic'
	/** The Grand Hall instead of the gallery. */
	| 'hall';

/** The exhibition Scene for the admitted materials and selected variant. */
export function exhibitionScene(
	layout: LayoutDocument,
	hashes: ExhibitionMaterialHashes,
	options: ExhibitionWorldOptions = {},
): CameraFreeSceneDocument {
	const variant = options.variant ?? 'full';
	const ids = EXHIBITION_IDS.entities;
	const rotate = (y: number): Vec3 => [0, y, 0];
	const dynamic = variant === 'dynamic';
	const fixture = dynamic ? DYNAMIC_TAKE.fixture : 160;
	const board = (id: string, name: string, position: Vec3, size: Vec3, finish: string) => ({
		kind: 'primitive' as const,
		primitive: 'box' as const,
		id,
		name,
		dimensions: { width: size[0], height: size[1], depth: size[2] },
		position,
		rotation: rotate(0),
		materialId: 'plaster-warm' as const,
		materialInstanceId: finish,
		castShadow: true,
		receiveShadow: true,
	});
	const { red, black, neutral } = EXHIBITION_IDS.materials;
	const entities = [
		...(dynamic
			? [
					board(ids.colourWall, 'Coloured wall', [4.79, 1.15, 2.45], [0.08, 2.3, 2.5], options.blackWall ? black : red),
					board(ids.neutralPanel, 'Neutral panel', [5.4, 0.85, 1.26], [1, 1.7, 0.08], neutral),
					board(ids.baffle, 'Baffle', [5.8, 1, 2.2], [1.1, 2, 0.08], neutral),
				]
			: []),
		// Plinths and benches.
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.plinthMirror,
			name: 'Plinth · polished mirror sphere',
			dimensions: { width: 0.95, height: 0.84, depth: 0.95 },
			position: [2.1, 0.42, 2.9] as Vec3,
			rotation: rotate(0),
			materialId: 'stone-travertine' as const,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.plinthOrb,
			name: 'Plinth · glass orb',
			dimensions: { width: 0.95, height: 0.84, depth: 0.95 },
			position: [6.2, 0.42, 4.7] as Vec3,
			rotation: rotate(0),
			materialId: options.paint ? ('wood-walnut-veneer' as const) : ('plaster-warm' as const),
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.plinthBrass,
			name: 'Plinth · brass cylinder',
			dimensions: { width: 0.8, height: 0.6, depth: 0.8 },
			position: [7.9, 0.3, 2.1] as Vec3,
			rotation: rotate(0),
			materialId: 'stone-travertine' as const,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.plinthBlock,
			name: 'Plinth · amber glass block',
			dimensions: { width: 0.9, height: 0.6, depth: 0.9 },
			position: [11.4, 0.3, 4.4] as Vec3,
			rotation: rotate(0),
			materialId: 'plaster-warm' as const,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.benchWest,
			name: 'Bench · west gallery',
			dimensions: { width: 1.9, height: 0.44, depth: 0.55 },
			position: [2.3, 0.22, 7.4] as Vec3,
			rotation: rotate(0),
			materialId: 'wood-walnut-veneer' as const,
			castShadow: true,
			receiveShadow: true,
		},
		...(options.screen
			? [
					{
						kind: 'primitive' as const,
						primitive: 'box' as const,
						id: 'gallery-screen',
						name: 'Screen · centre gallery',
						dimensions: { width: 2.2, height: 2.2, depth: 0.12 },
						position: [7.3, 1.1, 6.1] as Vec3,
						rotation: rotate(0),
						materialId: 'plaster-warm' as const,
						castShadow: true,
						receiveShadow: true,
					},
				]
			: []),
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.benchCentre,
			name: 'Bench · centre gallery',
			dimensions: { width: 1.9, height: 0.44, depth: 0.55 },
			position: [7.2, 0.22, 7.4] as Vec3,
			rotation: rotate(0),
			materialId: 'wood-walnut-veneer' as const,
			castShadow: true,
			receiveShadow: true,
		},
		// Reflective exhibits: polished metal PBR material resource.
		{
			kind: 'primitive' as const,
			primitive: 'sphere' as const,
			id: ids.mirrorSphere,
			name: 'Exhibit · polished mirror sphere',
			dimensions: { radius: 0.38 },
			position: [2.1, 1.23, 2.9] as Vec3,
			rotation: rotate(0),
			materialId: 'metal-stainless-satin' as const,
			materialInstanceId: EXHIBITION_IDS.materials.mirror,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'cylinder' as const,
			id: ids.brassForm,
			name: 'Exhibit · polished brass cylinder',
			dimensions: { radius: 0.28, height: 0.72 },
			position: [7.9, 0.96, 2.1] as Vec3,
			rotation: rotate(0.35),
			materialId: 'metal-brass-satin' as const,
			materialInstanceId: EXHIBITION_IDS.materials.brass,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.mirrorPanel,
			name: 'Exhibit · polished wall mirror',
			dimensions: { width: 0.05, height: 1.5, depth: 1.0 },
			position: [13.84, 1.65, 2.7] as Vec3,
			rotation: rotate(0),
			materialId: 'metal-stainless-satin' as const,
			materialInstanceId: EXHIBITION_IDS.materials.mirror,
			castShadow: false,
			receiveShadow: false,
		},
		// Matte receiver: the production Artwork body draws Lambert materials.
		{
			kind: 'artwork' as const,
			id: ids.matteArtwork,
			name: 'Exhibit · matte floor study',
			source: EXHIBITION_ARTWORK.source,
			widthMeters: 1.2,
			frame: { style: 'thin', mat: true, color: 'ivory' } as const,
			position: [7.5, 0.04, 3.35] as Vec3,
			rotation: [-Math.PI / 2, 0, 0] as Vec3,
		},
		// Refractive exhibits: optical-solid/v1 material resources (dielectric).
		{
			kind: 'primitive' as const,
			primitive: 'sphere' as const,
			id: ids.glassOrb,
			name: 'Exhibit · clear optical glass orb',
			dimensions: { radius: 0.34 },
			position: [6.2, 1.2, 4.7] as Vec3,
			rotation: rotate(0),
			materialId: 'marble-light' as const,
			materialInstanceId: EXHIBITION_IDS.materials.opticalClear,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.glassBlock,
			name: 'Exhibit · amber optical glass block',
			dimensions: { width: 0.5, height: 0.8, depth: 0.42 },
			position: [11.4, 1.0, 4.4] as Vec3,
			rotation: rotate(0.18),
			materialId: 'marble-light' as const,
			materialInstanceId: EXHIBITION_IDS.materials.opticalAmber,
			castShadow: true,
			receiveShadow: true,
		},
		// Thin-pane glazing filling each window opening.
		paneEntity(ids.panes[0], 'Glazing · north-west window', [2.3, 1.7, 0], {
			width: 1.9,
			height: 1.5,
		}),
		paneEntity(ids.panes[1], 'Glazing · north-centre window', [7.0, 1.7, 0], {
			width: 2.2,
			height: 1.5,
		}),
		paneEntity(ids.panes[2], 'Glazing · north-east window', [11.7, 1.7, 0], {
			width: 1.9,
			height: 1.5,
		}),
		paneEntity(ids.panes[3], 'Glazing · east window', [14, 1.75, 4.5], {
			width: 2.6,
			height: 1.8,
			rotationY: Math.PI / 2,
		}),
		paneEntity(ids.panes[4], 'Glazing · south window', [7.0, 1.75, 9], {
			width: 1.8,
			height: 1.4,
		}),
		// Warm fixtures.
		{
			kind: 'light' as const,
			light: 'point' as const,
			id: ids.lights[0],
			name: 'West gallery fixture',
			color: '#ffd9a8',
			intensity: fixture,
			range: 10,
			castShadow: options.lampShadows ?? false,
			position: [2.3, 2.9, 7.2] as Vec3,
			rotation: rotate(0),
		},
		{
			kind: 'light' as const,
			light: 'point' as const,
			id: ids.lights[1],
			name: 'Centre gallery fixture',
			color: '#ffd9a8',
			intensity: fixture * (options.lampGain ?? 1),
			range: 10,
			castShadow: options.lampShadows ?? false,
			position: [7.0, 2.9, 6.8] as Vec3,
			rotation: rotate(0),
		},
		{
			kind: 'light' as const,
			light: 'point' as const,
			id: ids.lights[2],
			name: 'East gallery fixture',
			color: '#ffd9a8',
			intensity: fixture,
			range: 10,
			castShadow: options.lampShadows ?? false,
			position: [11.6, 2.9, 2.4] as Vec3,
			rotation: rotate(0),
		},
		...(options.panel
			? [
					{
						kind: 'light' as const,
						light: 'area' as const,
						id: 'gallery-panel',
						name: 'Panel · centre gallery',
						color: '#fff4e0',
						width: 1.6,
						height: 0.5,
						flux: { unit: 'lm' as const, value: 6000 * options.panel },
						castShadow: true,
						position: [7, 2.6, 5.6] as Vec3,
						rotation: [-Math.PI / 2, 0, 0] as Vec3,
					},
				]
			: []),
	];
	const dielectricIds = new Set<string>([ids.glassOrb, ids.glassBlock]);
	const ws2 = variant === 'ws2';
	const ws8U = variant === 'ws8U';
	const ws8Dielectric = variant === 'ws8Dielectric';
	const compact = ws2 || ws8U || ws8Dielectric;
	const hidden =
		compact
			? new Set<string>([...dielectricIds, ...ids.panes])
			: variant === 'noDielectric'
				? dielectricIds
				: new Set<string>();
	const visible = entities.filter((entity) => !hidden.has(entity.id) && !(compact && entity.kind === 'light'));
	const court = variant === 'matteCourt';
	const courtEntities = [
		{
			kind: 'artwork' as const,
			id: ids.matteArtwork,
			name: 'Court · matte floor study',
			source: EXHIBITION_ARTWORK.source,
			// 9 m x 6.75 m: hides the whole 6 m x 6 m slab, whose finish is glossy.
			widthMeters: 9,
			frame: { style: 'thin', mat: true, color: 'ivory' } as const,
			position: [3, 0.04, 3] as Vec3,
			rotation: [-Math.PI / 2, 0, 0] as Vec3,
		},
		{
			kind: 'primitive' as const,
			primitive: 'sphere' as const,
			id: ids.mirrorSphere,
			name: 'Court · polished mirror sphere',
			dimensions: { radius: 0.38 },
			position: [3.4, 0.5, 2.4] as Vec3,
			rotation: rotate(0),
			materialId: 'metal-stainless-satin' as const,
			materialInstanceId: EXHIBITION_IDS.materials.mirror,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: ids.mirrorPanel,
			name: 'Court · polished standing mirror',
			dimensions: { width: 0.05, height: 1.5, depth: 1.0 },
			position: [1.6, 0.85, 3.2] as Vec3,
			rotation: rotate(0),
			materialId: 'metal-stainless-satin' as const,
			materialInstanceId: EXHIBITION_IDS.materials.mirror,
			castShadow: true,
			receiveShadow: true,
		},
		{
			kind: 'primitive' as const,
			primitive: 'sphere' as const,
			id: ids.glassOrb,
			name: 'Court · clear optical glass orb',
			dimensions: { radius: 0.34 },
			position: [3.2, 0.46, 3.7] as Vec3,
			rotation: rotate(0),
			materialId: 'marble-light' as const,
			materialInstanceId: EXHIBITION_IDS.materials.opticalClear,
			castShadow: true,
			receiveShadow: true,
		},
	];
	const ws2Entities = court ? courtEntities : compact
		? [
				{
					kind: 'primitive' as const,
					primitive: 'plane' as const,
					id: ids.mirrorSphere,
					name:
						ws8U
							? 'Exhibit · mirror caster plane'
							: ws8Dielectric
								? 'Exhibit · mirror caster plane'
								: 'Exhibit · high-index caster plane',
					dimensions: { width: 1.2, height: 1.2 },
					position: [4.2, 1.2, 3.0] as Vec3,
					rotation: rotate(Math.PI / 2),
					materialId: 'tile-ceramic-white' as const,
					materialInstanceId: ws8U || ws8Dielectric ? EXHIBITION_IDS.materials.mirror : EXHIBITION_IDS.materials.caster,
					castShadow: true,
					receiveShadow: true,
				},
				...(ws8Dielectric
					? [
							{
								kind: 'primitive' as const,
								primitive: 'box' as const,
								id: ids.glassBlock,
								name: 'Exhibit · amber Cauchy glass block',
								dimensions: { width: 0.5, height: 0.8, depth: 0.42 },
								position: [3.2, 0.75, 2.6] as Vec3,
								rotation: rotate(0.18),
								materialId: 'marble-light' as const,
								materialInstanceId: EXHIBITION_IDS.materials.opticalAmber,
								castShadow: true,
								receiveShadow: true,
							},
						]
					: []),
				...(ws8U
					? [
							{
								kind: 'primitive' as const,
								primitive: 'plane' as const,
								id: ids.uFloorReceiver,
								name: 'Accepted U receiver · floor',
								dimensions: { width: 5.4, height: 5.4 },
								position: [3, 0.06, 3.1] as Vec3,
								rotation: [-Math.PI / 2, 0, 0] as Vec3,
								materialId: 'plaster-warm' as const,
								materialInstanceId: EXHIBITION_IDS.materials.uReceiver,
								castShadow: false,
								receiveShadow: true,
							},
						]
					: []),
				{
					kind: 'primitive' as const,
					primitive: 'plane' as const,
					id: ids.mirrorPanel,
					name: ws8U ? 'Accepted U receiver · north wall' : 'Diffuse north wall',
					dimensions: { width: 6, height: 3 },
					position: [3, 1.5, 0.3] as Vec3,
					rotation: rotate(0),
					materialId: 'plaster-warm' as const,
					materialInstanceId: ws8U ? EXHIBITION_IDS.materials.uReceiver : EXHIBITION_IDS.materials.diffuse,
					castShadow: true,
					receiveShadow: true,
				},
				{
					kind: 'primitive' as const,
					primitive: 'plane' as const,
					id: ids.benchWest,
					name: ws8U ? 'Accepted U receiver · bench top' : 'Diffuse bench top',
					dimensions: { width: 1.6, height: 0.7 },
					position: [4.1, 0.54, 1.4] as Vec3,
					rotation: [-Math.PI / 2, 0, 0] as Vec3,
					materialId: 'plaster-warm' as const,
					materialInstanceId: ws8U ? EXHIBITION_IDS.materials.uReceiver : EXHIBITION_IDS.materials.diffuse,
					castShadow: true,
					receiveShadow: true,
				},
			]
		: visible;
	return {
		...createEmptyUnitSceneDocument(),
		environment: {
			sky: exhibitionSky(options.localHour ?? (dynamic ? DYNAMIC_TAKE.localHour : EXHIBITION_SUN_HOUR), {
				...(options.skyGain === undefined ? {} : { skyGain: options.skyGain }),
				...(options.clouds ? { clouds: options.clouds } : {}),
			}),
			...(dynamic
				? { exposureHold: { mode: 'held' as const, baselineEV: DYNAMIC_TAKE.exposureEV } }
				: {}),
		},
		...(options.fog ? { fog: [...options.fog] } : {}),
		surfaceFinishes: exhibitionFloorFinishes(layout, options.paint) as CameraFreeSceneDocument['surfaceFinishes'],
		materials: ws8U
			? [
					{ id: EXHIBITION_IDS.materials.mirror, name: 'Polished mirror metal', base: { material: hashes.mirror } },
					{ id: EXHIBITION_IDS.materials.uReceiver, name: 'WS8 accepted U receiver ceramic', base: { material: hashes.uReceiver } },
					{ id: EXHIBITION_IDS.materials.diffuse, name: 'WS2 diffuse plaster', base: { material: hashes.diffuse } },
				]
			: ws8Dielectric
				? [
						{ id: EXHIBITION_IDS.materials.mirror, name: 'Polished mirror metal', base: { material: hashes.mirror } },
						{ id: EXHIBITION_IDS.materials.opticalAmber, name: 'Optical amber glass', base: { material: hashes.opticalAmber } },
						{ id: EXHIBITION_IDS.materials.diffuse, name: 'WS2 diffuse plaster', base: { material: hashes.diffuse } },
					]
				: ws2
			? [
					{ id: EXHIBITION_IDS.materials.mirror, name: 'Polished mirror metal', base: { material: hashes.mirror } },
					{ id: EXHIBITION_IDS.materials.caster, name: 'WS2 caster ceramic', base: { material: hashes.caster } },
					{ id: EXHIBITION_IDS.materials.diffuse, name: 'WS2 diffuse plaster', base: { material: hashes.diffuse } },
					{ id: EXHIBITION_IDS.materials.brass, name: 'Polished brass', base: { material: hashes.brass } },
				]
			: [
					{ id: EXHIBITION_IDS.materials.glazing, name: 'Gallery glazing', base: { material: hashes.glazing } },
					{ id: EXHIBITION_IDS.materials.opticalClear, name: 'Optical clear glass', base: { material: hashes.opticalClear } },
					{ id: EXHIBITION_IDS.materials.opticalAmber, name: 'Optical amber glass', base: { material: hashes.opticalAmber } },
					{ id: EXHIBITION_IDS.materials.mirror, name: 'Polished mirror metal', base: { material: hashes.mirror } },
					{ id: EXHIBITION_IDS.materials.brass, name: 'Polished brass', base: { material: hashes.brass } },
					...(dynamic
						? [
								{ id: neutral, name: 'Neutral matte', base: { material: hashes.neutral } },
								options.blackWall
									? { id: black, name: 'Black matte', base: { material: hashes.black } }
									: { id: red, name: 'Red matte', base: { material: hashes.red } },
							]
						: []),
				],
		...(ws2
			? {}
			: {
					artworkLibrary: [
						{
							name: 'Matte floor study',
							assetId: EXHIBITION_ARTWORK.source.assetId,
							pixelWidth: EXHIBITION_ARTWORK.source.pixelWidth,
							pixelHeight: EXHIBITION_ARTWORK.source.pixelHeight,
						},
					],
				}),
		entities: ws2Entities as CameraFreeSceneDocument['entities'],
	};
}

function withGalleries(scene: CameraFreeSceneDocument, count: number): CameraFreeSceneDocument {
	if (count === 1) return scene;
	return {
		...scene,
		entities: Array.from({ length: count }, (_, n) =>
			scene.entities.map((entity) => {
				if (!('position' in entity)) throw new Error('An object stands nowhere.');
				const [x, z] = galleryAt(n);
				const [px, py, pz] = entity.position;
				return { ...entity, id: inGallery(entity.id, n), position: [px + x, py, pz + z] };
			}),
		).flat() as CameraFreeSceneDocument['entities'],
	};
}

function withMoved(
	scene: CameraFreeSceneDocument,
	{ id, by = [0, 0, 0], turn = [0, 0, 0], size = {} }: NonNullable<ExhibitionWorldOptions['moved']>,
): CameraFreeSceneDocument {
	if (!scene.entities.some((entity) => entity.id === id)) throw new Error(`No object ${id} to move.`);
	return {
		...scene,
		entities: scene.entities.map((entity) =>
			entity.id === id && 'position' in entity
				? {
						...entity,
						position: entity.position.map((v, i) => v + by[i]!) as Vec3,
						...('rotation' in entity
							? { rotation: entity.rotation.map((v, i) => v + turn[i]!) as Vec3 }
							: {}),
						...('dimensions' in entity
							? {
									dimensions: Object.fromEntries(
										Object.entries(entity.dimensions).map(([side, v]) => [side, v * (size[side] ?? 1)]),
									),
								}
							: {}),
					}
				: entity,
		) as CameraFreeSceneDocument['entities'],
	};
}

/** The admitted exhibition envelope with material resources and dependency locks. */
export async function exhibitionEnvelope(
	options: ExhibitionWorldOptions = {},
): Promise<ProjectEnvelope> {
	const hall = options.variant === 'hall';
	const layout = hall ? grandHallLayout() : exhibitionLayout(options);
	const { recipes, hashes } = await exhibitionMaterials(options);
	const { glazing, mirror, brass, opticalClear, opticalAmber } = hashes;
	const built = hall
		? hallExhibitionScene({ glazing, mirror, brass, opticalClear, opticalAmber }, options)
		: exhibitionScene(layout, hashes, options);
	const many = withGalleries(built, options.galleries ?? 1);
	const scene = options.moved ? withMoved(many, options.moved) : many;
	const resourceEntries =
		options.variant === 'ws8U'
			? [
					{ recipe: recipes.mirror, hash: hashes.mirror },
					{ recipe: recipes.uReceiver, hash: hashes.uReceiver },
					{ recipe: recipes.diffuse, hash: hashes.diffuse },
				]
			: options.variant === 'ws8Dielectric'
				? [
						{ recipe: recipes.mirror, hash: hashes.mirror },
						{ recipe: recipes.opticalAmber, hash: hashes.opticalAmber },
						{ recipe: recipes.diffuse, hash: hashes.diffuse },
					]
				: options.variant === 'ws2'
					? [
							{ recipe: recipes.mirror, hash: hashes.mirror },
							{ recipe: recipes.caster, hash: hashes.caster },
							{ recipe: recipes.diffuse, hash: hashes.diffuse },
							{ recipe: recipes.brass, hash: hashes.brass },
						]
					: [
					{ recipe: recipes.glazing, hash: hashes.glazing },
					{ recipe: recipes.opticalClear, hash: hashes.opticalClear },
					{ recipe: recipes.opticalAmber, hash: hashes.opticalAmber },
					{ recipe: recipes.mirror, hash: hashes.mirror },
					{ recipe: recipes.brass, hash: hashes.brass },
					...(options.variant === 'dynamic'
						? [
								{ recipe: recipes.neutral, hash: hashes.neutral },
								options.blackWall
									? { recipe: recipes.black, hash: hashes.black }
									: { recipe: recipes.red, hash: hashes.red },
							]
						: []),
				];
	const resources: ProjectEnvelope['units']['resources']['data'] = {
		formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
		resources: resourceEntries.map(({ recipe, hash }) => ({
			kind: 'material' as const,
			id: hash,
			contentRevision: hash,
			pin: null,
			unresolved: null,
			material: { recipe, images: [] },
		})),
	};
	const base = await createUnitProject({
		id: EXHIBITION_IDS.project,
		name: 'G4 Stage 6b Exhibition',
		acceptedRevision: {
			projectId: EXHIBITION_IDS.project,
			revisionId: options.revisionId ?? EXHIBITION_IDS.acceptedRevision,
		},
		layout,
		scene,
		resources,
	});
	return {
		...base,
		dependencyLock: {
			...base.dependencyLock,
			entries: [
				...base.dependencyLock.entries,
				...resourceEntries.map(({ recipe, hash }) => ({
					domain: 'resource:material' as const,
					subjectKind: 'resource' as const,
					subjectId: hash,
					instancePath: [],
					contentRevision: hash,
					requiredCapabilities: [expectedMaterialLockCapability(recipe.profile)],
					pin: null,
				})),
			],
		},
	};
}

export type ExhibitionPose = {
	readonly eye: readonly [number, number, number];
	readonly target: readonly [number, number, number];
	readonly fov: number;
};

export const EXHIBITION_POSES = {
	/** Primary witness: centre gallery looking across the glass orb, wall mirror and brass form. */
	gallery: { eye: [7.9, 1.65, 7.8] as Vec3, target: [6.2, 1.0, 4.35] as Vec3, fov: 58 },
	/** The dynamic take: the red wall, the neutral panel beside it, the baffle, the orb and the brass. */
	dynamic: { eye: [9.0, 1.7, 3.7] as Vec3, target: [5.2, 0.95, 2.7] as Vec3, fov: 58 },
	/** West doorway toward the centre gallery. */
	enfilade: { eye: [3.55, 1.65, 6.5] as Vec3, target: [8.7, 1.05, 4.4] as Vec3, fov: 60 },
	/** West gallery: mirror sphere and bench. */
	west: { eye: [3.9, 1.55, 7.3] as Vec3, target: [1.7, 1.05, 3.1] as Vec3, fov: 58 },
	/** The matte Artwork fills the view, so every visible receiver is Lambert. */
	matte: { eye: [7.5, 0.75, 3.75] as Vec3, target: [7.5, 0.04, 3.35] as Vec3, fov: 32 },
	/** The matte court: the Artwork, its casters and the light they throw on it. */
	matteCourt: { eye: [3.6, 2.6, 6.0] as Vec3, target: [2.8, 0.1, 3.1] as Vec3, fov: 40 },
	/** Compact WS2 room: floor, diffuse walls, bench and polished mirror caster. */
	ws2: { eye: [3.0, 1.6, 5.35] as Vec3, target: [2.6, 0.75, 2.6] as Vec3, fov: 58 },
	ws8U: { eye: [3.0, 1.6, 5.35] as Vec3, target: [3.0, 0.85, 2.4] as Vec3, fov: 58 },
	ws8Dielectric: { eye: [3.0, 1.5, 5.35] as Vec3, target: [3.2, 0.8, 2.5] as Vec3, fov: 58 },
	...HALL_EXHIBITION_POSES,
} as const;

export const EXHIBITION_WS2_RECEIVERS = [
	{ name: 'floor below mirror', position: [2.6, 0.02, 2.6] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'floor in front of mirror', position: [2.9, 0.02, 3.6] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'floor near bench', position: [4.0, 0.02, 2.0] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'north diffuse wall', position: [3.0, 1.5, 0.33] as Vec3, normal: [0, 0, 1] as Vec3 },
	{ name: 'diffuse bench top', position: [4.1, 0.56, 1.4] as Vec3, normal: [0, 1, 0] as Vec3 },
] as const;

export const EXHIBITION_RECEIVERS = [
	{ name: 'west floor by north window', position: [2.3, 0.02, 1.7] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'west floor in front of mirror sphere', position: [2.9, 0.02, 3.6] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'centre floor in front of glass orb', position: [6.9, 0.02, 5.9] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'centre floor by south window', position: [7.0, 0.02, 8.0] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'east floor by east window', position: [12.6, 0.02, 4.4] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'east floor in front of glass block', position: [11.4, 0.02, 5.6] as Vec3, normal: [0, 1, 0] as Vec3 },
	{ name: 'west interior wall', position: [0.13, 1.5, 4.5] as Vec3, normal: [1, 0, 0] as Vec3 },
] as const;

export type ExhibitionReceiver = (typeof EXHIBITION_RECEIVERS)[number];

/** Build a settled Stage ViewportEvaluation for a pose and CSS rectangle. */
export function exhibitionEvaluation(
	pose: ExhibitionPose,
	rect: { width: number; height: number; devicePixelRatio?: number } = { width: 960, height: 600 },
	generation = 1,
): ViewportEvaluation {
	const inspection = inspectionPoseFromView({
		eye: [pose.eye[0], pose.eye[1], pose.eye[2]],
		target: [pose.target[0], pose.target[1], pose.target[2]],
		fovYDegrees: pose.fov,
	});
	if (inspection === null) throw new Error('Exhibition: pose is degenerate');
	const state = createViewportCameraState({
		outputId: 'g4-stage-6b:stage',
		sessionEpoch: 'g4-stage-6b',
		sourceRevision: 'g4-stage-6b',
		reading: '3d',
		pose: inspection,
		sceneRadiusMeters: 16,
		displayGroundYMeters: 0,
	});
	const result = evaluateViewport(
		state,
		{
			left: 0,
			top: 0,
			width: rect.width,
			height: rect.height,
			devicePixelRatio: rect.devicePixelRatio ?? 1,
		},
		0,
		generation,
	);
	if (result.kind !== 'evaluated') {
		throw new Error(`Exhibition: evaluation refused: ${result.kind} ${JSON.stringify(result).slice(0, 400)}`);
	}
	return result.evaluation;
}

/** Convenience for pure consumers/tests: prepare the full exhibition runtime. */
export async function preparedExhibition(
	options: ExhibitionWorldOptions = {},
): Promise<UnitRuntimeReady> {
	const envelope = await exhibitionEnvelope(options);
	const runtime = prepareUnitRuntime(envelope);
	if (runtime.kind !== 'ready') {
		throw new Error(`Exhibition: runtime refused ${JSON.stringify(runtime.issues ?? runtime).slice(0, 800)}`);
	}
	return runtime;
}
