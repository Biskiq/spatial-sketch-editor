import { describe, expect, it } from 'vitest';
import { artworkHeight, defaultArtworkWidth, probeArtworkImage } from '@portfolio/project-model/artwork';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { SceneArtworkEntity } from '@portfolio/project-model/scene';
import { SCENE_UNIT_FORMAT_VERSION, validateCameraFreeScenePayload } from '@portfolio/project-model/units';
import { artworkPlacement, isArtworkWallFace } from '$lib/authoring/artwork/artwork-placement';
import type { SceneRenderedHit } from '$lib/authoring/scene/scene-pick-source';
import { artworkCornerPoint, resizeArtworkAtRay } from '$lib/authoring/artwork/artwork-resize';
import { artworkDragTransform } from '$lib/authoring/stage/route/stage-artwork-interaction.svelte';

const image = { assetId: '00000000-0000-4000-8000-000000000001', pixelWidth: 2, pixelHeight: 1 };
const artwork: SceneArtworkEntity = {
	kind: 'artwork', id: 'artwork-1', name: 'Test print', source: { kind: 'image', ...image },
	position: [0, 0, 0], rotation: [0, 0, 0], widthMeters: 1
};
const unit = {
	formatVersion: SCENE_UNIT_FORMAT_VERSION, entities: [artwork], textures: [], materials: [],
	artworkLibrary: [{ ...image, name: 'Image' }]
};

