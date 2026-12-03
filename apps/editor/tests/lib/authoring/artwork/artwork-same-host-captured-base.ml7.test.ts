/**
 * ML7 — an existing Artwork's captured base is its own host Wall's Level base.
 *
 * A tall Ground Wall can reach above a Gallery datum. An Artwork hanging at 5 m
 * on that Ground Wall has its centre above the Gallery's 4 m datum, so a base
 * read from its centre Y alone reports the Gallery and hangs it 4 m too high.
 * The existing-subject gesture captures the subject's own Level and base at
 * pointer-down (C1, §6.6), so the base must come from the host the hanging
 * predicate names, exactly as Wall height and Opening sill read theirs.
 *
 * The witness drives the route controller's real press on a two-Level read:
 *
 * - the Ground-hosted Artwork's captured base is Ground's 0, never Gallery's 4;
 * - a Gallery-hosted Artwork keeps Gallery's 4;
 * - a move along the same host does not re-derive the captured base.
 *
 * It also prints the trap: the height reader answers Gallery for the
 * Ground-hosted Artwork, so the witness fails without the host read.
 */
import { describe, expect, it } from 'vitest';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometryFresh } from '@portfolio/layout-core/geometry';
import type { SceneArtworkEntity } from '@portfolio/project-model/scene';
import type { SceneRenderedHit } from '$lib/authoring/scene/scene-pick-source';
import type { StagePressTracker } from '$lib/authoring/stage/stage-input';
import type { ViewportRect } from '@portfolio/camera-core/viewport';
import type { ProjectEnvelope } from '@portfolio/project-model/units';

