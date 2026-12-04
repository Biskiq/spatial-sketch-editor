/**
 * ML7 — Scene placement and Visitor grounds.
 *
 * The accepted Stage witness uses a single-Level mezzanine, because ML8 keeps a
 * multi-Level source below admission (`multilevel_unavailable`). The two-Level
 * reads are therefore constructed from layout-core's own compile and drive the
 * same editor readers and canonical planners the Stage calls, exactly as ML6b
 * does. Together they cover the ML7 exit: placement, rest, ceiling mount and
 * Artwork hang choose the qualified surface, including a mezzanine underside and
 * a claimed slab piece; Visitor grounds sit at the lowest datum.
 */
import { describe, expect, it } from 'vitest';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import {
	compileWallFirstLayoutGeometry,
	lowestFloorDatum,
	physicalGroundDatum,
} from '@portfolio/layout-core/geometry';
import {
	planCreateForm,
	resolveSceneOverheadSupportOnGeometry,
	resolveSceneSupportAtOrBelowOnGeometry,
	resolveSceneSupportOnGeometry,
	sceneSupportGenerationId,
} from '@portfolio/project-model/scene-planning';
import {
	SCENE_UNIT_FORMAT_VERSION,
	createEmptyUnitSceneDocument,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import {
	box,
	nestedHall,
	slab,
	stackStoreys,
	storey,
} from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { eventually } from '../../../kit/index';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade, type StageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import {
	createStageAdapterServices,
	mountStageAdapter,
	type StageAdapterContext,
	type StageAdapterPort,
} from '$lib/authoring/stage/stage-adapter-host';
import { createAdapter as createLayoutAdapter } from '$lib/authoring/adapters/layout.adapter';
import { createAdapter as createSceneAdapter } from '$lib/authoring/adapters/scene.adapter';
import { armTile } from '$lib/authoring/adapters/scene/shape/armed-tile';
import { floorSupport, upwardSupportFaces } from '$lib/authoring/adapters/scene/support-occlusion';
import {
	planPlaceSupport,
	snappedPlaceSupport,
} from '$lib/authoring/adapters/scene/pointer-support';
import { supportPoint } from '$lib/authoring/adapters/scene/shape/draw-support';
import { sceneEntitySurfaceBaseY } from '$lib/authoring/stage/scene-subject-base';
import { acceptedSceneRoomMembership } from '$lib/authoring/adapters/scene/room-membership';
import { stageScene } from '$lib/authoring/stage/unit-stage-source';
import { pickPlanSceneSubject } from '$lib/authoring/scene/plan-scene-hit';

const RECT = { left: 96, top: 48, width: 1280, height: 720, devicePixelRatio: 1 };
let projectSerial = 0;
let projectId = '';

/** A single-Level hall with a mezzanine floor Region at 2.4 m. */
function mezzanineHall(): LayoutDocumentWallFirst {
	const base = createEmptyWallFirstLayoutDocument();
	base.levels[0]!.elevation = 0;
	const chained = planWallChain({
		baseline: base,
		points: [
			[0, 0],
			[9, 0],
			[9, 7],
			[0, 7],
		],
		close: true,
		capture: freshCapture(),
		levelId: base.levels[0]!.id,
	});
	if (chained.kind !== 'success') throw new Error('the enclosure fixture was refused');
	return {
		...chained.document,
		regions: [
			slab('mezzanine', base.levels[0]!.id, 'floor', 2.4, box(1, 1, 4, 4), 0.3),
		],
	};
}

async function mountStage(layout: LayoutDocumentWallFirst) {
	projectSerial += 1;
	projectId = `project-ml7-${projectSerial}`;
	const project: ProjectEnvelope = await createUnitProject({
		id: projectId,
		name: 'ML7',
		layout,
		scene: { formatVersion: 1, textures: [], materials: [], entities: [], navigationNodes: [], connections: [] },
	});
	const admitted = await admitSource(project, {
		sessionEpoch: 'session-ml7',
		acceptedRevision: { projectId, revisionId: 'revision-boot' },
	});
	if (admitted.kind !== 'admitted') throw new Error(`fixture not admitted: ${admitted.kind}`);
	const snapshot = admitted.snapshot;
	const session = createStageSession({ sessionEpoch: snapshot.sessionEpoch });
	session.replace(snapshot);
	const facade = createStageFacade({ snapshot, session });
	facade.acquireInspection('exclusive');
	facade.camera.evaluate(RECT, 1);
	const host = createStageAcceptanceHost({
		facade,
		sessionEpoch: snapshot.sessionEpoch,
		baseline: {
			revision: snapshot.acceptedRevision,
			source: project,
			canonicalJson: snapshot.canonicalJson,
			sourceContentId: snapshot.sourceContentId,
		},
	});
	mountStageAdapter(facade, host, createLayoutAdapter);
	mountStageAdapter(facade, host, createSceneAdapter);
	return { facade, services: createStageAdapterServices(facade, host) };
}

function cssAt(facade: StageFacade, x: number, y: number, z: number): readonly [number, number] {
	const projected = facade.projectWorld([x, y, z], facade.evaluationId()!);
	if (projected.kind !== 'projected') throw new Error('the fixture point did not project');
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
}

/** Ground at 0, Upper at 3.5, and a mezzanine on Upper whose top is 5.9. */
function twoLevelMezzanine(): LayoutDocumentWallFirst {
	const lower = storey('ground', 0, 3, 8);
	const upper = storey('upper', 3.5, 3, 8);
	const stacked = stackStoreys(lower, upper);
	return {
		...stacked,
		regions: [...stacked.regions, slab('mezzanine', 'upper', 'floor', 2.4, box(2, 2, 5, 5), 0.3)],
	};
}

describe('ML7 — admitted Stage placement', () => {
	it('draws a Box on a mezzanine top at the surface, not the working datum', async () => {
		const { facade, services } = await mountStage(mezzanineHall());
		expect(services.stage.snapshot().domain.datumMeters).toBe(0);
		armTile(projectId, 'box');
		const opened = facade.openContributedTask('scene-place', 'scene');
		expect(opened.kind).toBe('opened');
		const at = cssAt(facade, 2.5, 2.4, 2.5);
		facade.pointerIntent({ phase: 'down', css: at, evaluationId: facade.evaluationId()! });
		facade.pointerIntent({ phase: 'up', css: at, evaluationId: facade.evaluationId()! });
		await eventually(() => stageScene(facade.snapshot()).entities.length === 1);
		const entity = stageScene(facade.snapshot()).entities[0]!;
		expect(entity.kind).toBe('form');
		expect(entity.position).toEqual([2.5, 2.4, 2.5]);
	});

	it('keeps a Free run on its first captured plane off the slab and after backtracking', async () => {
		const { facade } = await mountStage(mezzanineHall());
		armTile(projectId, 'free');
		expect(facade.openContributedTask('scene-place', 'scene').kind).toBe('opened');
		const evaluationId = facade.evaluationId()!;
		const corner = (x: number, z: number) => {
			const at = cssAt(facade, x, 2.4, z);
			facade.pointerIntent({ phase: 'down', css: at, evaluationId });
			facade.pointerIntent({ phase: 'up', css: at, evaluationId });
		};
		corner(2, 2);
		corner(3, 2);
		corner(2, 3);
		const ghostY = () =>
			facade.ghosts().find((ghost) => ghost.id === 'scene-draw-preview')?.center[1] ?? null;
		expect(ghostY()).toBeCloseTo(2.4, 9);

		// This point is on the captured mezzanine plane but past the slab; the
		// visible face there is the ground, so a rebase would drop the ghost to 0.
		const offSlab = cssAt(facade, 0.5, 2.4, 3);
		corner(0.5, 3);
		const drawnSegments = facade
			.candidatePreviews()
			.filter((preview) => preview.id === 'scene-draw-footprint')
			.flatMap((preview) => preview.segments)
			.filter(([from, to]) => from[0] !== to[0] || from[1] !== to[1]);
		expect(drawnSegments.length).toBeGreaterThanOrEqual(3);
		expect(ghostY()).toBeCloseTo(2.4, 9);
		expect(facade.keyboardIntent({ kind: 'backtrack' }).claimed).toBe(true);
		expect(ghostY()).toBeCloseTo(2.4, 9);
		facade.hoverIntent({ phase: 'move', css: offSlab, evaluationId });
		expect(ghostY()).toBeCloseTo(2.4, 9);
		facade.keyboardIntent({ kind: 'cancel' });
	});
});

describe('ML7 — two-Level qualified surfaces', () => {
	const layout = twoLevelMezzanine();
	const geometry = compileWallFirstLayoutGeometry(layout).geometry;
	const generationId = sceneSupportGenerationId('ml7-two-level');
	const faces = upwardSupportFaces(geometry);

	it('places on the pointer-resolved mezzanine top and records its Level', () => {
		const visible = floorSupport(
			{ origin: [3, 8, 3], direction: [0, -1, 0] },
			0,
			[],
			faces,
		);
		expect(visible.kind).toBe('floor');
		if (visible.kind !== 'floor') return;
		expect(visible.surface).toMatchObject({ kind: 'region-top', regionId: 'mezzanine' });
		expect(visible.worldPoint[1]).toBeCloseTo(5.9, 9);
		const place = snappedPlaceSupport({
			geometry,
			generationId,
			hitElevation: visible.worldPoint[1],
			hitX: visible.worldPoint[0],
			hitZ: visible.worldPoint[2],
			hitSurface: visible.surface,
			snapStep: null,
		});
		expect(place?.elevation).toBeCloseTo(5.9, 9);
		expect(place?.choice).toMatchObject({
			kind: 'order-key',
			generationId: sceneSupportGenerationId('ml7-two-level'),
		});
		const supported = resolveSceneSupportOnGeometry({
			geometry,
			generationId,
			point: [3, 3],
			requiredElevation: 5.9,
		});
		expect(supported.kind).toBe('resolved');
		if (supported.kind !== 'resolved') return;
		expect(place?.choice).toMatchObject({ orderKey: supported.support.orderKey });
		expect(supported.support.witnesses[0]?.floorId).toBe('upper');
		expect(supported.support.witnesses[0]?.source).toMatchObject({
			kind: 'region',
			regionId: 'mezzanine',
		});
	});

	it('resolves Plan creation downward from the cut, never from an invisible raised face', () => {
		const context = {
			snapshot: { domain: { geometry, datumMeters: 0 }, sourceContentId: 'ml7-plan' },
			evaluation: { rect: RECT, renderedReading: 'plan' },
			drafting: () => ({ snap: false, snapSuspended: false }),
			ray: (css: readonly [number, number]) => ({
				origin: [css[0] - RECT.left, 20, css[1] - RECT.top],
				direction: [0, -1, 0],
			}),
			intersect: (
				ray: { readonly origin: readonly [number, number, number] },
				plane: { readonly originMeters: readonly [number, number, number] },
			) => ({
				kind: 'intersected',
				worldPoint: [ray.origin[0], plane.originMeters[1], ray.origin[2]],
				local: { x: 0, y: 0 },
				distanceMeters: 20 - plane.originMeters[1],
			}),
		} as unknown as StageAdapterContext;

		// The mezzanine top is 5.9 m; the upper floor is 3.5 m. With the upper
		// horizon at 0 the cut is 4.7 m, so the top is above the visible slice and
		// must not become support.
		const belowTop = planPlaceSupport(context, [3, 3], 4.7, 3.5, null);
		expect(belowTop?.elevation).toBeCloseTo(3.5, 9);
		// Raising the horizon to 2.4 puts the cut at the top; it is now visible.
		const atTop = planPlaceSupport(context, [3, 3], 5.9, 3.5, null);
		expect(atTop?.elevation).toBeCloseTo(5.9, 9);
		// Native shape drawing uses the same support policy as Place: the Plan cut,
		// not the raised face a 3D ray would hit.
		const stage = {
			plan: () => ({ kind: 'evaluated', plan: { cutElevationMeters: 4.7, depthMeters: 1.2 } }),
			heightSheet: undefined,
		} as unknown as Pick<StageAdapterPort, 'plan' | 'heightSheet'>;
		const draw = supportPoint(context, [3, 3], stage);
		expect(draw?.elevation).toBeCloseTo(3.5, 9);

		// Outside every Room the only candidate is the Ground datum below the
		// slice. Normal Plan placement refuses; Alt is the explicit free path.
		expect(planPlaceSupport(context, [30, 30], 4.7, 3.5, null)).toBeNull();
		const free = planPlaceSupport(context, [30, 30], 4.7, 3.5, null, 3.5);
		expect(free?.elevation).toBeCloseTo(3.5, 9);
		expect(free?.choice).toMatchObject({ kind: 'free', elevation: 3.5 });
	});

	it('lifts an object to the highest support below it, and never through a higher storey', () => {
		const atMezzanine = resolveSceneSupportAtOrBelowOnGeometry({
			geometry,
			generationId,
			point: [3, 3],
			ceiling: 6,
		});
		expect(atMezzanine.kind).toBe('resolved');
		if (atMezzanine.kind !== 'resolved') return;
		expect(atMezzanine.support.elevation).toBeCloseTo(5.9, 9);

		const atUpper = resolveSceneSupportAtOrBelowOnGeometry({
			geometry,
			generationId,
			point: [3, 3],
			ceiling: 5,
		});
		expect(atUpper.kind).toBe('resolved');
		if (atUpper.kind !== 'resolved') return;
		expect(atUpper.support.elevation).toBeCloseTo(3.5, 9);
		expect(atUpper.support.witnesses[0]?.floorId).toBe('upper');

		const atGround = resolveSceneSupportAtOrBelowOnGeometry({
			geometry,
			generationId,
			point: [8, 6],
			ceiling: 2,
		});
		expect(atGround.kind).toBe('resolved');
		if (atGround.kind !== 'resolved') return;
		expect(atGround.support.elevation).toBe(0);
		expect(atGround.support.witnesses[0]?.floorId).toBe('ground');
	});

	it('mounts a ceiling fixture on the nearest downward surface, including a mezzanine underside', () => {
		const underMezzanine = resolveSceneOverheadSupportOnGeometry({
			geometry,
			generationId,
			point: [3, 3],
			aboveElevation: 4.5,
		});
		expect(underMezzanine.kind).toBe('resolved');
		if (underMezzanine.kind !== 'resolved') return;
		expect(underMezzanine.support.elevation).toBeCloseTo(5.6, 9);

		const underUpperLid = resolveSceneOverheadSupportOnGeometry({
			geometry,
			generationId,
			point: [3, 3],
			aboveElevation: 5.95,
		});
		expect(underUpperLid.kind).toBe('resolved');
		if (underUpperLid.kind !== 'resolved') return;
		expect(underUpperLid.support.elevation).toBeCloseTo(6.5, 9);
	});

	it('hangs Artwork from the qualified surface under it, not the Level datum', () => {
		const domain = {
			geometry,
			datumMeters: 0,
			references: { generationId: 'ml7-artwork' },
		} as unknown as Parameters<typeof sceneEntitySurfaceBaseY>[0];
		expect(sceneEntitySurfaceBaseY(domain, [3, 7.4, 3])).toBeCloseTo(5.9, 9);
		expect(sceneEntitySurfaceBaseY(domain, [8, 4.6, 6])).toBeCloseTo(3.5, 9);
		expect(sceneEntitySurfaceBaseY(domain, [8, 1.6, 6])).toBe(0);
	});

	it('sits Visitor ground at the lowest Level datum', () => {
		expect(lowestFloorDatum(geometry)).toBe(0);
		expect(lowestFloorDatum({ floors: [] })).toBe(Number.POSITIVE_INFINITY);
		expect(physicalGroundDatum(geometry)).toBe(0);
		expect(physicalGroundDatum({ floors: [] })).toBe(0);
	});

	it('keeps a claimed slab piece distinct from another Room claim at the same elevation', () => {
		const { doc, boothId, carrier } = nestedHall();
		const claimed = { ...doc, regions: [...doc.regions, carrier] };
		const claimedGeometry = compileWallFirstLayoutGeometry(claimed).geometry;
		const claimedFaces = upwardSupportFaces(claimedGeometry);
		const visible = floorSupport(
			{ origin: [3, 1, 3], direction: [0, -1, 0] },
			0,
			[],
			claimedFaces,
		);
		expect(visible.kind).toBe('floor');
		if (visible.kind !== 'floor') return;
		expect(visible.surface).toMatchObject({
			kind: 'room-floor',
			roomId: boothId,
			owner: { kind: 'region', id: carrier.id, floorId: 'floor' },
		});
		expect(visible.surface.kind === 'room-floor' && visible.surface.digest).toBeTruthy();

		const inside = snappedPlaceSupport({
			geometry: claimedGeometry,
			generationId: sceneSupportGenerationId('ml7-claimed'),
			hitElevation: visible.worldPoint[1],
			hitX: 3.2,
			hitZ: 3.2,
			hitSurface: visible.surface,
			snapStep: 0.5,
		});
		expect(inside?.elevation).toBe(0);

		// The same hit surface cannot survive a snap that leaves its claimed piece,
		// even though the Room floor at the destination is coplanar.
		const acrossTheSeam = snappedPlaceSupport({
			geometry: claimedGeometry,
			generationId: sceneSupportGenerationId('ml7-claimed'),
			hitElevation: visible.worldPoint[1],
			hitX: 1.74,
			hitZ: 1.74,
			hitSurface: visible.surface,
			snapStep: 0.5,
		});
		expect(acrossTheSeam).toBeNull();

		// The form planner recentres a drawn outline, so its support query happens at
		// a different X/Z than the pointer. The captured order key must still select
		// the claimed piece there, not whichever coplanar Room floor is first.
		const preview = planCreateForm({
			context: {
				layout: claimed,
				scene: createEmptyUnitSceneDocument(),
				sourceContentId: 'ml7-claimed',
			},
			entityId: 'claimed-form',
			plane: 'plan',
			outline: [
				{ u: -0.8, v: -0.8, smooth: false },
				{ u: 1.2, v: -0.8, smooth: false },
				{ u: 0.2, v: 1.2, smooth: false },
			],
			extent: 1,
			position: [3, 0, 3],
			yaw: 0,
			materialId: 'plaster-warm',
			name: 'Shape',
			...(inside?.choice === undefined ? {} : { choice: inside.choice }),
		});
		expect(preview.kind).toBe('candidate');
		if (preview.kind !== 'candidate') return;
		expect(preview.worldPose?.position[0]).toBeCloseTo(3.2, 9);
		expect(preview.worldPose?.position[2]).toBeCloseTo(3.2, 9);
		expect(preview.support?.orderKey).toBe(
			inside?.choice?.kind === 'order-key' ? inside.choice.orderKey : null,
		);
		expect(preview.support?.orderKey).toContain(carrier.id);
	});

	it('groups an entity in the upper Room through its support witness', async () => {
		const scene: CameraFreeSceneDocument = {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [],
			entities: [
				{
					kind: 'primitive' as const,
					primitive: 'box' as const,
					id: 'upper-box',
					name: 'Upper box',
					dimensions: { width: 1, height: 1, depth: 1 },
					materialId: 'plaster-warm' as const,
					castShadow: true,
					receiveShadow: true,
					position: [8, 4, 6] as [number, number, number],
					rotation: [0, 0, 0] as [number, number, number],
					scale: 1,
				},
			],
		};
		// Admission (and createUnitProject) refuses a multi-Level source until ML8;
		// the membership reader itself is below admission and takes the envelope.
		const seed = await createUnitProject({
			id: 'project-ml7-rooms',
			name: 'ML7 rooms',
			layout: storey('seed', 0, 3, 4),
			scene,
		});
		const project: ProjectEnvelope = {
			...seed,
			units: { ...seed.units, layout: { ...seed.units.layout, data: layout } },
		};
		const rooms = acceptedSceneRoomMembership(project, geometry);
		const upper = geometry.rooms.find((room) => room.floorId === 'upper');
		expect(upper).toBeDefined();
		expect(rooms.get('upper-box')).toBe(upper?.roomId);
	});

	it('probes a Plan halo on the footprint’s own world Y', () => {
		const projected: number[][] = [];
		let calls = 0;
		const hit = pickPlanSceneSubject({
			footprints: [
				{
					key: 'plan-footprint-upper',
					entityId: 'upper-box',
					kind: 'primitive',
					worldY: 4,
					points: [
						[0, 0],
						[1, 0],
						[1, 1],
						[0, 1],
					],
				},
			],
			point: [1.1, 0.5],
			edgeHaloMeters: 0.2,
			datumMeters: 0,
			datumDistanceMeters: 1,
			pixelsPerMeter: 1,
			ray: { origin: [0.5, 8, 0.5], direction: [0, -1, 0] },
			pickScene: () => {
				calls += 1;
				return calls === 1
					? null
					: ({ kind: 'entity', entityId: 'upper-box', distanceMeters: 4 } as never);
			},
			projectWorld: (probe) => {
				projected.push([...probe]);
				return [0, 0];
			},
			rayAtCss: () => ({ origin: [0.5, 8, 0.5], direction: [0, -1, 0] }),
		});
		expect(hit?.entityId).toBe('upper-box');
		expect(projected[0]?.[1]).toBe(4);
	});
});

describe('ML9 — a fixture under an upper storey overhang', () => {
	// The upper storey is twice as deep as the Ground one: from z 4 to 8 its
	// floor membrane stands over bare ground and publishes a soffit.
	const layout = stackStoreys(storey('ground', 0, 3, 4), storey('upper', 3.5, 3, 8));
	const geometry = compileWallFirstLayoutGeometry(layout).geometry;
	const generationId = sceneSupportGenerationId('ml9-overhang');

	it('keeps the ground datum beneath an overhang beside the storey above', () => {
		const below = resolveSceneSupportAtOrBelowOnGeometry({
			geometry,
			generationId,
			point: [6, 6],
			ceiling: 1.2,
		});
		expect(below.kind).toBe('resolved');
		if (below.kind !== 'resolved') return;
		expect(below.support.elevation).toBe(0);
		expect(below.support.witnesses).toEqual([]);

		const unchosen = resolveSceneSupportOnGeometry({
			geometry,
			generationId,
			point: [6, 6],
			requiredElevation: null,
		});
		expect(unchosen.kind).toBe('refused');
		if (unchosen.kind !== 'refused') return;
		expect(unchosen.candidates.map(({ elevation }) => elevation).sort()).toEqual([0, 3.5]);

		const overhead = resolveSceneOverheadSupportOnGeometry({
			geometry,
			generationId,
			point: [6, 6],
			aboveElevation: below.support.elevation,
		});
		expect(overhead.kind).toBe('resolved');
		if (overhead.kind !== 'resolved') return;
		expect(overhead.support.elevation).toBeCloseTo(3.5, 9);
	});

	it('lets a base-storey floor decide its own point, as before', () => {
		const inside = resolveSceneSupportOnGeometry({
			geometry,
			generationId,
			point: [6, 2],
			requiredElevation: 0,
		});
		expect(inside.kind).toBe('resolved');
		if (inside.kind !== 'resolved') return;
		expect(inside.support.witnesses[0]?.floorId).toBe('ground');
	});
});