describe('Scene Artwork', () => {
	it('admits one image shared across hangings with separate IDs and derives height', () => {
		const result = validateCameraFreeScenePayload({ ...unit, entities: [artwork, { ...artwork, id: 'artwork-2' }] });
		expect(result.success).toBe(true);
		expect(artworkHeight(1, image)).toBe(0.5);
		expect(defaultArtworkWidth({ ...image, pixelWidth: 4096, pixelHeight: 1 })).toBe(4.096);
	});
	it.each([
		{ formatVersion: 5 },
		{ artworkLibrary: [] },
		{ artworkLibrary: [unit.artworkLibrary[0], unit.artworkLibrary[0]] },
		{ entities: [{ ...artwork, heightMeters: 2 }] },
		{ entities: [{ ...artwork, materialInstanceId: 'finish' }] },
		{ entities: [{ ...artwork, widthMeters: 0.001 }] },
		{ entities: [{ ...artwork, source: { ...image, kind: 'image', pixelWidth: 4097 } }] },
		{ clusters: [{ id: 'c', name: 'Group', memberIds: ['artwork-1', 'artwork-2'] }] }
	])('refuses an incompatible Scene or invalid Artwork shape %j', (patch) => {
		expect(validateCameraFreeScenePayload({ ...unit, ...patch }).success).toBe(false);
	});
	it('probes original PNG bytes before decode and reports the initial edge limit', () => {
		const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
		// The fixture is a grey + alpha PNG (colour type 4), so its verified
		// storing channels are two: alpha is present, RGB is not.
		expect(probeArtworkImage(bytes)).toEqual({
			mime: 'image/png',
			pixelWidth: 1,
			pixelHeight: 1,
			orientation: 1,
			channels: 2,
		});
		new DataView(bytes.buffer).setUint32(16, 4097);
		expect(() => probeArtworkImage(bytes)).toThrow('4096 px per edge');
		expect(() => probeArtworkImage(bytes.subarray(0, 34))).toThrow('valid static');
	});
	it('reports the stored channels a cutout carrier needs from the PNG colour type', () => {
		// A header-only container: the probe reads container metadata, never pixels.
		function pngOf(colourType: number): Uint8Array {
			const bytes = new Uint8Array(57);
			bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
			const view = new DataView(bytes.buffer);
			view.setUint32(8, 13);
			bytes.set([0x49, 0x48, 0x44, 0x52], 12);
			view.setUint32(16, 1);
			view.setUint32(20, 1);
			bytes[24] = 8;
			bytes[25] = colourType;
			view.setUint32(33, 0);
			bytes.set([0x49, 0x44, 0x41, 0x54], 37);
			view.setUint32(45, 0);
			bytes.set([0x49, 0x45, 0x4e, 0x44], 49);
			return bytes;
		}
		expect(probeArtworkImage(pngOf(6)).channels).toBe(4);
		expect(probeArtworkImage(pngOf(2)).channels).toBe(3);
		expect(probeArtworkImage(pngOf(0)).channels).toBe(1);
	});
	it('mounts on a visible vertical face and uses a free pose on a miss', () => {
		const ray = { origin: [0, 2, 3], direction: [0, -0.5, -1] } as const;
		const hit = { kind: 'layout', entityId: null, distanceMeters: 2, worldPoint: [0, 1, 1], wallNormal: [0, 0, 1] } as const;
		expect(artworkPlacement(ray as never, hit as never, 0, [0, 2, 3], [0, 0, -1]))
			.toEqual({ position: [0, 1, 1.002], rotation: [0, 0, 0] });
		expect(artworkPlacement(ray as never, null, 0, [0, 2, 3], [0, 0, -1]))
			.toEqual({ position: [0, 1.5, 2], rotation: [0, 0, 0] });
	});
	it('admits a free pose only inside the architecture, even where a cutaway draws no Wall', () => {
		// The ML12 Grand Hall reproduction: from an elevated Camera a pointer just
		// above the cut 8 m back Wall (plan y = -6) meets the eye-line plane about
		// 10 m outside the hall. The ghost showed that free pose; nothing hung it.
		const span = (bottomY: number, topY: number) => ({
			sectionIndex: 0, startDistance: 0, endDistance: 11.26,
			start: [-5, -6], end: [6.26, -6], bottomY, topY,
		});
		const floor = (backZ: number) => [[-5, backZ], [6.26, backZ], [6.26, 3.1], [-5, 3.1]];
		const hall = (wall: Record<string, unknown>, rooms: unknown[]) => ({
			floors: [{ floorId: 'floor', elevation: 0 }],
			rooms,
			walls: [{ wallId: 'back', floorId: 'floor', thickness: 0.2, samples: [], ...wall }],
		}) as unknown as CompiledLayoutGeometry;
		const eye = [0.8, 14, 10];
		const target = [0.84, 1.5, -16.48];
		const direction = target.map((value, index) => value - eye[index]!);
		const length = Math.hypot(...direction);
		const ray = { origin: eye, direction: direction.map((value) => value / length) } as never;
		const forward = [0, -0.6, -0.8];
		const tall = { solidSpans: [span(0, 8)] };
		const railing = { baseOffset: 2.4, solidSpans: [span(0, 1.1)] };
		// Outside every Space's floor: no placement.
		expect(artworkPlacement(ray, null, 0, eye, forward, hall(railing, [{ floorPolygon: floor(-6) }]))).toBeNull();
		// Over a Space's floor but through a Wall solid the cutaway is not drawing.
		expect(artworkPlacement(ray, null, 0, eye, forward, hall(tall, [{ floorPolygon: floor(-20) }]))).toBeNull();
		// Over a Space's floor, over a 1.10 m railing raised to +2.40 m: admitted.
		const free = artworkPlacement(ray, null, 0, eye, forward, hall(railing, [{ floorPolygon: floor(-20) }]));
		expect(free?.position[1]).toBeCloseTo(1.5);
		expect(free?.position[2]).toBeCloseTo(-16.48);
		// No compiled Spaces, or no geometry: the historical free pose.
		expect(artworkPlacement(ray, null, 0, eye, forward, hall(tall, []))).toEqual(free);
		expect(artworkPlacement(ray, null, 0, eye, forward)).toEqual(free);
	});
	it('accepts the yaw a move showed, not only its position', () => {
		const moved = {
			id: 'a', name: 'A', kind: 'artwork', widthMeters: 1,
			position: [5.9, 1.5, 0], rotation: [0, -Math.PI / 2, 0],
		} as unknown as SceneArtworkEntity;
		expect(artworkDragTransform('move', moved)).toEqual({ position: moved.position, rotation: moved.rotation });
		expect(artworkDragTransform('turn', moved)).toEqual({ rotation: moved.rotation });
	});
	it('hangs on the compiled Wall normal, not a tilted drawn triangle', () => {
		// The Grand Hall back Wall is exactly axis-aligned; a sliver in its drawn
		// mesh reported a 0.38° normal and the hung pose kept it.
		const geometry = { rooms: [], walls: [{
			wallId: 'back',
			samples: [
				{ point: [-5, -6], tangent: [1, 0], normal: [0, 1] },
				{ point: [6.26, -6], tangent: [1, 0], normal: [0, 1] }
			]
		}] } as unknown as CompiledLayoutGeometry;
		const tilted: SceneRenderedHit = {
			kind: 'layout', entityId: null, distanceMeters: 4, worldPoint: [-2.72, 1.5, -5.9],
			wallId: 'back', wallNormal: [-0.006577, 0, 0.999978]
		};
		const ray = { origin: [-2.72, 1.6, 0], direction: [0, 0, -1] } as never;
		expect(artworkPlacement(ray, tilted, 0, [-2.72, 1.6, 0], [0, 0, -1], geometry)?.rotation[1]).toBe(0);
		const behind = { ...tilted, wallNormal: [0.006577, 0, -0.999978] as [number, number, number] };
		expect(Math.abs(artworkPlacement(ray, behind, 0, [-2.72, 1.6, 0], [0, 0, -1], geometry)?.rotation[1] ?? 0)).toBeCloseTo(Math.PI);
	});
	it('refuses a free-end cap but keeps the local tangent of a curved wall side', () => {
		const geometry = { rooms: [], walls: [{
			wallId: 'wall-1',
			samples: [
				{ point: [0, 1], tangent: [1, 0], normal: [0, 1] },
				{ point: [0, 3], tangent: [Math.SQRT1_2, Math.SQRT1_2], normal: [Math.SQRT1_2, -Math.SQRT1_2] }
			]
		}] } as unknown as CompiledLayoutGeometry;
		const side: SceneRenderedHit = { kind: 'layout', entityId: null, distanceMeters: 1, worldPoint: [0, 1, 1], wallId: 'wall-1', wallNormal: [0, 0, 1] };
		expect(isArtworkWallFace(side, geometry)).toBe(true);
		expect(isArtworkWallFace({ ...side, wallNormal: [1, 0, 0] }, geometry)).toBe(false);
		const curved: SceneRenderedHit = { ...side, worldPoint: [0, 1, 3], wallNormal: [Math.SQRT1_2, 0, -Math.SQRT1_2] };
		expect(isArtworkWallFace(curved, geometry)).toBe(true);
		const pose = artworkPlacement(
			{ origin: [0, 2, 5], direction: [0, -0.2, -1] } as never,
			curved as never, 0, [0, 2, 5], [0, 0, -1], geometry
		);
		expect(pose?.rotation[1]).toBeCloseTo(3 * Math.PI / 4);
		expect(artworkPlacement(
			{ origin: [0, 2, 3], direction: [0, -0.5, -1] } as never,
			{ ...side, wallNormal: [1, 0, 0] } as never, 0, [0, 2, 3], [0, 0, -1], geometry
		)).toEqual({ position: [0, 1.5, 2], rotation: [0, 0, 0] });
	});
	it('resizes on the image plane while preserving the opposite corner and aspect', () => {
		const resized = resizeArtworkAtRay(artwork, [1, 1], { origin: [1.5, 0.75, 3], direction: [0, 0, -1] });
		expect(resized?.widthMeters).toBeCloseTo(2);
		expect(artworkCornerPoint(resized!, [-1, -1]).toArray()).toEqual(artworkCornerPoint(artwork, [-1, -1]).toArray());
	});
});