import { admitSource } from '$lib/authoring/stage/source-admission';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade, type StageFacade } from '$lib/authoring/stage/stage-facade';
import {
	createStageAcceptanceHost,
	type StageAcceptanceHost,
} from '$lib/authoring/stage/host-acceptance';
import {
	mountStageAdapter,
	type StageAdapterServices,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import { sceneEntitySurfaceBaseY } from '$lib/authoring/stage/scene-subject-base';
import { createStageArtworkInteraction } from '$lib/authoring/stage/route/stage-artwork-interaction.svelte';
import { createAdapter } from '$lib/authoring/adapters/layout.adapter';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { raisedDatumLayout } from '../../../../../../packages/layout-core/tests/__fixtures__/raised-datum';
import { artworkHangingGuides, ARTWORK_EYE_LINE_METERS } from '$lib/authoring/artwork/artwork-hanging';

const RECT: ViewportRect = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
const PROJECT_ID = 'project-ml7-artwork-captured-base';
const GROUND_DATUM = 0;
const GALLERY_DATUM = 4;
/** The Ground Wall's own height: it reaches above the Gallery datum. */
const TALL_WALL_HEIGHT = 6;
const TOLERANCE = 1e-9;

const GROUND_ARTWORK: SceneArtworkEntity = {
	id: 'artwork-ground',
	name: 'Ground artwork',
	kind: 'artwork',
	position: [11, 5, 0.1],
	rotation: [0, 0, 0],
	widthMeters: 1,
			source: {
			kind: 'image',
			assetId: '00000000-0000-4000-8000-000000000071',
			pixelWidth: 100,
			pixelHeight: 100,
		},
};

const GALLERY_ARTWORK: SceneArtworkEntity = {
	id: 'artwork-gallery',
	name: 'Gallery artwork',
	kind: 'artwork',
	position: [2, GALLERY_DATUM + 1.5, 0.1],
	rotation: [0, 0, 0],
	widthMeters: 1,
			source: {
			kind: 'image',
			assetId: '00000000-0000-4000-8000-000000000072',
			pixelWidth: 100,
			pixelHeight: 100,
		},
};

/**
 * A Ground Level at 0 whose `g-w1` Wall is 6 m, and the same storey on a Gallery
 * Level at 4. The Ground copy sits 10 m away, exactly as the ML6b witness does,
 * so the two Levels never share a Junction or a Room.
 */
function tallGroundTwoLevelLayout(): LayoutDocumentWallFirst {
	const gallery = raisedDatumLayout(GALLERY_DATUM);
	const ground = raisedDatumLayout(GROUND_DATUM);
	const g = (id: string) => `g-${id}`;
	return {
		...gallery,
		levels: [
			{ id: 'ground', name: 'Ground', elevation: GROUND_DATUM },
			{ ...gallery.levels[0]!, id: 'gallery', name: 'Gallery' },
		],
		junctions: [
			...ground.junctions.map((junction) => ({
				...junction,
				id: g(junction.id),
				point: [junction.point[0] + 10, junction.point[1]] as [number, number],
			})),
			...gallery.junctions,
		],
		walls: [
			...ground.walls.map((wall) => ({
				...wall,
				id: g(wall.id),
				levelId: 'ground',
				startJunctionId: g(wall.startJunctionId),
				endJunctionId: g(wall.endJunctionId),
				height: TALL_WALL_HEIGHT,
			})),
			...gallery.walls.map((wall) => ({ ...wall, levelId: 'gallery' })),
		],
		rooms: [
			...ground.rooms.map((room) => ({
				...room,
				id: g(room.id),
				boundary: room.boundary.map((edge) => ({ ...edge, wallId: g(edge.wallId) })),
			})),
			...gallery.rooms,
		],
		openings: gallery.openings,
		regions: gallery.regions.map((region) =>
			region.levelId === gallery.levels[0]!.id ? { ...region, levelId: 'gallery' } : region,
		),
	};
}

type Mounted = {
	readonly facade: StageFacade;
	readonly host: StageAcceptanceHost;
	readonly services: StageAdapterServices;
};

async function mount(document: LayoutDocumentWallFirst): Promise<Mounted> {
	const project: ProjectEnvelope = await createUnitProject({
		id: PROJECT_ID,
		name: 'ML7 artwork captured base',
		layout: document,
				// The gesture is witnessed against the accepted geometry: the two Artwork
		// subjects are the controller's own selected subject, so the project needs
		// no Library image and no second Scene entity for them.
		scene: {
			formatVersion: 1,
			textures: [],
			materials: [],
			entities: [],
			navigationNodes: [],
			connections: [],
		},
	});
	const admitted = await admitSource(project, {
		sessionEpoch: 'session-ml7-artwork',
		acceptedRevision: { projectId: PROJECT_ID, revisionId: 'revision-boot' },
	});
	if (admitted.kind !== 'admitted') throw new Error(`ML7 fixture not admitted: ${admitted.kind}`);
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
	let services: StageAdapterServices | null = null;
	const registration = mountStageAdapter(facade, host, (port) => {
		services = port;
		return createAdapter(port);
	});
	if (registration.kind !== 'registered') throw new Error('Layout adapter did not mount');
	if (services === null) throw new Error('the adapter did not compose its services');
	settle(facade, 2);
	return { facade, host, services };
}

function settle(facade: StageFacade, clockSeconds: number): void {
	const result = facade.camera.evaluate(RECT, clockSeconds);
	if (result.kind !== 'evaluated') throw new Error(`the viewport did not evaluate: ${result.reason}`);
	facade.overlays();
	facade.tasks();
}

/** The host Wall the hanging predicate names: the stub cast resolves it by X. */
function wallHitFor(ray: { readonly origin: readonly number[] }): SceneRenderedHit {
	const wallId = ray.origin[0] > 5 ? 'g-w1' : 'w1';
	return {
		entityId: null,
		kind: 'layout',
		wallId,
		distanceMeters: 0,
		worldPoint: [ray.origin[0], ray.origin[1], 0],
	};
}

function css(facade: StageFacade, point: readonly [number, number, number]): [number, number] {
	const projected = facade.projectWorld(point, facade.evaluationId()!);
	if (projected.kind !== 'projected') throw new Error('the witness point did not project');
	return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
}

function pressEvent(clientX: number, clientY: number): PointerEvent {
	return {
		button: 0,
		pointerId: 11,
		clientX,
		clientY,
		shiftKey: false,
		buttons: 1,
		preventDefault: () => {},
		stopPropagation: () => {},
	} as unknown as PointerEvent;
}

async function interactionFor(
	mounted: Mounted,
	selected: SceneArtworkEntity,
): Promise<ReturnType<typeof createStageArtworkInteraction>> {
	return createStageArtworkInteraction({
		api: null,
		services: () => mounted.services,
		canEdit: () => true,
		isSaved: () => true,
		selected: () => selected,
		facade: () => mounted.facade,
		evaluation: () => mounted.facade.evaluation(),
		rect: () => RECT,
		measure: () => RECT,
		stageElement: () => ({}) as HTMLElement,
		pickVisibleFace: (ray) => wallHitFor(ray),
		// The press prelude only refuses the pointer, so the stub needs no
		// tracker phases; the captured drag never reaches a Stage press.
		press: { refuse: () => {} } as unknown as StagePressTracker,
		capturePointer: () => true,
		onNotice: () => {},
		onSelect: () => {},
		selectTool: () => {},
	});
}

describe('ML7 Artwork same-host captured base', () => {
	it('captures the host Wall Level, never the datum under the centre', async () => {
		const mounted = await mount(tallGroundTwoLevelLayout());
		const domain = mounted.facade.snapshot().domain;
		// The trap: reading the highest datum below the centre reports Gallery.
		expect(sceneEntitySurfaceBaseY(domain, GROUND_ARTWORK.position)).toBe(GALLERY_DATUM);

		const interaction = await interactionFor(mounted, GROUND_ARTWORK);
		const [x, y] = css(mounted.facade, GROUND_ARTWORK.position);
		interaction.startResize(pressEvent(x, y), 'move');
		expect(interaction.resize).not.toBeNull();
		expect(interaction.resize!.baseY).toBe(GROUND_DATUM);
		expect(interaction.hangingBaseY()).toBe(GROUND_DATUM);
		// The eye line stands on the host's own Level, not four metres too high.
		expect(
			Math.abs(
				artworkHangingGuides({ entities: [] }, GROUND_ARTWORK, interaction.resize!.baseY).find(
					(guide) => guide.kind === 'eye',
				)!.y -
					(GROUND_DATUM + ARTWORK_EYE_LINE_METERS),
			),
		).toBeLessThan(TOLERANCE);
		interaction.cancelResize();
	});

	it('keeps a Gallery-hosted Artwork on Gallery', async () => {
		const mounted = await mount(tallGroundTwoLevelLayout());
		const interaction = await interactionFor(mounted, GALLERY_ARTWORK);
		const [x, y] = css(mounted.facade, GALLERY_ARTWORK.position);
		interaction.startResize(pressEvent(x, y), 'move');
		expect(interaction.resize).not.toBeNull();
		expect(interaction.resize!.baseY).toBe(GALLERY_DATUM);
		interaction.cancelResize();
	});

	it('does not re-derive the captured base while moving along the host', async () => {
		const mounted = await mount(tallGroundTwoLevelLayout());
		const interaction = await interactionFor(mounted, GROUND_ARTWORK);
		const [x, y] = css(mounted.facade, GROUND_ARTWORK.position);
		interaction.startResize(pressEvent(x, y), 'move');
		expect(interaction.resize!.baseY).toBe(GROUND_DATUM);
		const [nextX, nextY] = css(mounted.facade, [12, GROUND_ARTWORK.position[1], 0.1]);
		interaction.pointerMove(pressEvent(nextX, nextY));
		expect(interaction.resize!.baseY).toBe(GROUND_DATUM);
		expect(interaction.hangingBaseY()).toBe(GROUND_DATUM);
		interaction.cancelResize();
	});
});