it('records import, placement and size as separate reversible accepted writes', async () => {
	const { createUnitCoordinator, createUnitProject } = await import('../authoring/__fixtures__/unit-envelope-fixtures');
	const { createArtworkPlanners, ARTWORK_DUPLICATE, ARTWORK_IMPORT, ARTWORK_PLACE, ARTWORK_TRANSFORM } = await import('@portfolio/project-model/scene-planning');
	const baseline = await createUnitProject({ id: 'project:artwork-history', name: 'Artwork history' });
	const coordinator = await createUnitCoordinator({ baseline, planners: createArtworkPlanners() });
	const scene = () => coordinator.current().source.units.scene;
	const first = await coordinator.accept({
		version: 1, kind: ARTWORK_IMPORT, operationId: 'artwork-import-op', expectedRevision: coordinator.acceptedRevision(),
		payload: { entries: [{ ...image, name: 'Image' }] }, targets: [], allocatedIds: [], capturedInputs: []
	});
	expect(first.kind).toBe('accepted');
	expect(scene().data.artworkLibrary).toHaveLength(1);
	const placed = await coordinator.accept({
		version: 1, kind: ARTWORK_PLACE, operationId: 'artwork-place-op', expectedRevision: coordinator.acceptedRevision(),
		payload: { assetId: image.assetId, position: [1, 2, 3], rotation: [0, 0.5, 0] },
		targets: [], allocatedIds: [{ kind: 'scene-entity', id: artwork.id }], capturedInputs: []
	});
	expect(placed.kind).toBe('accepted');
	const placedEntity = scene().data.entities[0]!;
	if (placedEntity.kind !== 'artwork') throw new Error('Expected the placed artwork');
	const duplicate = await coordinator.accept({
		version: 1, kind: ARTWORK_DUPLICATE, operationId: 'artwork-duplicate-op', expectedRevision: coordinator.acceptedRevision(),
		payload: {},
		targets: [{
			version: 1, domain: 'scene', revision: { kind: 'exact', contentRevision: scene().header.contentRevision },
			subject: { kind: 'entity', id: artwork.id }, instancePath: [], location: { kind: 'project-root' },
			componentId: null, capabilityId: null
		}],
		allocatedIds: [{ kind: 'scene-entity', id: 'artwork-copy' }], capturedInputs: []
	});
	expect(duplicate.kind).toBe('accepted');
	const copy = scene().data.entities.find((entity) => entity.id === 'artwork-copy')!;
	if (copy.kind !== 'artwork') throw new Error('Expected a duplicated artwork');
	expect(copy).toMatchObject({ source: placedEntity.source, rotation: placedEntity.rotation });
	expect(copy.position[0]).toBeCloseTo(placedEntity.position[0] + 0.15 * Math.cos(0.5));
	expect(copy.position[2]).toBeCloseTo(placedEntity.position[2] - 0.15 * Math.sin(0.5));
	expect((await coordinator.undo()).kind).toBe('restored');
	expect(scene().data.entities).toHaveLength(1);
	const original = scene().data.entities[0];
	const sized = await coordinator.accept({
		version: 1, kind: ARTWORK_TRANSFORM, operationId: 'artwork-size-op', expectedRevision: coordinator.acceptedRevision(),
		payload: { widthMeters: 2, position: [2, 2, 3] },
		targets: [{
			version: 1, domain: 'scene', revision: { kind: 'exact', contentRevision: scene().header.contentRevision },
			subject: { kind: 'entity', id: artwork.id }, instancePath: [], location: { kind: 'project-root' },
			componentId: null, capabilityId: null
		}],
		allocatedIds: [], capturedInputs: []
	});
	expect(sized.kind).toBe('accepted');
	expect(scene().data.entities[0]).toMatchObject({ widthMeters: 2, position: [2, 2, 3] });
	expect((await coordinator.undo()).kind).toBe('restored');
	expect(scene().data.entities[0]).toEqual(original);
	expect((await coordinator.undo()).kind).toBe('restored');
	expect(scene().data.entities).toHaveLength(0);
	expect(scene().data.artworkLibrary).toHaveLength(1);
	expect((await coordinator.undo()).kind).toBe('restored');
	expect(scene().data.artworkLibrary).toBeUndefined();
	expect((await coordinator.redo()).kind).toBe('restored');
	expect(scene().data.artworkLibrary).toHaveLength(1);
});

it('reads JPEG orientation and static WebP dimensions from the original containers', () => {
	// Header fixture exercises the metadata probe. Pixel decode is a separate browser check.
	const jpeg = new Uint8Array([
		0xff, 0xd8, 0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0,
		73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
		// A trailing EXIF APP1 with no orientation tag must not erase the primary one.
		0xff, 0xe1, 0, 22, 69, 120, 105, 102, 0, 0,
		77, 77, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0,
		0xff, 0xc0, 0, 8, 8, 0, 4, 0, 8, 1, 0xff, 0xda, 0, 2, 0xff, 0xd9
	]);
	expect(probeArtworkImage(jpeg)).toEqual({
		mime: 'image/jpeg',
		pixelWidth: 4,
		pixelHeight: 8,
		orientation: 6,
		channels: 3,
	});
	const webp = Uint8Array.from(atob('UklGRk4AAABXRUJQVlA4WAoAAAAgAAAABwAAAwAAVlA4IDAAAADQAQCdASoIAAQAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA='), (c) => c.charCodeAt(0));
	expect(probeArtworkImage(webp)).toEqual({
		mime: 'image/webp',
		pixelWidth: 8,
		pixelHeight: 4,
		orientation: 1,
		channels: 3,
	});
	webp[20] |= 2;
	expect(() => probeArtworkImage(webp)).toThrow('Animated images');
});
